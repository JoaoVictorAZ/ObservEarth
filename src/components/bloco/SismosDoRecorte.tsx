// src/components/bloco/SismosDoRecorte.tsx
// -----------------------------------------------------------------------------
// A SEÇÃO "SISMOS" DO RECORTE 3D. (E9)
// -----------------------------------------------------------------------------
// Busca o catálogo da caixa (/api/sismos), entrega à cena, e escreve os
// indicadores: quantos, quão fundos, quão grandes, o maior, o mais recente, e
// o que o padrão de profundidade quer dizer. Clique num ponto do bloco -- ou
// num item da lista -- mostra o evento e puxa a linha até o epicentro.
//
// O que a seção NÃO esconde: o corte do catálogo (M>=2,5, desde 1976, os
// maiores até o teto) e a convenção da profundidade (escala real, a partir do
// fundo do bloco). Os dois ficam escritos, porque os dois mudam a leitura.
// -----------------------------------------------------------------------------

import { useEffect, useMemo, useState } from 'react';
import type { Caixa } from '../../bloco/relevoCalculo';
import {
  resumirSismos, leituraDoRecorte, CLASSES_DE_PROFUNDIDADE, FAIXAS_DE_MAGNITUDE, PARADAS_DA_PROFUNDIDADE,
  type CatalogoDoRecorte, type Sismo,
} from '../../bloco/sismos';
import type { PlacaDoRecorte } from '../../terrain/adapters/camadaSismos';

/** O que a seção precisa da cena. Só o motor por tiles tem subsolo desenhado. */
export interface CenaComSismos {
  definirSismos(lista: Sismo[]): void;
  definirMostrarSismos(on: boolean): void;
  definirPlaca(p: PlacaDoRecorte[]): void;
  definirMostrarPlaca(on: boolean): void;
  selecionarSismo(id: string | null): void;
  verSubsoloDeLado(): void;
  voltarAVista(): void;
  onSismo?: (s: Sismo | null) => void;
}

type EstadoPlaca =
  | { tipo: 'carregando' }
  | { tipo: 'erro'; mensagem: string }
  | { tipo: 'pronto'; regioes: PlacaDoRecorte[]; disponiveis: string[]; citacao: string };

type Estado =
  | { tipo: 'carregando' }
  | { tipo: 'erro'; mensagem: string }
  | { tipo: 'pronto'; catalogo: CatalogoDoRecorte };

const f1 = (v: number) => v.toLocaleString('pt-BR', { maximumFractionDigits: 1, minimumFractionDigits: 1 });
const n0 = (v: number) => v.toLocaleString('pt-BR', { maximumFractionDigits: 0 });
// 3 de 5.000 não é 0%: arredondar para zero apagaria a classe que existe.
const pct = (f: number) => f > 0 && f < 0.005 ? '<1%' : `${Math.round(100 * f)}%`;
const data = (t: number) => new Date(t).toLocaleDateString('pt-BR', { day: '2-digit', month: 'short', year: 'numeric' });
const GRADIENTE = `linear-gradient(90deg,${PARADAS_DA_PROFUNDIDADE.map(([km, c]) => `${c} ${(100 * km / 700).toFixed(0)}%`).join(',')})`;

