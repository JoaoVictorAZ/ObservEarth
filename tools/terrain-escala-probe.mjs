// tools/terrain-escala-probe.mjs
// -----------------------------------------------------------------------------
// E8.1 (escala) e E8.4 (longevidade) num Chrome headless.
//
//   pré-requisitos: backend em :3001 e Vite em :5173
//   node tools/terrain-escala-probe.mjs --etapa=escala
//   node tools/terrain-escala-probe.mjs --etapa=ciclos
//   node tools/terrain-escala-probe.mjs --etapa=sessao --minutos=30
//
// O QUE É "NÃO CRESCER" -- e a primeira versão deste critério errou.
//
// Ela ajustava uma reta à série depois do primeiro quarto e acusava tendência
// se a projeção passasse de 5% do orçamento. Na primeira execução (50 ciclos
// de painel, 21/09) acusou crescimento de CPU: 0,7 → 33,8 MiB. Era o cache LRU
// ENCHENDO -- cada ciclo abre uma região nova, e o cache só começa a despejar
// quando chega ao teto de 128 MiB, que 50 regiões não alcançam. Aquecimento,
// não vazamento. E o heap do JavaScript cresceu JUNTO, porque o DEM decodificado
// mora nele: descontado o cache, o heap ficou em ~15 MiB do começo ao fim.
//
// Então são dois critérios:
//
//   CACHE (CPU, GPU): nunca acima do teto; nada protegido depois de fechar; e
//   patamar avaliado SÓ DEPOIS DE SATURAR (85% do teto). Se não saturou, o
//   relatório diz isso -- o patamar não é demonstrável naquele percurso, e o
//   perfil de baixa memória (--baixa, 16 MiB) existe para forçar a saturação.
//
//   HEAP FORA DO CACHE: heap do JavaScript menos a CPU residente do cache.
//   Esse não tem motivo legítimo para crescer; reta depois do aquecimento, e
//   mais de 5% do próprio patamar ao longo da série é tendência.
// -----------------------------------------------------------------------------

import fs from 'node:fs';
import path from 'node:path';
import { abrirChrome, esperar } from './cdp.mjs';

const arg = (k, d) => process.argv.find(a => a.startsWith(`--${k}=`))?.split('=')[1] ?? d;
const etapa = arg('etapa', 'escala');
const saida = path.resolve('docs/evidencias/etapa8');
fs.mkdirSync(saida, { recursive: true });

/** Mínimos quadrados sobre a série após o aquecimento. */
export function tendencia(valores, referencia) {
  const v = valores.filter(x => x != null);
  const ini = Math.floor(v.length / 4), y = v.slice(ini);
  if (y.length < 4) return null;
  const n = y.length, mx = (n - 1) / 2, my = y.reduce((a, b) => a + b, 0) / n;
  let num = 0, den = 0;
  for (let i = 0; i < n; i++) { num += (i - mx) * (y[i] - my); den += (i - mx) ** 2; }
  const inclinacao = num / den, projetado = inclinacao * (n - 1);
  const ref = referencia ?? my;
  return { amostras: n, media: my, maximo: Math.max(...y), inclinacaoPorAmostra: inclinacao,
    crescimentoProjetado: projetado, fracaoDaReferencia: ref ? projetado / ref : 0,
    temTendencia: ref ? projetado / ref > 0.05 : false };
}

/** Patamar de um cache: só depois de ele chegar perto do teto. */
function patamarDeCache(valores, limite) {
  const v = valores.filter(x => x != null);
  const i = v.findIndex(x => x >= 0.85 * limite);
  const max = Math.max(...v);
  if (i < 0) return { saturou: false, maximo: max, limite, dentroDoTeto: max <= limite,
    nota: `não saturou (máximo ${(100 * max / limite).toFixed(0)}% do teto): patamar não demonstrável neste percurso` };
  const depois = v.slice(i);
  const t = depois.length >= 4 ? tendencia(depois, limite) : null;
  return { saturou: true, amostraDaSaturacao: i, amostrasDepois: depois.length, maximo: max, limite,
    dentroDoTeto: max <= limite, faixaDepoisDeSaturar: [Math.min(...depois), Math.max(...depois)], tendencia: t,
    temTendencia: t ? t.temTendencia : false };
}

function avaliar(serie) {
  const col = k => serie.map(s => s[k]);
  const lim = serie[0];
  const foraDoCache = serie.map(s => s.heapJs == null ? null : s.heapJs - s.cpuResidente);
  return {
    cpu: { ...patamarDeCache(col('cpuResidente'), lim.cpuLimite),
      comReservaDentroDoTeto: Math.max(...serie.map(s => s.cpuResidente + s.cpuReservado)) <= lim.cpuLimite },
    gpu: patamarDeCache(col('gpuResidente'), lim.gpuLimite ?? serie.find(s => s.gpuLimite)?.gpuLimite),
    nosDeMetadados: { maximo: Math.max(...col('nos').filter(x => x != null)), teto: 256 },
    heapForaDoCache: tendencia(foraDoCache),
    filas: { tilesPicoFila: Math.max(...col('tilesPicoFila')), tilesPicoAtivos: Math.max(...col('tilesPicoAtivos')),
      tilesPicoBytes: Math.max(...col('tilesPicoBytes')), estagiosNaFilaMax: Math.max(...col('estagiosNaFila')) },
    contextosVivos: [...new Set(col('contextosVivos'))],
    quadroP95Max: Math.max(...col('quadroP95').filter(x => x != null)),
  };
}

