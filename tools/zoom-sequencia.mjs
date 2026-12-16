// tools/zoom-sequencia.mjs
// -----------------------------------------------------------------------------
// Quadros DURANTE o zoom, para julgar a entrada das camadas de tile.
//
//   node tools/zoom-sequencia.mjs --rotulo=antes [--lat= --lng=] [--de=1.2 --ate=0.02]
//        [--quadros=10 --intervalo=450] [--url=?x=1] [--modo=mapa]
//
// Uma captura parada não mostra o defeito: ele acontece na transição.
// -----------------------------------------------------------------------------
import fs from 'node:fs';
import path from 'node:path';
import { abrirChrome, esperar } from './cdp.mjs';

const arg = (k, d) => { const p = process.argv.find(a => a.startsWith(`--${k}=`)); return p ? p.slice(k.length + 3) : d; };
const rotulo = arg('rotulo', 'zoom'), lat = Number(arg('lat', '-22.75')), lng = Number(arg('lng', '-45.1'));
const de = Number(arg('de', '1.2')), ate = Number(arg('ate', '0.02'));
const quadros = Number(arg('quadros', '10')), intervalo = Number(arg('intervalo', '450'));
const saida = path.resolve('docs/evidencias/globo');
fs.mkdirSync(saida, { recursive: true });

const ch = await abrirChrome({ perfil: 'obs-chrome-zoom', largura: 1280, altura: 800 });
try {
  await ch.ir('http://127.0.0.1:5173/' + arg('url', ''));
  await ch.avaliar(`performance.setResourceTimingBufferSize(20000)`);
  await esperar(9000);
  const st = (m) => ch.avaliar(`performance.getEntriesByType('resource').map(e=>e.name).find(n=>n.includes('/src/store/${m}.ts')) ?? '/src/store/${m}.ts'`);
  await ch.avaliar(`import(${JSON.stringify(await st('globeStore'))}).then(m => { const s = m.useGlobeStore.getState();
    if (s.rotate) s.toggleRotate(); ${arg('modo', '') === 'mapa' ? "s.setModo('mapa');" : ''} return 1; })`);
  await ch.avaliar(`import(${JSON.stringify(await st('layerStore'))}).then(m => { const s = m.useLayerStore.getState(); s.setWind(false); s.setOpenaqOn(false); return 1; })`);
  const ui = await st('uiStore');
  const focar = (a) => ch.avaliar(`import(${JSON.stringify(ui)}).then(m => { m.useUIStore.getState().focar(${lat}, ${lng}, ${a}); return 1; })`);
  await focar(de);
  await esperar(15000);
  await ch.avaliar(`document.querySelectorAll('aside, header, footer, [class*="dock"], [class*="toolbar"], [class*="status"]').forEach(e => e.style.visibility='hidden')`);
  // O zoom acontece em passos iguais em log, como a roda do mouse faria.
  const passo = (ate / de) ** (1 / (quadros - 1));
  let alt = de;
  for (let k = 0; k < quadros; k++) {
    await focar(alt);
    await esperar(intervalo);
    await ch.captura(path.join(saida, `${rotulo}-q${String(k).padStart(2, '0')}.png`));
    alt *= passo;
  }
  console.log(`${quadros} quadros em ${saida}\${rotulo}-q*.png`);
} finally { ch.fechar(); }
