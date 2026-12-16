// src/diagnostics/terrainEscalaProbe.ts
// -----------------------------------------------------------------------------
// SONDA DA E8.1 E DA E8.4 NO NAVEGADOR.
// -----------------------------------------------------------------------------
// A pergunta das duas etapas é a mesma, em escalas de tempo diferentes: depois
// de aquecer, os recursos PARAM de crescer?
//
//   E8.1  muitos recortes espalhados pelo mundo, com zoom e deslocamento em
//         cada um, sobre um dataset lógico ordens de grandeza maior que os
//         orçamentos. Se a residência acompanhar o percurso em vez de o
//         orçamento, a arquitetura não escala -- só demora mais para cair.
//   E8.4  o mesmo, por tempo longo, com o painel abrindo e fechando e com o
//         contexto WebGL perdido e restaurado no meio.
//
// A página só executa e mede. Quem decide o que é "crescimento" é o condutor,
// `tools/terrain-escala-probe.mjs`, com a regressão sobre a série inteira.
// -----------------------------------------------------------------------------

import { TiledScene, type TiledSceneOptions } from '../terrain/adapters/tiledScene.ts';
import { terrainPipeline } from '../terrain/pipeline/service.ts';
import { cpuResources, RESOURCE_LIMITS } from '../terrain/resources/memory.ts';
import { instantaneoDeContextos } from '../render/contextos.ts';
import type { GeoExtent } from '../terrain/core/contracts.ts';
import type { Camada } from '../terrain/analysis/atlas.ts';

const host = document.getElementById('scene')!;
const status = document.getElementById('status')!;
const erros: string[] = [];
const original = console.error.bind(console);
console.error = (...a: unknown[]) => { erros.push(a.map(String).join(' ').slice(0, 1500)); original(...a); };
window.addEventListener('error', e => erros.push(String(e.message)));

let cena: TiledScene | null = null;
const dormir = (ms: number) => new Promise(r => setTimeout(r, ms));
/**
 * Coleta de lixo antes de cada amostra de heap. Sem ela a série é dente de
 * serra -- lixo ainda não coletado -- e a primeira execução acusou 24% de
 * "crescimento" que era só isso. Só existe com --js-flags=--expose-gc.
 */
const coletar = () => (globalThis as unknown as { gc?: () => void }).gc?.();

/** Recorte quadrado de `ladoKm` em volta de um ponto, sem sair do Mercator. */
function recorte(lat: number, lng: number, ladoKm: number): GeoExtent {
  const dLat = ladoKm / 2 / 111.32, dLng = ladoKm / 2 / (111.32 * Math.max(0.05, Math.cos(lat * Math.PI / 180)));
  const s = Math.max(-84.9, lat - dLat), n = Math.min(84.9, lat + dLat);
  let w = lng - dLng, e = lng + dLng;
  if (w < -180) w += 360; if (e > 180) e -= 360;
  return { west: w, east: e, south: s, north: n };
}

async function assentar(ms: number) {
  const fim = performance.now() + ms;
  while (performance.now() < fim) {
    const s = cena?.snapshot();
    if (s && s.settled && s.manager.draw > 0) return true;
    await dormir(120);
  }
  return false;
}

/** Tudo que pode crescer, num instante. */
function amostra(rotulo: string) {
  const s = cena?.snapshot();
  const p = terrainPipeline().snapshot();
  const cpu = cpuResources.snapshot();
  const mem = (performance as unknown as { memory?: { usedJSHeapSize: number } }).memory;
  return {
    t: Math.round(performance.now()), rotulo,
    cpuResidente: cpu.bytes.resident, cpuReservado: cpu.bytes.reserved, cpuLimite: cpu.bytes.limit, cpuPico: cpu.bytes.peak,
    cpuEntradas: cpu.entries, cpuProtegidas: cpu.protectedEntries,
    gpuResidente: s?.gpu.bytes.resident ?? null, gpuLimite: s?.gpu.bytes.limit ?? null, gpuPico: s?.gpu.bytes.peak ?? null,
    gpuEntradas: s?.gpu.entries ?? null, gpuAtivas: s?.gpu.active ?? null, gpuTexturas: s?.gpu.textures ?? null,
    nos: s?.manager.nodes ?? null, pendentes: s?.manager.pending ?? null, desenhados: s?.manager.draw ?? null,
    tilesAtivos: p.tiles.active, tilesNaFila: p.tiles.queued, tilesReservado: p.tiles.reservedBytes,
    tilesPicoFila: p.tiles.peakQueued, tilesPicoAtivos: p.tiles.peakActive, tilesPicoBytes: p.tiles.peakBytes,
    estagiosNaFila: p.stages.queued, estagiosReservado: p.stages.reservedBytes,
    workersNaFila: p.workers.queued,
    contextosVivos: instantaneoDeContextos().vivos,
    heapJs: mem?.usedJSHeapSize ?? null,
    quadroP95: s?.frameCpuMs.p95 ?? null, quadroMax: s?.frameCpuMs.max ?? null,
  };
}

function configurar(o: TiledSceneOptions) {
  if (!cena) cena = new TiledScene(host, o);
  else cena.configure(o);
}

