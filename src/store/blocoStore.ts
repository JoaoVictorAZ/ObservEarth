// src/store/blocoStore.ts
// -----------------------------------------------------------------------------
// O ESTADO DO RECORTE 3D.
// -----------------------------------------------------------------------------
// Mesma separação de `malhaStore`, e pelo mesmo motivo: CONFIGURAÇÃO (o que se
// escolheu ver), DADO (o que a rede trouxe) e RESULTADO ficam em campos
// distintos, e o resultado nunca sobrevive à troca do dado.
//
// A diferença é que aqui o dado tem custo de REQUISIÇÃO, não de cota: os tiles
// de elevação são gratuitos e ficam uma semana em cache no servidor, mas cada
// bloco novo são até 24 deles. Por isso a chave de identidade inclui o lado do
// recorte — mudar de 60 para 120 km é outro bloco, e mudar o exagero não é.
// -----------------------------------------------------------------------------

import { create } from "zustand";
import { LatestOperation } from '../terrain/pipeline/latest.ts';
import {
  caixaEmVolta, montarRelevo, temCoberturaDeRelevo,
  type RelevoPronto, type Qualidade,
} from "../bloco/relevo.ts";

/** Tamanhos oferecidos, em quilômetros de lado. */
import type { Camada } from '../terrain/analysis/atlas.ts';
import { analisarBloco, completarAnalise, entradaDoBloco, type AnaliseDoBloco } from '../bloco/analise.ts';
import { TERRAIN_CONFIG } from '../diagnostics/terrainMetrics.ts';
import { terrainPipeline } from '../terrain/pipeline/service.ts';

export const LADOS = [30, 60, 120, 250, 500] as const;

export interface EstadoDaAnaliseDoBloco {
  estado: 'ociosa' | 'calculando' | 'pronta' | 'erro';
  resultado: AnaliseDoBloco | null;
  /** o relevo de que ela é -- análise de outro relevo nunca é mostrada */
  relevo: RelevoPronto | null;
  mensagem?: string;
}
const ANALISE_OCIOSA: EstadoDaAnaliseDoBloco = { estado: 'ociosa', resultado: null, relevo: null };

/**
 * Horn na grade do recorte: no worker quando o caminho é `worker`, senão aqui.
 *
 * A entrada é COPIADA antes de ir ao worker. Ela aponta para a grade do relevo
 * que a cena está desenhando, e transferir o buffer o deixaria vazio deste
 * lado -- a nota de propriedade da E2, que vale para qualquer transferência.
 */
async function calcularAnaliseDoBloco(r: RelevoPronto): Promise<AnaliseDoBloco> {
  const entrada = entradaDoBloco(r);
  if (TERRAIN_CONFIG.active === 'worker') {
    try {
      const p = terrainPipeline();
      const copia = { ...entrada, alturas: entrada.alturas.slice(), valido: entrada.valido.slice() };
      const d = await p.workers.run('derivadas', () => ({ input: copia, transfer: [copia.alturas.buffer as ArrayBuffer, copia.valido.buffer as ArrayBuffer] }),
        new AbortController().signal);
      return completarAnalise(r, d.value);
    } catch (e) {
      // Sem worker neste ambiente: a conta é a mesma, só roda aqui.
      if (!(e instanceof Error) || !/worker/i.test(e.message)) throw e;
    }
  }
  await new Promise(ok => setTimeout(ok, 0));   // deixa a tela mostrar "calculando" antes
  return analisarBloco(r);
}
const loading = new LatestOperation<RelevoPronto>(r=>r.residency?.release());

