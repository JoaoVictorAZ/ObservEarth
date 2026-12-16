// src/diagnostics/terrainAnaliseProbe.ts
// -----------------------------------------------------------------------------
// SONDA DA E7.4/E7.5 NO NAVEGADOR.
// -----------------------------------------------------------------------------
// O que só o navegador responde:
//
//   - o GLSL das camadas COMPILA? tipos e testes de Node não compilam shader;
//   - trocar de camada cria malha ou pede tile? (a meta da E7.4 é zero);
//   - a análise real, sobre Terrarium, chega ao fim e pinta alguma coisa?
//   - mover o sol refaz só a sombra, também no worker de verdade? (E7.3)
//
// A página não decide nada: expõe `window.__sonda`, e quem conduz é
// `tools/terrain-analise-probe.mjs`, que tira as capturas e grava o relatório.
// -----------------------------------------------------------------------------

import { TiledScene } from '../terrain/adapters/tiledScene.ts';
import { caixaEmVolta } from '../bloco/relevoCalculo.ts';
import { terrainAnalysis, terrainPipeline } from '../terrain/pipeline/service.ts';
import type { Camada } from '../terrain/analysis/atlas.ts';

const erros: string[] = [];
const original = console.error.bind(console);
console.error = (...a: unknown[]) => { erros.push(a.map(String).join(' ').slice(0, 1500)); original(...a); };
window.addEventListener('error', e => erros.push(String(e.message)));

const status = document.getElementById('status')!;
const params = new URLSearchParams(location.search);
const lat = Number(params.get('lat') ?? -23.87), lng = Number(params.get('lng') ?? -46.42);
const lado = Number(params.get('lado') ?? 40);
const cx = caixaEmVolta(lat, lng, lado);
const cena = new TiledScene(document.getElementById('scene')!, {
  extent: { west: cx.lngOeste, east: cx.lngLeste, south: cx.latSul, north: cx.latNorte }, exaggeration: 4,
});
new ResizeObserver(() => cena.resize()).observe(document.getElementById('scene')!);

const esperar = async (cond: () => boolean, ms: number) => {
  const fim = performance.now() + ms;
  while (performance.now() < fim) { if (cond()) return true; await new Promise(r => setTimeout(r, 100)); }
  return false;
};

/** Contadores que a meta da E7.4 compara antes e depois. */
function contadores() {
  const s = cena.snapshot();
  return {
    malhasCriadas: s.malhasCriadas,
    pedidosDeTile: terrainPipeline().snapshot().tiles.started,
    desenhados: s.manager.draw,
    analise: terrainAnalysis().estatisticas(),
  };
}

(window as unknown as { __sonda: unknown }).__sonda = {
  erros,
  async assentar(ms = 90000) {
    const ok = await esperar(() => { const s = cena.snapshot(); return s.settled && s.manager.draw > 0; }, ms);
    status.textContent = ok ? 'terreno assentado' : 'terreno NÃO assentou';
    return { ok, ...contadores() };
  },
  camada(c: Camada) { cena.definirCamada(c); status.textContent = `camada: ${c}`; return contadores(); },
  sol(az: number, el?: number) { cena.definirSol(az, el); return contadores(); },
  async analisePronta(ms = 120000) {
    const t0 = performance.now();
    await esperar(() => ['pronta', 'erro', 'indisponivel'].includes(cena.estadoDaAnalise().estado), ms);
    return { ms: performance.now() - t0, estado: cena.estadoDaAnalise(), ...contadores() };
  },
  contadores,
  snapshot: () => { const s = cena.snapshot(); return { camada: s.camada, trocasDeCamada: s.trocasDeCamada,
    malhasCriadas: s.malhasCriadas, analise: s.analise, gpu: s.gpu, procedencia: s.procedencia }; },
};
status.textContent = 'cena criada';
