// src/components/globe/GlobeViewport.tsx
// -----------------------------------------------------------------------------
// MOTOR DO GLOBO E CONTAINER DE VISUALIZAÇÃO THREE.JS (ZUSTAND & OPEN DATA)
// -----------------------------------------------------------------------------

import { useEffect, useRef, useState, useImperativeHandle, forwardRef } from "react";
import { registrarCapturavel } from "../../captura";
import { useGlobeStore } from "../../store/globeStore";
import { usePerfStore } from "../../store/perfStore";
import { useTimelineStore } from "../../store/timelineStore";
import { instanteDaLinhaDoTempo } from "../../globo/sol";
import { useLayerStore } from "../../store/layerStore";
import { useReferenciaStore } from "../../store/referenciaStore";
import { useProbeStore, type Probe } from "../../store/probeStore";
import { useChatStore } from "../../store/chatStore";
import { GlobeEngine } from "../../globe";
import { MapEngine } from "../../mapa2d";
import { temRelevo, temMalha } from "../../tipos";
import { useMalhaStore } from "../../store/malhaStore";
import { useUIStore } from "../../store/uiStore";
import { buscarGrade } from "../../windBin";
import type { Quake, Fire, IsobarSet, WindGrid, MotorGeo } from "../../tipos";
import { useCursorStore } from "../../store/cursorStore.ts";
import { Ancora } from "./Ancora.tsx";
import { amostrarVento } from "../../legenda/amostra.ts";
import { escalaAtiva } from "../../legenda/ativa.ts";
import { amostrar, type CampoEscalar } from "../../malha/campo.ts";
import { useBlocoStore } from "../../store/blocoStore";
import { inscreverSuperficie, suspenderSuperficie } from "../../render/quadro.ts";

export interface GlobeViewportRef {
  flyTo: (lat: number, lng: number) => void;
}

/**
 * `Array.isArray` NÃO aceita Float32Array.
 *
 * Com a grade binária os componentes chegam como Float32Array, e a versão
 * anterior deste teste os rejeitava — a tela ficaria sem vento, com a mensagem
 * "objeto de vento malformado", para um objeto perfeitamente válido. O que
 * importa aqui é ser indexável e ter comprimento, não ser um Array literal.
 */
function temPontos(x: unknown, n: number): boolean {
  if (Array.isArray(x)) return x.length >= n;
  if (!ArrayBuffer.isView(x) || x instanceof DataView) return false;
  return (x as unknown as { length: number }).length >= n;
}

function isValidWindGrid(g: unknown): g is WindGrid {
  if (!g || typeof g !== "object") return false;
  const w = g as Record<string, unknown>;
  if (typeof w.nx !== "number" || w.nx <= 0) return false;
  if (typeof w.ny !== "number" || w.ny <= 0) return false;
  const n = w.nx * w.ny;
  return temPontos(w.u, n) && temPontos(w.v, n);
}

