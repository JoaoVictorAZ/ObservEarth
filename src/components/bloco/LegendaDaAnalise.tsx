// src/components/bloco/LegendaDaAnalise.tsx
// -----------------------------------------------------------------------------
// A LEGENDA DAS CAMADAS DE ANÁLISE -- a mesma nos dois painéis do recorte 3D.
// -----------------------------------------------------------------------------
// Gerada das MESMAS tabelas que o shader lê (`terrain/analysis/atlas.ts`):
// editar uma classe muda a tela e a legenda juntas, e não há segunda tabela de
// cores para divergir da primeira.
//
// Cada legenda diz também o que NÃO é dado: as listras de "sem resultado" e,
// na orientação, o cinza de "rumo não significativo" -- que não é um rumo, e
// precisa estar escrito, senão parece uma nona direção.
// -----------------------------------------------------------------------------

import { CLASSES_DE_RELEVO, RUMOS, COR_PLANA, LISTRAS_SEM_RESULTADO, LIMITE_DA_ORIENTACAO_GRAUS,
  rumoDe, type Camada } from '../../terrain/analysis/atlas';

const g1 = (v: number) => v.toLocaleString('pt-BR', { maximumFractionDigits: 1 });
const LISTRAS = `repeating-linear-gradient(45deg,${LISTRAS_SEM_RESULTADO[0]} 0 4px,${LISTRAS_SEM_RESULTADO[1]} 4px 8px)`;
const amostra = (fundo: string) => ({ display: 'inline-block', width: 14, height: 11, background: fundo,
  border: '1px solid #0006', verticalAlign: 'middle', marginRight: 4, flex: 'none' } as const);
const LINHA = { display: 'flex', flexWrap: 'wrap', gap: '4px 12px', fontSize: 12, alignItems: 'center' } as const;

export function LegendaDaAnalise({ camada, sol }: { camada: Camada; sol: { azimuteGraus: number; elevacaoGraus: number } }) {
  const semResultado = <span><i style={amostra(LISTRAS)} />sem resultado</span>;
  if (camada === 'declividade') return <div style={LINHA}>
    {CLASSES_DE_RELEVO.map((c, k) => {
      const de = k ? CLASSES_DE_RELEVO[k - 1] : null;
      const faixa = Number.isFinite(c.ateP)
        ? `${de ? de.ateP : 0}–${c.ateP} % (${g1(de ? de.ateGraus : 0)}–${g1(c.ateGraus)}°)`
        : `> ${de!.ateP} % (> ${g1(de!.ateGraus)}°)`;
      return <span key={c.nome}><i style={amostra(c.cor)} />{c.nome} · {faixa}</span>;
    })}
    {semResultado}
    <span style={{ opacity: 0.7 }}>Classes de relevo da EMBRAPA.</span>
  </div>;
  if (camada === 'orientacao') return <div style={LINHA}>
    {RUMOS.map(r => <span key={r.sigla} title={r.nome}><i style={amostra(r.cor)} />{r.sigla}</span>)}
    <span><i style={amostra(COR_PLANA)} />rumo não significativo (declive abaixo de 3 %, {g1(LIMITE_DA_ORIENTACAO_GRAUS)}°)</span>
    {semResultado}
    <span style={{ opacity: 0.7 }}>Para onde a encosta desce; paleta de orientação do ArcGIS.</span>
  </div>;
  if (camada === 'sombreamento') return <div style={LINHA}>
    <span><i style={{ ...amostra('linear-gradient(90deg,#000,#fff)'), width: 60 }} />sombra → luz de frente</span>
    <span>sol a {sol.azimuteGraus}° ({RUMOS[rumoDe(sol.azimuteGraus)].sigla}), {sol.elevacaoGraus}° acima do horizonte</span>
    {semResultado}
  </div>;
  return null;
}

/**
 * QUANTO DA ÁREA EM CADA CLASSE, numa barra. É a pergunta que a pessoa faz ao
 * olhar um lugar -- "isto é íngreme?" -- e que a cor sozinha não responde,
 * porque o olho superestima a classe mais saturada.
 */
export function BarraDeClasses({ fracoes }: { fracoes: number[] }) {
  const itens = CLASSES_DE_RELEVO.map((c, k) => ({ ...c, f: fracoes[k] ?? 0 })).filter(x => x.f > 0);
  return <div>
    <div style={{ display: 'flex', height: 10, borderRadius: 3, overflow: 'hidden', border: '1px solid #0006' }}
      role="img" aria-label={itens.map(x => `${x.nome} ${Math.round(100 * x.f)}%`).join(', ')}>
      {itens.map(x => <div key={x.nome} title={`${x.nome}: ${g1(100 * x.f)}%`} style={{ width: `${100 * x.f}%`, background: x.cor }} />)}
    </div>
    <div style={{ ...LINHA, marginTop: 4, fontSize: 11 }}>
      {itens.filter(x => x.f >= 0.01).map(x => <span key={x.nome}><i style={amostra(x.cor)} />{x.nome} {Math.round(100 * x.f)}%</span>)}
    </div>
  </div>;
}