const baixa = process.argv.includes('--baixa');
const ch = await abrirChrome({ perfil: 'obs-chrome-e8', extras: ['--enable-precise-memory-info', '--js-flags=--expose-gc'] });
const rel = { etapa, perfil: baixa ? 'baixa-memoria' : 'referencia', iniciadoEm: new Date().toISOString(), navegador: ch.exe };
const gc = () => ch.avaliar('typeof gc === "function" ? (gc(), true) : false');
let falhou = false;
try {
  await ch.ir(`http://127.0.0.1:5173/terrain-escala-probe.html${baixa ? '?terrainBudget=low' : ''}`);
  for (let i = 0; i < 150; i++) { if (await ch.avaliar('typeof window.__sonda !== "undefined"').catch(() => false)) break; await esperar(200); }
  rel.webgl = await ch.avaliar(`(() => { const gl = document.createElement('canvas').getContext('webgl2');
    return gl ? gl.getParameter(gl.RENDERER) : null; })()`);
  rel.limites = await ch.avaliar('__sonda.limites()');

  if (etapa === 'escala') {
    // Sintético: árvore de 21 níveis com tiles de 64² -- o dataset lógico
    // (soma de 4^z tiles de 64²·5 bytes) passa de 10^16 bytes.
    const t0 = Date.now();
    rel.sintetico = await ch.avaliar('__sonda.percurso("synthetic", 48, 60, 2500)', 3600e3);
    rel.sinteticoMs = Date.now() - t0;
    await gc();
    const t1 = Date.now();
    rel.terrarium = await ch.avaliar('__sonda.percurso("terrarium", 24, 40, 4000, 3)', 3600e3);
    rel.terrariumMs = Date.now() - t1;
    rel.avaliacao = { sintetico: avaliar(rel.sintetico), terrarium: avaliar(rel.terrarium) };
    const bytesLogicos = Array.from({ length: 21 }, (_, z) => 4 ** z).reduce((a, b) => a + b, 0) * 64 * 64 * 5;
    rel.datasetLogicoSintetico = { bytes: bytesLogicos, vezesOrcamentoCpu: bytesLogicos / rel.limites.cpuBytes,
      vezesOrcamentoGpu: bytesLogicos / rel.limites.gpuBytes };
  } else if (etapa === 'ciclos') {
    // 50 é o mínimo do plano (E8.4). Mais que o teto do cache de estatística
    // (64 recortes) é o que separa 'limitado, ainda enchendo' de 'vazamento'.
    const n = Number(arg('ciclos', '50')), aberto = Number(arg('ms-aberto', '6000'));
    rel.nCiclos = n;
    rel.ciclos = await ch.avaliar(`__sonda.ciclos(${n}, 60, ${aberto})`, 3 * 3600e3);
    await gc();
    rel.aposCiclos = await ch.avaliar('__sonda.amostra("apos-ciclos-gc")');
    rel.perdaDeContexto = await ch.avaliar('__sonda.perdaDeContexto(30000)', 120e3);
    const fechados = rel.ciclos.map(c => c.fechado);
    rel.avaliacao = { fechados: avaliar(fechados), abertos: avaliar(rel.ciclos.map(c => c.aberto)),
      // Depois de fechar o painel, NADA pode ficar protegido contra despejo:
      // protegido sem dono é exatamente a forma de um vazamento num cache LRU.
      protegidasAposFechar: Math.max(...fechados.map(f => f.cpuProtegidas)),
      gpuAtivasAposFechar: Math.max(...fechados.map(f => f.gpuAtivas ?? 0)) };
  } else if (etapa === 'sessao') {
    const minutos = Number(arg('minutos', '30')), fim = Date.now() + minutos * 60e3;
    rel.rodadas = [];
    let r = 0;
    while (Date.now() < fim) {
      const serie = await ch.avaliar('__sonda.percurso("synthetic", 8, 60, 1500)', 3600e3);
      const ciclos = await ch.avaliar('__sonda.ciclos(3, 60, 3000)', 3600e3);
      const perda = r % 4 === 3 ? await ch.avaliar('__sonda.perdaDeContexto(30000)', 120e3) : null;
      await gc();
      const depois = await ch.avaliar('__sonda.amostra("fim-da-rodada")');
      rel.rodadas.push({ rodada: r, minuto: +(((Date.now() - (fim - minutos * 60e3)) / 60e3).toFixed(1)),
        ultimo: serie.at(-1), ciclosFechados: ciclos.map(c => c.fechado), perda: perda && { voltou: perda.voltou, ms: perda.msParaVoltar }, depois });
      console.log(`rodada ${r} · min ${rel.rodadas.at(-1).minuto} · cpu ${(depois.cpuResidente / 2 ** 20).toFixed(1)} MiB · heap ${(depois.heapJs / 2 ** 20).toFixed(1)} MiB`);
      r++;
    }
    rel.avaliacao = avaliar(rel.rodadas.map(x => x.depois));
    rel.perdasDeContexto = rel.rodadas.filter(x => x.perda).map(x => x.perda);
  }
  rel.errosDaPagina = await ch.avaliar('__sonda.erros');
  rel.console = ch.console;
  console.log(JSON.stringify(rel.avaliacao, null, 1));
} catch (e) {
  falhou = true; rel.falha = String(e?.stack ?? e); console.error(rel.falha);
  try { rel.errosDaPagina = await ch.avaliar('__sonda.erros', 5000); } catch {}
  rel.console = ch.console;
} finally {
  const arq = path.join(saida, `${etapa}${baixa ? '-baixa' : ''}-${rel.iniciadoEm.replace(/[^0-9]/g, '').slice(0, 14)}.json`);
  fs.writeFileSync(arq, JSON.stringify(rel, null, 1) + '\n');
  console.log('relatório:', path.relative(process.cwd(), arq));
  ch.fechar();
  process.exit(falhou ? 1 : 0);
}