export const GlobeViewport = forwardRef<GlobeViewportRef, {}>((_, ref) => {
  const boxRef = useRef<HTMLDivElement>(null);
  const engRef = useRef<MotorGeo | null>(null);
  // ESTADO, e não só ref: o cartão ancorado precisa saber que o motor trocou
  // (globo ↔ mapa plano) para reprojetar contra a projeção nova. Uma ref muda
  // em silêncio e ele continuaria pedindo pixels ao motor desmontado.
  const [motor, setMotor] = useState<MotorGeo | null>(null);

  const { dayNight, rotate, windDensity, modo } = useGlobeStore();
  // sobe a cada troca de motor; força todas as camadas a se reaplicarem
  const [geracao, setGeracao] = useState(0);
  const { day, hour, playing } = useTimelineStore();
  const {
    kind, layer, opacity, fields,
    wind, isobarsOn, quakesOn, ciclonesOn, firesOn, openaqOn, wbgtOn,
    hospitalsOn, hycomOn, relevoOn, estacoesOn, areasOn,
    setWindInfo, setIsoInfo, setFireInfo, setOpenaqInfo,
    setHospitalInfo, setHycomInfo, setGeoInfo, setEstacoesInfo,
  } = useLayerStore();
  const referencias = useReferenciaStore((r) => r.estado);

  const malha = useMalhaStore();
  const foco = useUIStore((u) => u.foco);

  const { setProbe, setProbing } = useProbeStore();
  const gpuOcupada = useChatStore((s) => s.ocupado);

  useImperativeHandle(ref, () => ({
    flyTo: (lat: number, lng: number) => {
      const eng = engRef.current;
      if (!eng) return;
      // A câmera precisa IR. Isto faltava: a busca e o botão "centralizar em
      // 0°, 0°" marcavam o ponto e pediam a sonda, mas a vista não saía do
      // lugar — o botão prometia no rótulo algo que não acontecia.
      eng.flyTo(lat, lng);
      eng.setClickMarker(lat, lng);
      setProbing(true);
      fetch(`/api/probe?lat=${lat}&lng=${lng}&date=${day}&hour=${hour}`)
        .then((r) => (r.ok ? r.json() : null))
        .then((p: Probe | null) => { setProbe(p); setProbing(false); })
        .catch(() => setProbing(false));
    },
  }));

  // ---------------------------------------------------------------------
  // MONTAGEM DO MOTOR — globo ou mapa plano, conforme o modo.
  //
  // `geracao` sobe a cada troca. Todo efeito de camada depende dela: sem isso
  // o motor novo nasceria vazio, porque os efeitos que ligam vento, imagem e
  // marcadores não têm motivo para rodar de novo — as camadas escolhidas não
  // mudaram, só quem as desenha. O sintoma seria uma tela preta que "conserta"
  // sozinha quando o usuário mexe em qualquer coisa.
  // ---------------------------------------------------------------------
  useEffect(() => {
    if (!boxRef.current) return;
    const caixa = boxRef.current;
    const eng: MotorGeo = modo === "mapa" ? new MapEngine() : new GlobeEngine();
    eng.mount(caixa);
    engRef.current = eng;
    // Ponto de inspeção do motor, só leitura, para medir o mapa de base sem
    // adivinhar (tools/globo-captura.mjs e sondas). Não muda nada na tela.
    (window as unknown as { obsMotor?: MotorGeo }).obsMotor = eng;
    setMotor(eng);

    // Falhas internas do globo (contornos que não baixaram, por exemplo) vão
    // para a barra de status. Sem este canal elas eram engolidas por um
    // `catch {}` e o mapa ficava sem estados sem dizer por quê — indistinguível
    // de um mapa onde aquelas fronteiras simplesmente não existem.
    eng.onNotice((msg) => setGeoInfo(msg));

    // Estado real do motor para o painel de diagnóstico, que exibia números
    // cravados em texto — 2x, 131.072 partículas, "anisotrópica 8x" — vindos de
    // lugar nenhum.
    //
    // Isto TEM que morar aqui dentro. Num efeito próprio, declarado antes do de
    // montagem, `engRef.current` ainda é null quando ele roda: o React executa
    // os efeitos na ordem de declaração. Ele retornaria cedo, em silêncio, e o
    // painel ficaria eternamente em "aguardando o primeiro quadro".
    //
    // Amostrado a cada ~500 ms: é leitura de painel, não precisa de 60 Hz, e
    // re-renderizar o cabeçalho a cada quadro custaria mais que o que ele mede.
    let ultimoStat = 0;
    eng.onStats((st) => {
      const agora = performance.now();
      if (agora - ultimoStat < 500) return;
      ultimoStat = agora;
      usePerfStore.getState().setStats(st);
    });

    // NÃO ligar camada nenhuma aqui. Havia um `setWindVisible(true)` fixo, que
    // ignorava o estado da loja: o vento nascia ligado mesmo com o botão
    // desligado, e só apagava se algo mais tarde o desligasse por acaso. Cada
    // camada é ligada pelo seu próprio efeito, a partir do seu próprio estado —
    // é a única forma de o que está na tela corresponder ao que está marcado.

    // O botão de capturar vive na barra superior, seis componentes longe daqui.
    // O registro é o que os liga sem arrastar o motor por toda a árvore — e,
    // mais importante, garante que quem captura é o motor MONTADO AGORA, e não
    // o primeiro canvas que o documento tiver. Ver src/captura.ts.
    const baixaDaSuperficie = inscreverSuperficie(modo === 'mapa' ? 'mapa' : 'globo');
    const desregistrar = registrarCapturavel(eng);

    setGeracao((g) => g + 1);
    return () => {
      desregistrar();
      baixaDaSuperficie();
      eng.dispose();
      engRef.current = null;
      // Container limpo entre motores. Cada um cria a sua própria tela, e o
      // `_destructor` do globe.gl não promete remover o DOM que montou —
      // sem isto, alternar de modo empilharia telas mortas por baixo da viva.
      //
      // Isto SÓ é seguro porque `caixa` é `.stage-tela`, uma caixa que só o
      // motor toca. Enquanto ela era o palco inteiro, esta linha apagava
      // também o cartão ancorado que o React tinha desenhado ali — e o React
      // caía ao tentar remover um nó que já não era filho de ninguém.
      caixa.replaceChildren();
    };
  }, [modo]);

  // ---- O VALOR SOB O PONTEIRO ---------------------------------------------
  //
  // A grade de vento fica numa ref e não no estado do React de propósito: ela
  // é lida a cada quadro de ponteiro, e guardá-la em `useState` faria a árvore
  // inteira re-renderizar a cada 8 MB de Float32Array que chega.
  const gradeRef = useRef<WindGrid | null>(null);
  // A grade das correntes tinha que ficar aqui também. Sem isto a camada de
  // correntes desenhava linhas em movimento no planeta inteiro e a régua não
  // tinha número nenhum para mostrar — a reclamação de que "a régua não
  // aparece para todos os efeitos".
  const correnteRef = useRef<WindGrid | null>(null);
  const definirCursor = useCursorStore((s) => s.definir);
  const limparCursor = useCursorStore((s) => s.limpar);

  // -------------------------------------------------------------------------
  // QUAL GRADE O PONTEIRO LÊ — a MESMA decisão que a régua usa para desenhar.
  //
  // `escalaAtiva` é o único lugar que responde isso. Com a regra escrita aqui e
  // lá, elas divergem no primeiro dia em que alguém mexer numa só, e o sintoma
  // é cruel: a régua diz "Corrente oceânica" e o número embaixo vem da grade do
  // vento — plausível, e errado.
  //
  // Vai numa REF, e não nas dependências do efeito: o handler de hover é
  // registrado uma vez só, e ler a ref evita re-registrar a cada troca de
  // camada (e evita o fechamento velho que viria de não re-registrar).
  // -------------------------------------------------------------------------
  const campoPintado = kind === "field" && layer
    ? fields.find((f) => f.id === layer) ?? null : null;
  const leituraRef = useRef<{ chave: string | null; campo: CampoEscalar | null }>(
    { chave: null, campo: null }
  );
  leituraRef.current = {
    chave: escalaAtiva({
      modo,
      malha: {
        ativa: malha.ativa,
        titulo: malha.campo?.titulo ?? null,
        unidade: malha.campo?.unidade ?? null,
        stops: malha.escala?.stops ?? null,
        modo: malha.escala?.modo ?? "rampa",
        temValores: !!malha.campo,
      },
      campo: campoPintado,
      correntes: hycomOn,
      correntesNoCliente: !!correnteRef.current,
      vento: wind,
      ventoNoCliente: !!gradeRef.current,
      stopsVento: [],       // a régua tem as cores; aqui só interessa a chave
      stopsCorrente: [],
    })?.chave ?? null,
    campo: malha.campo,
  };

  useEffect(() => {
    const eng = engRef.current;
    if (!eng) return;
    eng.onHover((p) => {
      if (!p) { limparCursor(); return; }
      // A LEITURA CONTÍNUA SÓ EXISTE ONDE HÁ NÚMERO NO CLIENTE.
      //
      // Três camadas têm: o vento e as correntes chegam como Float32Array, e a
      // malha 3D é o próprio campo escalar que virou geometria. As camadas
      // pintadas como textura de imagem chegam como pixels, e pixel não é
      // medida: ler a cor de volta e converter em número inventaria precisão a
      // partir de uma rampa comprimida em 8 bits. Nesse caso a régua mostra a
      // escala e diz que não há leitura.
      const { chave, campo } = leituraRef.current;
      let valor: number | null = null;
      let amostravel = false;

      if (chave === "malha" && campo) {
        // De graça: o mesmo Float32Array que virou relevo responde o valor.
        valor = amostrar(campo, p.lat, p.lng);
        amostravel = true;
      } else if (chave === "corrente" || chave === "vento") {
        // `amostrarVento` é um amostrador de MÓDULO de campo vetorial — serve
        // para corrente do mesmo jeito, e a convenção da grade é a mesma.
        const g = chave === "corrente" ? correnteRef.current : gradeRef.current;
        amostravel = !!g;
        valor = g ? amostrarVento(g, p.lat, p.lng) : null;
      }

      definirCursor({ coord: p, valor, amostravel });
    });
    return () => { eng.onHover(() => {}); limparCursor(); };
  }, [definirCursor, limparCursor, geracao]);

  // Evento de clique
  useEffect(() => {
    const eng = engRef.current;
    if (!eng) return;
    eng.onClick((lat: number, lng: number) => {
      eng.setClickMarker(lat, lng);
      setProbing(true);
      fetch(`/api/probe?lat=${lat}&lng=${lng}&date=${day}&hour=${hour}`)
        .then((r) => (r.ok ? r.json() : null))
        .then((p: Probe | null) => { setProbe(p); setProbing(false); })
        .catch(() => setProbing(false));
    });
  }, [day, hour, setProbe, setProbing, geracao]);

  // Vento (Garante setWindVisible(true) e setWind(data))
  useEffect(() => {
    const eng = engRef.current;
    if (!eng) return;
    if (!wind) {
      eng.setWindVisible(false);
      setWindInfo(null);
      // A grade sai junto com a camada: manter a última faria a régua
      // continuar lendo vento com a camada de vento desligada.
      gradeRef.current = null;
      return;
    }

    let alive = true;
    setWindInfo("Baixando campo de vento…");
    // Binário, com recuo automático para JSON. Ver src/windBin.ts: a grade
    // chega em 8,3 MB em vez de 39,6, e os componentes viram Float32Array
    // apontando para o próprio buffer — sem os 256 ms de parse que travavam a
    // interface a cada troca de hora.
    buscarGrade(`/api/wind?date=${day}&hour=${hour}`)
      .then((data: WindGrid) => {
        if (!alive) return;
        if (!isValidWindGrid(data)) throw new Error("objeto de vento malformado");
        eng.setWindVisible(true);
        eng.setWind(data, `${day}:${hour}`);
        gradeRef.current = data;

        // -------------------------------------------------------------------
        // A PROCEDÊNCIA VEM DA RESPOSTA, NÃO DE UM LITERAL.
        //
        // Esta linha era `setWindInfo("NOAA GFS 0.25° · 100% medido")` — fixa,
        // sempre, independente do que o servidor tivesse devolvido. E o
        // servidor tem DOIS caminhos:
        //
        //   GFS GRIB2 nativo  ->  0,25°  (1440x721, célula de ~28 km)
        //   Open-Meteo        ->  3,0°   (120x60,  célula de ~333 km)
        //
        // O segundo é 144x mais grosso em área, e entra sozinho em dois casos:
        // data anterior ao que o NOMADS ainda guarda (~10 dias de ciclos), e
        // disjuntor aberto depois de três falhas seguidas do GFS — que derruba
        // TODA data, inclusive hoje, até o período de espera passar.
        //
        // Numa grade de 3° o núcleo de um ciclone tropical (200 a 400 km) cabe
        // em UMA célula: ele é suavizado até sumir. E a rajada local de uma
        // baía vira a média de 333 km de oceano em volta.
        //
        // Com o rótulo cravado, essa troca era invisível. A tela afirmava a
        // procedência de um dado que não estava ali — que é a mesma coisa que
        // um número inventado, só que com nome de agência.
        const passo = typeof data.stepDeg === "number" ? data.stepDeg : null;
        const grosso = passo != null && passo > 0.5;
        const medido = typeof data.measuredPct === "number" ? data.measuredPct : null;

        setWindInfo(
          [
            data.provider ?? "procedência não declarada",
            passo != null ? `${passo.toString().replace(".", ",")}°` : null,
            data.dataset ?? null,
            medido != null ? `${medido}% medido` : null,
            grosso ? "⚠ campo grosso: ciclones e rajadas locais não aparecem nesta grade" : null,
          ].filter(Boolean).join(" · ")
        );
      })
      .catch((err) => {
        if (!alive) return;
        eng.setWindVisible(false);
        setWindInfo(`vento indisponível: ${String(err)}`);
      });
    return () => { alive = false; };
  }, [wind, day, hour, setWindInfo, geracao]);

  // Isóbaras (Garante setIsobarsVisible(true) e setIsobars(data))
  useEffect(() => {
    const eng = engRef.current;
    if (!eng) return;
    if (!isobarsOn) {
      eng.setIsobarsVisible(false);
      setIsoInfo(null);
      return;
    }
    let alive = true;
    setIsoInfo("Baixando MSLP...");
    fetch(`/api/isobars?date=${day}&hour=${hour}`)
      .then((r) => (r.ok ? r.json() : Promise.reject(`HTTP ${r.status}`)))
      .then((data: IsobarSet) => {
        if (!alive) return;
        eng.setIsobarsVisible(true);
        eng.setIsobars(data);
        const ptStr = data.points ? ` · ${data.points} pts` : "";
        setIsoInfo(`MSLP ${data.step} hPa (${data.min}~${data.max} hPa${ptStr})`);
      })
      .catch((err) => {
        if (!alive) return;
        eng.setIsobarsVisible(false);
        setIsoInfo(`erro: ${String(err)}`);
      });
    return () => { alive = false; };
  }, [isobarsOn, day, hour, setIsoInfo, geracao]);

  // Ciclones tropicais ativos (NHC/NOAA). São poucos eventos e mudam de 3 em
  // 3 horas: uma busca por abertura e por troca de dia basta.
  useEffect(() => {
    const eng = engRef.current;
    if (!eng?.setCiclones) return;
    if (!ciclonesOn) { eng.setCiclones([]); return; }
    fetch("/api/ciclones")
      .then((r) => (r.ok ? r.json() : null))
      .then((j) => eng.setCiclones?.(j?.ok ? j.ciclones : []))
      .catch(() => eng.setCiclones?.([]));
  }, [ciclonesOn, day, geracao]);

  // Sismos
  useEffect(() => {
    const eng = engRef.current;
    if (!eng) return;
    if (!quakesOn) { eng.setQuakes([]); return; }
    fetch(`/api/quakes?date=${day}`)
      .then((r) => (r.ok ? r.json() : []))
      .then((qs: Quake[]) => eng.setQuakes(qs))
      .catch(() => eng.setQuakes([]));
  }, [quakesOn, day, geracao]);

  // Focos de Calor
  useEffect(() => {
    const eng = engRef.current;
    if (!eng) return;
    if (!firesOn) { eng.setFires([]); setFireInfo(null); return; }
    setFireInfo("Baixando focos FIRMS...");
    fetch(`/api/fires?date=${day}&days=1`)
      // O CORPO DO ERRO VALE MAIS QUE O CÓDIGO. A rota responde 503 com
      // "FIRMS_MAP_KEY ausente. Gere a chave gratuita em ..." -- e a tela
      // mostrava só "erro: HTTP 503", que manda o usuário adivinhar. Achado
      // pela varredura de casos-limite em 23/09/2026.
      .then(async (r) => {
        if (r.ok) return r.json();
        const corpo = await r.json().catch(() => null);
        throw new Error(corpo?.error ?? `HTTP ${r.status}`);
      })
      // A rota devolve um OBJETO { fires, total, returned, dataset }, não um
      // array. Tratado como array, `setFires` recebia o envelope inteiro (e
      // desenhava zero focos) e o `.reduce` estourava — era o
      // "TypeError: fs.reduce is not a function" na barra de status.
      .then((j: { fires?: Fire[]; total?: number; dataset?: string }) => {
        const fs = Array.isArray(j) ? (j as Fire[]) : j.fires ?? [];
        eng.setFires(fs);
        const sumFrp = fs.reduce((a, f) => a + (f.frp || 0), 0);
        setFireInfo(
          `${(j.total ?? fs.length).toLocaleString("pt-BR")} detectados · ` +
          `${eng.firesDrawn.toLocaleString("pt-BR")} desenhados · ` +
          `${(sumFrp / 1000).toFixed(1)} GW radiativos`
        );
      })
      .catch((err) => {
        eng.setFires([]);
        setFireInfo(err instanceof Error ? err.message : `erro: ${String(err)}`);
      });
  }, [firesOn, day, setFireInfo, geracao]);

  // Qualidade do Ar (OpenAQ POIs)
  useEffect(() => {
    const eng = engRef.current;
    if (!eng) return;
    if (!openaqOn) {
      eng.setOpenAQ([]);
      setOpenaqInfo(null);
      return;
    }
    setOpenaqInfo("Baixando estações OpenAQ...");
    fetch("/api/openaq")
      .then((r) => (r.ok ? r.json() : null))
      .then((res) => {
        if (res && res.stations) {
          eng.setOpenAQ(res.stations);
          setOpenaqInfo(`${res.count} estações de qualidade do ar (OpenAQ)`);
        }
      })
      .catch(() => setOpenaqInfo("Falha OpenAQ"));
  }, [openaqOn, setOpenaqInfo, geracao]);

  // Estresse Térmico WBGT MetPy (campo derivado separado)
  useEffect(() => {
    const eng = engRef.current;
    if (!eng) return;
    if (!wbgtOn) {
      if (!kind) eng.setImagery(null, new Date());
      return;
    }
    // Ativa camada WBGT derivada com ramp de perigo própria (green→yellow→red→black)
    eng.setImagery(`/api/fields/wbgt?date=${day}&hour=${hour}`, new Date(), opacity);
  }, [wbgtOn, day, hour, opacity, kind, geracao]);

  // Hospitais OSM (Overpass API)
  useEffect(() => {
    const eng = engRef.current;
    if (!eng) return;
    if (!hospitalsOn) {
      eng.setHospitals([]);
      setHospitalInfo(null);
      return;
    }
    let alive = true;
    setHospitalInfo("Baixando hospitais OSM...");
    fetch("/api/hospitals")
      .then((r) => (r.ok ? r.json() : null))
      .then((res) => {
        if (!alive) return;
        if (res && res.hospitals) {
          eng.setHospitals(res.hospitals);
          const emerg = res.hospitals.filter((h: any) => h.emergency).length;
          setHospitalInfo(`${res.count} hospitais (${emerg} com emergência)`);
        }
      })
      .catch(() => { if (alive) setHospitalInfo("Falha ao carregar hospitais"); });
    return () => { alive = false; };
  }, [hospitalsOn, setHospitalInfo, geracao]);

  // ---- ESTAÇÕES DO INMET ---------------------------------------------------
  //
  // A primeira camada de MEDIÇÃO do aplicativo — até aqui tudo era modelo.
  //
  // A rota devolve 503 quando o export não foi gerado, e isso NÃO é falha: é
  // uma etapa da carga que não rodou. A barra de status precisa dizer isso com
  // todas as letras, senão "sem estações" vira indistinguível de "não há
  // estação no Brasil", que é o pior tipo de tela vazia.
  useEffect(() => {
    const eng = engRef.current as any;
    if (!eng?.setEstacoes) return;
    if (!estacoesOn) {
      eng.setEstacoes([]);
      setEstacoesInfo(null);
      return;
    }
    let alive = true;
    setEstacoesInfo("Lendo estações do INMET…");
    fetch("/api/estacoes")
      .then(async (r) => {
        const j = await r.json().catch(() => null);
        if (!r.ok || j?.ok === false) throw new Error(j?.hint ?? j?.error ?? `HTTP ${r.status}`);
        return j;
      })
      .then((j) => {
        if (!alive) return;
        eng.setEstacoes(j.estacoes ?? []);
        setEstacoesInfo(`${j.count} estações automáticas · ${j.fonte}`);
      })
      .catch((err: Error) => {
        if (!alive) return;
        eng.setEstacoes([]);
        setEstacoesInfo(`sem export de estações — ${err.message}`);
      });
    return () => { alive = false; };
  }, [estacoesOn, setEstacoesInfo, geracao]);

  // Correntes Oceânicas HYCOM (reutiliza engine de vento GPU)
  useEffect(() => {
    const eng = engRef.current;
    if (!eng) return;
    // Desligar precisa DESLIGAR de verdade. Antes este ramo só limpava o texto
    // da barra: a malha continuava composta a cada quadro, e a camada seguia
    // desenhando com o botão apagado.
    if (!hycomOn) {
      eng.setCurrentsVisible(false);
      setHycomInfo(null);
      // A grade sai junto com a camada, como a do vento: manter a última faria
      // a régua continuar lendo corrente com a camada desligada.
      correnteRef.current = null;
      return;
    }
    let alive = true;
    setHycomInfo("Buscando correntes…");
    // O campo de correntes são 76 requisições à fonte, em fila de 2, e leva
    // dezenas de segundos numa primeira carga fria. Sem esta linha o painel
    // fica mudo o tempo todo e parece que o interruptor não fez nada.
    setHycomInfo("montando o campo de correntes… (76 lotes, primeira carga)");
    fetch("/api/hycom")
      .then(async (r) => {
        const j = await r.json().catch(() => null);
        // A rota devolve 503 com motivo enquanto não há fonte ligada. Reduzir
        // isso a "HTTP 503" jogaria fora exatamente a explicação — e foi assim
        // que um campo inteiramente gerado por fórmula ficou anos no ar sem
        // ninguém perguntar de onde vinha.
        if (!r.ok || j?.ok === false) {
          throw new Error(j?.error ?? `HTTP ${r.status}`);
        }
        return j;
      })
      .then((data) => {
        if (!alive) return;
        if (!isValidWindGrid(data)) throw new Error("grade de correntes malformada");
        // Sistema PRÓPRIO — não mais `setWind`, que sobrescrevia o campo
        // atmosférico e fazia corrente e vento saírem com o mesmo desenho.
        eng.setCurrents(data);
        eng.setCurrentsVisible(true);
        // Guardada para a leitura contínua da régua. É o mesmo Float32Array
        // que a GPU vai usar; não custa memória nova.
        correnteRef.current = data;
        // A COBERTURA É O NÚMERO QUE IMPORTA NESTE CAMPO, e faltava.
        //
        // Corrente não existe em terra: ~29% dos pontos voltam nulos por
        // construção, e uma busca perfeita mede ~71%. Dizer só "0,08° via
        // Open-Meteo" esconde a diferença entre um campo completo e um campo
        // com faixas inteiras de latitude faltando — que foi exatamente o que
        // esteve na tela.
        const d = data as {
          provider?: string; stepDeg?: number;
          measuredPct?: number; marEsperadoPct?: number; coberturaDoMar?: number;
        };
        const cobertura = typeof d.coberturaDoMar === "number"
          ? `${Math.round(d.coberturaDoMar * 100)}% do mar medido`
          : null;
        setHycomInfo([
          d.provider ?? "procedência não declarada",
          d.stepDeg != null ? `${String(d.stepDeg).replace(".", ",")}°` : null,
          cobertura,
          d.coberturaDoMar != null && d.coberturaDoMar < 0.85
            ? "⚠ há regiões sem medida nesta grade"
            : null,
        ].filter(Boolean).join(" · "));
      })
      .catch((err: Error) => {
        if (!alive) return;
        eng.setCurrentsVisible(false);
        correnteRef.current = null;
        setHycomInfo(err.message);
      });
    return () => { alive = false; };
  }, [hycomOn, setHycomInfo, geracao]);

  useEffect(() => { engRef.current?.setDayNight(dayNight); }, [dayNight, geracao]);

  // O TERMINADOR SEGUE A LINHA DO TEMPO. Sem isto a noite ficava parada na
  // hora em que a página abriu enquanto o resto da previsão andava. Ver
  // `instanteDaLinhaDoTempo` em globo/sol.ts.
  useEffect(() => {
    const t = instanteDaLinhaDoTempo(day, hour);
    if (t) engRef.current?.setTime(t);
  }, [day, hour, geracao]);

  // Cede a GPU enquanto o modelo de linguagem baixa ou gera. Ver setPausado.
  //
  // E TAMBÉM ENQUANTO O BLOCO 3D ESTÁ ABERTO. (E6.2)
  //
  // O painel cobre a vista inteira, e a superfície de trás continuava
  // desenhando sessenta quadros por segundo de uma imagem que ninguém vê --
  // disputando a mesma placa com o relevo que está na frente. O laço do
  // globe.gl não é nosso (D1), então a chave é a mesma que já existia para
  // ceder ao modelo: `pauseAnimation`.
  //
  // A superfície NÃO é descartada: voltar do bloco não recarrega textura,
  // fronteira nem vento.
  // E A PREMISSA PASSOU A SER VERIFICADA. (26/09/2026)
  //
  // "O painel cobre a vista inteira" era falso: medido, 28% da área numa
  // janela de 1440x900. O resto do mapa continuava na tela e parava de
  // responder -- `quadros: 0` -- até o recorte ser fechado. Ceder a placa
  // continua certo quando a janela de fato tapa tudo, e só aí.
  // Ver src/render/cobertura.ts.
  const blocoAberto = useBlocoStore(s => s.aberto);
  const blocoTapa = useBlocoStore(s => s.tapaAVista);
  useEffect(() => {
    const ceder = blocoAberto && blocoTapa;
    engRef.current?.setPausado(gpuOcupada || ceder);
    suspenderSuperficie(modo === 'mapa' ? 'mapa' : 'globo', ceder,
      ceder ? 'o painel do bloco 3D tapa a vista inteira' : '');
  }, [gpuOcupada, blocoAberto, blocoTapa, modo, geracao]);

  // -------------------------------------------------------------------------
  // MALHA 3D — a camada de análise
  // -------------------------------------------------------------------------
  // Três efeitos, e a separação entre eles é o que evita trabalho à toa:
  //
  //   BUSCAR   depende do campo, da data e do detalhe. É rede e é caro.
  //   DESENHAR depende do que foi buscado. É GPU e é barato.
  //   AJUSTAR  depende só de controles. Não toca rede nem geometria.
  //
  // Juntos num efeito só, arrastar o exagero vertical baixaria 4 MB por quadro.
  // -------------------------------------------------------------------------
  useEffect(() => {
    if (!malha.ativa || modo === "mapa") return;
    // DURANTE A REPRODUÇÃO, a malha NÃO acompanha.
    //
    // Cada passo da linha do tempo custaria 326 kB de rede mais ~80 ms de
    // varredura de pontos críticos, na thread principal. Num reprodutor que
    // anda de hora em hora isso é uma requisição e um engasgo por quadro — e o
    // resultado nem seria legível, porque a lista de extremos piscaria inteira
    // a cada passo.
    //
    // A malha fica no último instante carregado até o reprodutor parar, e aí
    // se atualiza sozinha. É a mesma escolha que o projeto faz com o degrau de
    // qualidade: sacrificar o que não se consegue ler para preservar o que se
    // consegue.
    if (playing) return;
    // As paradas da rampa vêm do catálogo, para a malha pintar com a MESMA
    // escala do PNG do mesmo campo. Sem catálogo carregado ainda, não há como
    // escolher cor — e inventar uma seria a divergência que src/malha/rampa.ts
    // existe para impedir.
    const cat = fields.find((f) => f.id === malha.campoId);
    void malha.carregar(day, hour, cat?.stops ?? null, cat?.render ?? "rampa");
  }, [malha.ativa, malha.campoId, malha.passo, day, hour, playing, modo, fields, geracao]);

  useEffect(() => {
    const eng = engRef.current;
    if (!temMalha(eng)) return;
    eng.setMalhaVisivel(malha.ativa && modo !== "mapa");
    eng.setMalha(malha.ativa ? malha.campo : null, malha.ativa ? malha.escala : null);
  }, [malha.ativa, malha.campo, malha.escala, modo, geracao]);

  useEffect(() => {
    const eng = engRef.current;
    // O MAPA PLANO TAMBÉM RECEBE: lá os extremos viram marcador, porque não há
    // malha levantada onde espetar um pino (paridade de 23/09/2026).
    if (!eng?.setExtremos) return;
    eng.setExtremos(malha.ativa && malha.mostrarExtremos ? malha.criticos : []);
  }, [malha.ativa, malha.mostrarExtremos, malha.criticos, geracao]);

  useEffect(() => {
    const eng = engRef.current;
    if (!temMalha(eng)) return;
    eng.setMalhaExagero(malha.exagero);
    eng.setMalhaArame(malha.arame);
    eng.setMalhaOpacidade(malha.opacidade);
  }, [malha.exagero, malha.arame, malha.opacidade, malha.campo, geracao]);

  // Pedido de foco vindo de qualquer painel — ver `foco` em uiStore. Só move a
  // câmera: NÃO abre a sonda. Voar até um mínimo de pressão para conferir a
  // forma dele não é a mesma intenção que pedir o dossiê daquele ponto, e
  // disparar uma requisição de sonda a cada item de lista clicado seria gasto
  // de cota que ninguém pediu.
  useEffect(() => {
    if (!foco) return;
    engRef.current?.flyTo(foco.lat, foco.lng, foco.altitude);
  }, [foco, geracao]);

  // Relevo: capacidade que só o mapa plano tem. O globo simplesmente não
  // recebe a chamada — e o painel diz por quê, em vez de oferecer um
  // interruptor que não faz nada.
  useEffect(() => {
    const eng = engRef.current;
    if (temRelevo(eng)) eng.setRelevo(relevoOn);
  }, [relevoOn, geracao]);
  // AREA: os dois motores tem, e pelo mesmo tile. Ver src/areasGlobo.ts.
  useEffect(() => { engRef.current?.setAreas(areasOn); }, [areasOn, geracao]);
  // REFERÊNCIAS (costa, países, estados, cidades, vias, classes de área): a
  // mesma tabela nos dois motores, ver src/referencias.ts.
  useEffect(() => { engRef.current?.setReferencias(referencias); }, [referencias, geracao]);
  // A densidade é aplicada tanto na mudança quanto na montagem: o valor vem do
  // localStorage, então precisa alcançar o motor na primeira renderização.
  useEffect(() => { engRef.current?.setWindDensity(windDensity); }, [windDensity, wind, geracao]);
  useEffect(() => { engRef.current?.setAutoRotate(rotate); }, [rotate, geracao]);

  // Camadas ativas
  useEffect(() => {
    const eng = engRef.current;
    if (!eng) return;
    if (!kind || !layer) {
      if (!wbgtOn) eng.setImagery(null, new Date());
      return;
    }
    const layerTarget = kind === "field"
      ? `/api/fields/${layer}?date=${day}&hour=${hour}`
      : layer;
    eng.setImagery(layerTarget, new Date(`${day}T12:00:00Z`), opacity);
  }, [kind, layer, opacity, day, hour, wbgtOn, geracao]);

  return (
    // -----------------------------------------------------------------------
    // DUAS CAIXAS, E NÃO UMA. QUEM MANDA NO DOM DE CADA UMA É DIFERENTE.
    // -----------------------------------------------------------------------
    // O cartão precisa ficar no palco, porque a posição que `projetar` devolve
    // é relativa ao contêiner do motor — ancorar noutro elemento deslocaria o
    // cartão pela altura da barra superior. Mas ele NÃO pode ser irmão da tela
    // dentro da mesma caixa que o motor limpa.
    //
    // Era isso o `NotFoundError: removeChild`. O cleanup da montagem chama
    // `replaceChildren()` para não empilhar telas mortas ao trocar de motor —
    // e `replaceChildren` não distingue a tela do WebGL do `<div>` que o React
    // desenhou ali. Ele apagava os dois. Quando o React ia remover o seu
    // próprio nó, o nó já não era filho de ninguém, e a árvore inteira caía.
    //
    // Em desenvolvimento isso aparecia a cada recarga a quente. Mas o caminho
    // que importa é o do usuário: trocar globo ↔ mapa plano roda exatamente o
    // mesmo cleanup. Com a sonda aberta, alternar de modo derrubava o app.
    //
    // A correção não é proteger o `replaceChildren`: é o motor ter uma caixa
    // que só ele toca. `.stage-tela` cobre o palco inteiro (inset 0), então a
    // geometria não muda em nada e as coordenadas do cartão continuam válidas.
    // -----------------------------------------------------------------------
    <div className="stage">
      <div className="stage-tela" ref={boxRef} />
      <Ancora motor={motor} />
    </div>
  );
});