interface BlocoState {
  // ---- configuração ----
  aberto: boolean;
  lat: number | null;
  lng: number | null;
  ladoKm: number;
  /**
   * Exagero vertical do TERRENO. Um bloco de 60 km com um morro de 800 m tem
   * uma razão real de 1:75 — sem exagero o relevo é uma ondulação de meio
   * pixel. Todo diagrama de bloco desde o século XIX declara este número, e a
   * interface declara também.
   */
  exagero: number;
  mostrarCampo: boolean;
  mostrarParedes: boolean;
  /** curvas de nível sobre o terreno, no passo dos estratos da parede */
  curvas: boolean;
  /**
   * Rampa de cor esticada para a faixa do recorte.
   *
   * Ligada por padrão porque o bloco é um instrumento LOCAL — ele responde
   * "como é aqui", e a rampa absoluta desperdiça a paleta num recorte estreito.
   * Quem estiver comparando dois lugares desliga e recupera a comparabilidade.
   */
  rampaAdaptativa: boolean;
  /** cor do terreno em faixas discretas de altitude, como num atlas */
  faixas: boolean;
  /**
   * A cor cobre p2–p98 em vez de mínimo–máximo.
   *
   * Ligado por padrão porque num recorte grande os extremos são raros e comem a
   * escala: 2% do dado consumindo 80% da faixa deixa o resto plano.
   */
  percentis: boolean;
  /**
   * Quanto detalhe buscar e desenhar — ver `QUALIDADES` em bloco/relevo.ts.
   *
   * O padrão é `medio`. `detalhe` quadruplica os vértices e é onde se lê uma
   * encosta; `leve` existe para máquina modesta e para recorte grande, em que
   * o detalhe fino não cabe na tela de qualquer forma.
   */
  qualidade: Qualidade;
  /**
   * Multiplicador da equidistância automática.
   *
   * 1 é o valor calculado do recorte; 0,5 dobra o número de curvas, 2 corta
   * pela metade. É a mesma escolha que uma carta topográfica faz ao declarar
   * "equidistância 20 m" — depende da escala e do que se quer ler.
   */
  multiploCurvas: number;
  /** a lâmina d'água no zero — só tem efeito onde há profundidade */
  agua: boolean;
  /**
   * Piso de profundidade para uma célula contar como mar, em metros.
   *
   * Dois por padrão, e o motivo é o instrumento: a acurácia vertical do SRTM é
   * da ordem de metros, então −1 m e +1 m são o mesmo valor para ele. Com zero
   * cru, toda restinga e toda baixada costeira aparecem alagadas.
   */
  limiarMar: number;
  /** a régua vertical na aresta, com traços nos mesmos estratos da parede */
  regua: boolean;
  /**
   * Campo normalizado pela faixa do RECORTE.
   *
   * Ligado por padrão pelo mesmo motivo da rampa: a escala mundial de pressão
   * cobre ~100 hPa e um recorte de 60 km varia meio — normalizada pela global,
   * a superfície é uma laje. A troca é a mesma: ganha estrutura, perde
   * comparabilidade entre blocos, e o painel declara.
   */
  campoLocal: boolean;
  /** vão extra entre o terreno e a malha do campo, em km de cena */
  alturaCampo: number;
  opacidadeCampo: number;

  // ---- dado ----
  relevo: RelevoPronto | null;
  carregando: boolean;
  /** camada mostrada no terreno (passo 1): trocar não recarrega nada */
  camada: Camada;
  /** azimute do sol do sombreamento, em graus de bússola */
  azimute: number;
  analise: EstadoDaAnaliseDoBloco;
  erro: string | null;
  /** identidade do que está carregado: lat|lng|lado */
  chave: string;

  /** A janela do recorte tapa a vista inteira? Ver src/render/cobertura.ts. */
  tapaAVista: boolean;
  setTapaAVista: (v: boolean) => void;

