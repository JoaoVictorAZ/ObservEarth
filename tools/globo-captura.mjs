// tools/globo-captura.mjs
// -----------------------------------------------------------------------------
// Capturas do globo com e sem o ciclo dia/noite, para julgar o visual com
// imagem e não com memória.
//
//   pré-requisitos: backend em :3001 e Vite em :5173
//   node tools/globo-captura.mjs --rotulo=antes [--hora=21] [--dia=2026-09-21]
//        [--lat=-23.55 --lng=-46.63 --alts=1.6,0.3,0.05,0.012] [--sem-ciclo]
//
// Com --alts, voa até o ponto em cada altitude (em raios do globo, a unidade
// do globe.gl) e captura depois que os tiles do mapa de base param de chegar.
//
// Grava em docs/evidencias/globo/<rotulo>-*.png. A hora é UTC: às 21 h o
// terminador cruza o Brasil (fim de tarde em Brasília), que é o enquadramento
// de abertura do aplicativo.
// -----------------------------------------------------------------------------

import fs from 'node:fs';
import path from 'node:path';
import { abrirChrome, esperar } from './cdp.mjs';

// Corta no PRIMEIRO '=' e não em todos: --url=?relevoTiles=0 virava
// '?relevoTiles', a comparação saiu com relevo dos dois lados e as duas
// capturas ficaram idênticas (22/09/2026).
const arg = (k, d) => { const p = process.argv.find(a => a.startsWith(`--${k}=`)); return p ? p.slice(k.length + 3) : d; };
const rotulo = arg('rotulo', 'captura'), hora = Number(arg('hora', '21'));
const dia = arg('dia', new Date().toISOString().slice(0, 10));
const alts = arg('alts', '') ? arg('alts', '').split(',').map(Number) : [];
const lat = Number(arg('lat', '-23.55')), lng = Number(arg('lng', '-46.63'));
const semCiclo = process.argv.includes('--sem-ciclo');
// --sem-camadas desliga vento e qualidade do ar: isola o mapa de base.
const semCamadas = process.argv.includes('--sem-camadas');
// --modo=mapa captura o mapa plano em vez do globo (mesmas altitudes do globe.gl).
const modo = arg('modo', 'globo');
const saida = path.resolve('docs/evidencias/globo');
fs.mkdirSync(saida, { recursive: true });

const ch = await abrirChrome({ perfil: 'obs-chrome-globo', largura: 1440, altura: 900 });
const store = (mod, expr) => ch.avaliar(`import('/src/store/${mod}.ts').then(m => { ${expr} })`);
const arquivos = [];
try {
  await ch.ir('http://127.0.0.1:5173/' + arg('url', ''));
  // O buffer padrão de Resource Timing tem 250 entradas, e o Vite em dev gasta
  // isso só com módulos: a contagem de tiles congelava e a captura saía antes
  // de a base chegar (22/09/2026).
  await ch.avaliar(`performance.setResourceTimingBufferSize(20000)`);
  await esperar(3000);
  await store('timelineStore', `m.useTimelineStore.getState().setDay(${JSON.stringify(dia)}); m.useTimelineStore.getState().setHour(${hora});`);
  await store('globeStore', `const s = m.useGlobeStore.getState(); if (s.rotate) s.toggleRotate();`);
  // Voo de abertura (2,6 s) e texturas remotas.
  await esperar(9000);

  // O painel lateral e as barras cobrem parte do globo; para julgar o planeta
  // eles saem da frente só durante a captura.
  const esconder = `document.querySelectorAll('aside, header, footer, [class*="dock"], [class*="toolbar"], [class*="status"]').forEach(e => e.style.visibility = 'hidden')`;
  await ch.avaliar(esconder);

  const ciclo = async (on) => store('globeStore', `const s = m.useGlobeStore.getState(); if (s.dayNight !== ${on}) s.toggleDayNight();`);
  if (alts.length) {
    await ciclo(!semCiclo);
    if (modo === 'mapa') { await store('globeStore', `m.useGlobeStore.getState().setModo('mapa');`); await esperar(4000); }
    if (semCamadas) await store('layerStore', `const s = m.useLayerStore.getState(); s.setWind(false); s.setOpenaqOn(false);`);
    const urlUi = await ch.avaliar(`performance.getEntriesByType('resource').map(e => e.name).find(n => n.includes('/src/store/uiStore.ts')) ?? '/src/store/uiStore.ts'`);
    const base = () => ch.avaliar(`performance.getEntriesByType('resource').filter(e => e.name.includes('/api/base/')).length`);
    for (const a of alts) {
      await ch.avaliar(`import(${JSON.stringify(urlUi)}).then(m => { m.useUIStore.getState().focar(${lat}, ${lng}, ${a}); return 1; })`);
      await esperar(2500);
      // Espera a base assentar: nenhum tile novo por 2,5 s (ou 40 s no total).
      // Espera imagem E relevo: o relevo chega numa fila separada, e sair
      // antes dele captura o mapa sem sombra (22/09/2026).
      // QUATRO conferências seguidas sem pedido novo. Uma só saía cedo: os
      // tiles chegam em ondas (nível novo, depois o relevo de cada um), e a
      // primeira pausa entre ondas parecia fim (22/09/2026).
      let antes = -1, parado = 0;
      for (let i = 0; i < 40 && parado < 4; i++) {
        const n = await base();
        parado = n === antes ? parado + 1 : 0;
        antes = n; await esperar(2500);
      }
      await ch.avaliar(esconder);
      arquivos.push(await ch.captura(path.join(saida, `${rotulo}-alt${a}.png`)));
      console.log(`alt ${a}: ${await base()} tiles de base pedidos até aqui`);
    }
  } else {
  await ciclo(true); await esperar(1500);
  arquivos.push(await ch.captura(path.join(saida, `${rotulo}-com-ciclo.png`)));
  await ciclo(false); await esperar(1500);
  arquivos.push(await ch.captura(path.join(saida, `${rotulo}-sem-ciclo.png`)));
  await ciclo(true);
  }
  console.log(arquivos.join('\n'));
  if (ch.console.length) console.log('console:', ch.console.slice(0, 8));
} finally {
  ch.fechar();
}