export function SismosDoRecorte({ cena, caixa }: { cena: CenaComSismos | null; caixa: Caixa | null }) {
  const [ligado, setLigado] = useState(true);
  const [estado, setEstado] = useState<Estado>({ tipo: 'carregando' });
  const [sel, setSel] = useState<Sismo | null>(null);
  const [deLado, setDeLado] = useState(false);
  const [placaLigada, setPlacaLigada] = useState(true);
  const [placa, setPlaca] = useState<EstadoPlaca>({ tipo: 'carregando' });

  const chave = caixa ? [caixa.latSul, caixa.lngOeste, caixa.latNorte, caixa.lngLeste].map((v) => v.toFixed(3)).join(',') : '';
  useEffect(() => {
    if (!caixa || !ligado) return;
    const ctl = new AbortController();
    setEstado({ tipo: 'carregando' }); setSel(null);
    const q = `s=${caixa.latSul}&w=${caixa.lngOeste}&n=${caixa.latNorte}&e=${caixa.lngLeste}`;
    fetch(`/api/sismos?${q}`, { signal: ctl.signal })
      .then(async (r) => {
        const j = await r.json().catch(() => null);
        if (!r.ok || !j?.ok) throw new Error(j?.error ?? `HTTP ${r.status}`);
        setEstado({ tipo: 'pronto', catalogo: j as CatalogoDoRecorte });
      })
      .catch((e) => { if (!ctl.signal.aborted) setEstado({ tipo: 'erro', mensagem: e instanceof Error ? e.message : String(e) }); });
    return () => ctl.abort();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chave, ligado]);

  // A PLACA (Slab2): arquivo local, servido por /api/slab2. Ver server/slab2.js.
  useEffect(() => {
    if (!caixa || !placaLigada) return;
    const ctl = new AbortController();
    setPlaca({ tipo: 'carregando' });
    const q = `s=${caixa.latSul}&w=${caixa.lngOeste}&n=${caixa.latNorte}&e=${caixa.lngLeste}`;
    fetch(`/api/slab2?${q}`, { signal: ctl.signal })
      .then(async (r) => {
        const j = await r.json().catch(() => null);
        if (!r.ok || !j?.ok) throw new Error(j?.error ?? `HTTP ${r.status}`);
        setPlaca({ tipo: 'pronto', regioes: j.regioes ?? [], disponiveis: j.disponiveis ?? [], citacao: j.citacao ?? '' });
      })
      .catch((e) => { if (!ctl.signal.aborted) setPlaca({ tipo: 'erro', mensagem: e instanceof Error ? e.message : String(e) }); });
    return () => ctl.abort();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chave, placaLigada]);
  const regioesDaPlaca = placa.tipo === 'pronto' ? placa.regioes : null;
  useEffect(() => { cena?.definirPlaca(placaLigada && regioesDaPlaca ? regioesDaPlaca : []); }, [cena, regioesDaPlaca, placaLigada]);
  useEffect(() => { cena?.definirMostrarPlaca(placaLigada); }, [cena, placaLigada]);

  const eventos = estado.tipo === 'pronto' ? estado.catalogo.eventos : null;
  useEffect(() => { cena?.definirSismos(ligado && eventos ? eventos : []); }, [cena, eventos, ligado]);
  useEffect(() => { cena?.definirMostrarSismos(ligado); }, [cena, ligado]);
  useEffect(() => {
    if (!cena) return;
    cena.onSismo = setSel;
    return () => { cena.onSismo = undefined; };
  }, [cena]);

  const resumo = useMemo(() => estado.tipo === 'pronto' ? resumirSismos(estado.catalogo) : null, [estado]);
  const maiores = useMemo(() => eventos ? [...eventos].sort((a, b) => b.mag - a.mag).slice(0, 5) : [], [eventos]);

  const escolher = (s: Sismo | null) => { setSel(s); cena?.selecionarSismo(s?.id ?? null); };

  return (
    <div className="bloco-grupo">
      <h3 className="bloco-h">Sismos</h3>
      <label className="bloco-sw">
        <input type="checkbox" checked={ligado} onChange={(e) => setLigado(e.target.checked)} />
        <span>Hipocentros no subsolo</span>
      </label>
      {!cena && ligado && (
        <p className="bloco-nota">Os hipocentros só aparecem no motor por tiles, o padrão do recorte.</p>
      )}
      {ligado && estado.tipo === 'carregando' && <p className="bloco-nota" role="status">Consultando o catálogo do USGS…</p>}
      {ligado && estado.tipo === 'erro' && (
        <p className="bloco-ressalva" role="alert">
          Catálogo indisponível: {estado.mensagem}. Isto é falha de rede, não ausência de sismos.
        </p>
      )}
      {ligado && resumo && estado.tipo === 'pronto' && <>
        <div className="bloco-res">
          <div className="bloco-num">
            <span className="bloco-num-r">Eventos</span>
            <span className="bloco-num-v">
              {n0(resumo.total)}
              <small>M ≥ {f1(estado.catalogo.magnitudeMinima)} desde {estado.catalogo.desde.slice(0, 4)}{resumo.total > 0 ? ` · ~${f1(resumo.porAno)} por ano` : ''}</small>
            </span>
          </div>
          {resumo.cortado && (
            <p className="bloco-nota">Desenhados os {n0(resumo.n)} maiores; o catálogo tem {n0(resumo.total)}. Os contadores abaixo são dos desenhados.</p>
          )}
          {resumo.maior && (
            <div className="bloco-num">
              <span className="bloco-num-r">Maior</span>
              <span className="bloco-num-v">
                M {f1(resumo.maior.mag)}
                <small>{data(resumo.maior.tempo)} · {n0(resumo.maior.profKm)} km · {resumo.maior.lugar ?? 'sem topônimo'}</small>
              </span>
            </div>
          )}
          {resumo.profMedianaKm != null && resumo.maisProfundo && (
            <div className="bloco-num">
              <span className="bloco-num-r">Profundidade</span>
              <span className="bloco-num-v">
                mediana {n0(resumo.profMedianaKm)} km
                <small>máxima {n0(resumo.maisProfundo.profKm)} km</small>
              </span>
            </div>
          )}
          {resumo.maisRecente && (
            <div className="bloco-num">
              <span className="bloco-num-r">Mais recente</span>
              <span className="bloco-num-v">
                {data(resumo.maisRecente.tempo)}
                <small>M {f1(resumo.maisRecente.mag)} · {n0(resumo.maisRecente.profKm)} km</small>
              </span>
            </div>
          )}
        </div>

        {resumo.n > 0 && <>
          {/* Profundidade por classe: a barra e a legenda de cor são a mesma coisa. */}
          <Barra rotulo="Por profundidade" itens={CLASSES_DE_PROFUNDIDADE.map((c, k) => ({
            nome: `${c.nome} ${k === 0 ? '0–70' : k === 1 ? '70–300' : '> 300'} km`, n: resumo.porProfundidade[k], cor: c.cor }))} total={resumo.n} />
          <Barra rotulo="Por magnitude" itens={FAIXAS_DE_MAGNITUDE.map((f, k) => ({
            nome: `M ${f.rotulo}`, n: resumo.porMagnitude[k], cor: `hsl(210 25% ${30 + k * 12}%)` }))} total={resumo.n} />
          <div style={{ fontSize: 12 }}>
            <div style={{ height: 8, borderRadius: 3, background: GRADIENTE, border: '1px solid #0006' }} role="img"
              aria-label="Cor dos pontos: profundidade de 0 a 700 km" />
            <div style={{ display: 'flex', justifyContent: 'space-between', opacity: 0.75 }}>
              <span>0</span><span>150</span><span>300</span><span>450</span><span>700 km</span>
            </div>
            <p className="bloco-nota">Cor = profundidade; tamanho = magnitude. Profundidade em escala real, sem o exagero do terreno, contada a partir do fundo do bloco.</p>
          </div>
        </>}

        <p className="bloco-nota">{leituraDoRecorte(resumo)}</p>

        {resumo.n > 0 && cena && (
          <div className="bloco-seg" role="group" aria-label="Enquadramento">
            <button type="button" className={`bloco-seg-btn ${deLado ? 'bloco-seg-on' : ''}`}
              onClick={() => { cena.verSubsoloDeLado(); setDeLado(true); }}>Ver o subsolo de lado</button>
            <button type="button" className={`bloco-seg-btn ${!deLado ? 'bloco-seg-on' : ''}`}
              onClick={() => { cena.voltarAVista(); setDeLado(false); }}>Vista inicial</button>
          </div>
        )}

        {sel ? (
          <div className="bloco-res" role="status" aria-label="Sismo escolhido">
            <div className="bloco-num">
              <span className="bloco-num-r">Escolhido</span>
              <span className="bloco-num-v">
                M {f1(sel.mag)} · {n0(sel.profKm)} km
                <small>{data(sel.tempo)} · {sel.lugar ?? 'sem topônimo'} · {f1(Math.abs(sel.lat))}°{sel.lat < 0 ? 'S' : 'N'} {f1(Math.abs(sel.lng))}°{sel.lng < 0 ? 'O' : 'L'}</small>
              </span>
            </div>
            <p className="bloco-nota">A linha branca sobe do hipocentro até o epicentro, o ponto da superfície acima dele.</p>
            <button type="button" className="bloco-ligar" onClick={() => escolher(null)}>Tirar o destaque</button>
          </div>
        ) : resumo.n > 0 && (
          <p className="bloco-nota">Clique num ponto do bloco para ver o evento.</p>
        )}

        {maiores.length > 0 && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 2, fontSize: 12 }}>
            <span className="bloco-num-r">Os maiores</span>
            {maiores.map((s) => (
              <button key={s.id} type="button" className="bloco-seg-btn" style={{ textAlign: 'left' }}
                aria-pressed={sel?.id === s.id} onClick={() => escolher(s)}>
                M {f1(s.mag)} · {n0(s.profKm)} km · {new Date(s.tempo).getFullYear()} · {s.lugar ?? 'sem topônimo'}
              </button>
            ))}
          </div>
        )}
        <p className="bloco-nota" style={{ opacity: 0.7 }}>Fonte: catálogo ComCat do USGS.</p>
      </>}

      <label className="bloco-sw">
        <input type="checkbox" checked={placaLigada} onChange={(e) => setPlacaLigada(e.target.checked)} />
        <span>Placa em subducção (Slab2)</span>
      </label>
      {placaLigada && placa.tipo === 'carregando' && <p className="bloco-nota" role="status">Procurando o modelo da placa…</p>}
      {placaLigada && placa.tipo === 'erro' && (
        <p className="bloco-ressalva" role="alert">Modelo da placa indisponível: {placa.mensagem}.</p>
      )}
      {placaLigada && placa.tipo === 'pronto' && (placa.regioes.length === 0 ? (
        <p className="bloco-nota">
          Nenhuma placa em subducção sob este recorte{placa.disponiveis.length ? ` nos modelos baixados (${placa.disponiveis.join(', ')})` : ''}.
          Outras regiões: baixe o arquivo <code>*_slab2_dep_*.xyz</code> da região no ScienceBase da USGS para <code>data/slab2/</code>.
        </p>
      ) : <>
        {placa.regioes.map((r) => (
          <div className="bloco-num" key={r.regiao}>
            <span className="bloco-num-r">Placa</span>
            <span className="bloco-num-v">
              {n0(r.profMinKm)} a {n0(r.profMaxKm)} km
              <small>{r.nome} · topo da placa neste recorte · grade de {r.passo.toLocaleString('pt-BR')}° (~{n0(r.passo * 111)} km)</small>
            </span>
          </div>
        ))}
        <p className="bloco-nota">A folha é o topo da placa que mergulha, na mesma escala e com o mesmo zero dos hipocentros: a distância entre um ponto e a folha é a real. A incerteza do modelo é de quilômetros.</p>
        {cena && !(resumo && resumo.n > 0) && (
          <button type="button" className="bloco-seg-btn" onClick={() => { cena.verSubsoloDeLado(); setDeLado(true); }}>Ver o subsolo de lado</button>
        )}
        <p className="bloco-nota" style={{ opacity: 0.7 }}>Fonte: {placa.citacao || 'USGS Slab2 (Hayes, 2018)'}</p>
      </>)}
    </div>
  );
}

function Barra({ rotulo, itens, total }: { rotulo: string; itens: { nome: string; n: number; cor: string }[]; total: number }) {
  const vis = itens.filter((x) => x.n > 0);
  return (
    <div style={{ fontSize: 12 }}>
      <span className="bloco-num-r">{rotulo}</span>
      <div style={{ display: 'flex', height: 10, borderRadius: 3, overflow: 'hidden', border: '1px solid #0006' }}
        role="img" aria-label={vis.map((x) => `${x.nome}: ${x.n}`).join(', ')}>
        {vis.map((x) => <div key={x.nome} title={`${x.nome}: ${n0(x.n)}`} style={{ width: `${100 * x.n / total}%`, background: x.cor }} />)}
      </div>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '2px 10px', marginTop: 2 }}>
        {vis.map((x) => (
          <span key={x.nome}>
            <i style={{ display: 'inline-block', width: 9, height: 9, background: x.cor, marginRight: 4, borderRadius: 2 }} />
            {x.nome} · {n0(x.n)} ({pct(x.n / total)})
          </span>
        ))}
      </div>
    </div>
  );
}