  abrir: (lat: number, lng: number) => void;
  fechar: () => void;
  setLadoKm: (km: number) => void;
  setExagero: (x: number) => void;
  setMostrarCampo: (v: boolean) => void;
  setMostrarParedes: (v: boolean) => void;
  setCurvas: (v: boolean) => void;
  setRampaAdaptativa: (v: boolean) => void;
  setFaixas: (v: boolean) => void;
  setPercentis: (v: boolean) => void;
  setQualidade: (q: Qualidade) => void;
  setMultiploCurvas: (m: number) => void;
  setAgua: (v: boolean) => void;
  setLimiarMar: (m: number) => void;
  setRegua: (v: boolean) => void;
  setCampoLocal: (v: boolean) => void;
  setAlturaCampo: (km: number) => void;
  setOpacidadeCampo: (o: number) => void;
  carregar: () => Promise<void>;
  setCamada: (c: Camada) => void;
  setAzimute: (a: number) => void;
  /** calcula a análise do relevo atual, se alguma camada precisar dela */
  analisar: () => Promise<void>;
}

export const useBlocoStore = create<BlocoState>((set, get) => ({
  aberto: false,
  tapaAVista: false,
  lat: null,
  lng: null,
  ladoKm: 60,
  exagero: 14,
  mostrarCampo: true,
  mostrarParedes: true,
  curvas: true,
  rampaAdaptativa: true,
  faixas: true,
  percentis: true,
  qualidade: "medio",
  multiploCurvas: 1,
  agua: true,
  limiarMar: 2,
  regua: true,
  campoLocal: true,
  alturaCampo: 0,
  opacidadeCampo: 0.78,

  relevo: null,
  camada: 'elevacao',
  azimute: 315,
  analise: ANALISE_OCIOSA,
  carregando: false,
  erro: null,
  chave: "",

  abrir: (lat, lng) => {
    const previous = get();
    if (previous.aberto && previous.lat === lat && previous.lng === lng) return;
    loading.cancel();
    if(previous.lat!==lat||previous.lng!==lng)previous.relevo?.residency?.release();
    set({ aberto: true, lat, lng, carregando: false, erro: null,
      ...(previous.lat !== lat || previous.lng !== lng ? { relevo: null, chave: '' } : {}) });
  },
  fechar: () => { loading.cancel(); set({ aberto: false, carregando: false, tapaAVista: false }); },
  setTapaAVista: (v) => { if (get().tapaAVista !== v) set({ tapaAVista: v }); },

  // Mudar o LADO é outro recorte: o dado precisa vir de novo, e a chave zera
  // para forçar isso. Mudar o exagero não toca o dado — é só geometria.
  setLadoKm: (km) => { loading.cancel(); get().relevo?.residency?.release(); set({ ladoKm: Math.max(5, Math.min(2000, km)), chave: '', relevo: null, carregando: false }); },
  setExagero: (exagero) => set({ exagero: Math.max(1, Math.min(60, exagero)) }),
  setMostrarCampo: (mostrarCampo) => set({ mostrarCampo }),
  setMostrarParedes: (mostrarParedes) => set({ mostrarParedes }),
  setCurvas: (curvas) => set({ curvas }),
  setRampaAdaptativa: (rampaAdaptativa) => set({ rampaAdaptativa }),
  setFaixas: (faixas) => set({ faixas }),
  setPercentis: (percentis) => set({ percentis }),
  // `chave: ""` força a rebusca: a qualidade muda a grade E o nível de tile,
  // então o relevo em mãos já não serve. Sem isto, trocar de modo não faria
  // nada — o mesmo defeito que `setLadoKm` já tinha resolvido.
  setQualidade: (qualidade) => { loading.cancel(); set({ qualidade, chave: '', carregando: false }); },
  // NÃO zera a chave: a equidistância é desenho, e não dado. Rebuscar os tiles
  // por causa dela gastaria orçamento para receber exatamente o mesmo relevo.
  setMultiploCurvas: (multiploCurvas) =>
    set({ multiploCurvas: Math.max(0.125, Math.min(8, multiploCurvas)) }),
  setAgua: (agua) => set({ agua }),
  setLimiarMar: (limiarMar) => set({ limiarMar: Math.max(0, Math.min(30, limiarMar)) }),
  setRegua: (regua) => set({ regua }),
  setCampoLocal: (campoLocal) => set({ campoLocal }),
  setAlturaCampo: (alturaCampo) => set({ alturaCampo: Math.max(0, alturaCampo) }),
  setOpacidadeCampo: (opacidadeCampo) => set({ opacidadeCampo }),

  setCamada: (camada) => { set({ camada }); void get().analisar(); },
  setAzimute: (a) => set({ azimute: ((Math.round(a) % 360) + 360) % 360 }),

  // PREGUIÇOSA: só calcula quando uma camada de análise está escolhida, e uma
  // vez por relevo. Quem só olha a elevação não paga a conta.
  analisar: async () => {
    const { relevo, camada, analise } = get();
    if (!relevo || camada === 'elevacao' || analise.relevo === relevo) return;
    set({ analise: { estado: 'calculando', resultado: null, relevo } });
    try {
      const resultado = await calcularAnaliseDoBloco(relevo);
      // O relevo pode ter mudado enquanto a conta corria: resultado obsoleto
      // não é publicado (a mesma regra de geração da E2).
      if (get().relevo !== relevo) return;
      set({ analise: { estado: 'pronta', resultado, relevo } });
    } catch (e) {
      if (get().relevo !== relevo) return;
      set({ analise: { estado: 'erro', resultado: null, relevo, mensagem: e instanceof Error ? e.message : String(e) } });
    }
  },

  carregar: async () => {
    const { lat, lng, ladoKm, chave, aberto, qualidade } = get();
    if (!aberto || lat == null || lng == null) return;
    // POR TILES (o padrão desde o passo 2), o terreno vem por streaming direto
    // na cena. Baixar a grade inteira aqui seria pagar o download duas vezes
    // para desenhar uma delas.
    if (TERRAIN_CONFIG.active === 'tiled') { if (get().carregando) set({ carregando: false }); return; }

    // Quatro casas na chave: o bloco não muda de lugar por um centésimo de
    // grau, e uma chave mais fina refaria a busca a cada clique próximo.
    // A qualidade entra na chave: dois pedidos no mesmo ponto e com o mesmo
    // lado, mas em qualidades diferentes, são recortes DIFERENTES.
    const nova = `${lat.toFixed(4)}|${lng.toFixed(4)}|${ladoKm}|${qualidade}`;
    if (nova === chave) return;

    set({ carregando: true, erro: null });
    await loading.run(nova, async signal => {
      // LIMITE PERMANENTE vem ANTES da tentativa. Além de ±85,05° não há tile
      // e não vai haver: o Web Mercator não alcança o polo. Buscar mesmo assim
      // gastaria requisição para receber 404 e produzir a mensagem errada —
      // "nenhum tile respondeu" descreve uma falha passageira, e esta não é.
      if (!temCoberturaDeRelevo(lat)) {
        throw new Error(
          `${Math.abs(lat).toFixed(1)}° está além do limite do Web Mercator ` +
          "(±85,05°), e os tiles de elevação são Mercator. Não é falta de " +
          "cobertura da fonte: é a projeção não chegar ao polo. " +
          "O recorte 3D não alcança as calotas.",
        );
      }
      const relevo = await montarRelevo(caixaEmVolta(lat, lng, ladoKm), qualidade, signal);
      if (relevo.tiles === 0) {
        relevo.residency?.release();
        throw new Error(
          "nenhum tile de elevação respondeu para esta região — " +
          "há cobertura de terreno faltando aqui.",
        );
      }
      return relevo;
    }, relevo => {get().relevo?.residency?.release();set({ relevo, carregando: false, chave: nova });void get().analisar();}, e => {
      // Sem terreno inventado. Um bloco plano no nível do mar seria a coisa
      // mais fácil de desenhar e a mais fácil de acreditar.
      set({
        carregando: false,
        erro: e instanceof Error ? e.message : String(e),
        chave: "",
      });
    });
  },
}));