/** Zoom e deslocamento dentro do recorte: é o que força a árvore a descer e a subir. */
async function passeio(msPorPasso: number) {
  if (!cena) return;
  cena.home(); await assentar(msPorPasso);
  for (const f of [0.55, 0.55, 0.55]) { cena.zoom(f); await assentar(msPorPasso); }
  cena.pan(0.25); await assentar(msPorPasso);
  cena.pan(-0.5); await assentar(msPorPasso);
  for (const f of [1.8, 1.8, 1.8]) { cena.zoom(f); await assentar(msPorPasso); }
}

/** Pontos espalhados pelo mundo: espiral de Fibonacci, cobrindo o globo sem repetir região. */
function pontos(n: number) {
  const out: [number, number][] = [];
  for (let i = 0; i < n; i++) {
    const lat = Math.asin(1 - 2 * (i + 0.5) / n) * 180 / Math.PI;
    const lng = ((i * 137.508) % 360) - 180;
    out.push([Math.max(-80, Math.min(80, lat)), lng]);
  }
  return out;
}

/** Lugares reais com feições que a matriz da seção 9 exige. */
const REAIS: [string, number, number][] = [
  ['planicie-amazonia', -3.1, -60.0], ['montanha-himalaia', 27.99, 86.93], ['costa-rio', -22.95, -43.2],
  ['oceano-pacifico', -10, -140], ['antimeridiano-fiji', -17.8, 179.9], ['limite-mercator-svalbard', 78.2, 15.6],
  ['serra-do-mar', -23.87, -46.42], ['andes-aconcagua', -32.65, -70.0], ['alpes', 45.9, 6.9],
  ['groenlandia-costa', 64.2, -51.7], ['deserto-saara', 23.4, 25.6], ['kilimanjaro', -3.07, 37.35],
];

(window as unknown as { __sonda: unknown }).__sonda = {
  erros,
  limites: () => ({ ...RESOURCE_LIMITS }),
  amostra,

  /**
   * E8.1: percorre `n` recortes. `fonte` sintética usa pontos em espiral pelo
   * globo inteiro; `terrarium` usa os lugares reais acima, em ciclo.
   */
  async percurso(fonte: 'synthetic' | 'terrarium', n: number, ladoKm: number, msPorPasso: number, camadaACada = 0) {
    const serie = [];
    const alvos: [string, number, number][] = fonte === 'synthetic'
      ? pontos(n).map(([la, lo], i) => [`p${i}`, la, lo])
      : Array.from({ length: n }, (_, i) => REAIS[i % REAIS.length]);
    for (let i = 0; i < alvos.length; i++) {
      const [nome, la, lo] = alvos[i];
      status.textContent = `${fonte} ${i + 1}/${alvos.length} · ${nome}`;
      configurar({ extent: recorte(la, lo, ladoKm), source: fonte, exaggeration: 4 });
      // Camada de análise de vez em quando: a análise também reside, e tem que
      // caber no mesmo patamar.
      const camada: Camada = camadaACada && i % camadaACada === camadaACada - 1 ? 'declividade' : 'elevacao';
      cena!.definirCamada(camada);
      await passeio(msPorPasso);
      coletar();
      serie.push({ ...amostra(nome), camada });
    }
    return serie;
  },

  /** E8.4: abre e fecha o painel `n` vezes -- a cena inteira nasce e morre. */
  async ciclos(n: number, ladoKm: number, msAberto: number) {
    const serie = [];
    for (let i = 0; i < n; i++) {
      status.textContent = `ciclo ${i + 1}/${n}`;
      const [la, lo] = pontos(n)[i];
      cena = new TiledScene(host, { extent: recorte(la, lo, ladoKm), source: 'synthetic', exaggeration: 4 });
      await assentar(msAberto);
      const aberto = amostra(`ciclo-${i}-aberto`);
      cena.dispose(); cena = null;
      await dormir(150);
      coletar();
      serie.push({ aberto, fechado: amostra(`ciclo-${i}-fechado`) });
    }
    return serie;
  },

  /** E8.4: perde o contexto WebGL e o restaura; a cobertura tem que voltar. */
  async perdaDeContexto(msParaVoltar: number) {
    if (!cena) configurar({ extent: recorte(-23.87, -46.42, 40), source: 'synthetic', exaggeration: 4 });
    await assentar(15000);
    const antes = amostra('antes-da-perda');
    const ext = cena!.renderer.getContext().getExtension('WEBGL_lose_context');
    if (!ext) return { suportado: false };
    ext.loseContext();
    await dormir(800);
    const perdido = amostra('perdido');
    ext.restoreContext();
    const t0 = performance.now();
    const voltou = await assentar(msParaVoltar);
    return { suportado: true, voltou, msParaVoltar: Math.round(performance.now() - t0), antes, perdido,
      depois: amostra('depois-da-restauracao'), contextos: instantaneoDeContextos() };
  },

  encerrar() { cena?.dispose(); cena = null; return amostra('encerrado'); },
  gerente: () => { const s = cena?.snapshot(); return s ? { ...s.manager, selection: undefined } : null; },
};
status.textContent = 'pronta';
