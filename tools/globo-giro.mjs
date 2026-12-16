// tools/globo-giro.mjs
// -----------------------------------------------------------------------------
// UM MARCADOR INDO DO CENTRO ATE A BORDA DO DISCO.
//
//   node tools/globo-giro.mjs --rotulo=antes --lat=15.3 --lng=-101.4
//        [--alt=1.2 --passos=6 --ate=85]
//
// O defeito relatado em 23/09/2026 -- "o simbolo entra no chao e some de um
// jeito nao elegante ao girar" -- so aparece na SEQUENCIA: a camera afasta o
// ponto do centro, e perto do limbo a esfera passa a cortar o sprite.
// A camera gira em longitude; o alvo fica parado.
// -----------------------------------------------------------------------------
import fs from 'node:fs';
import path from 'node:path';
import { abrirChrome, esperar } from './cdp.mjs';

const arg = (k, d) => { const p = process.argv.find(a => a.startsWith(`--${k}=`)); return p ? p.slice(k.length + 3) : d; };
const rotulo = arg('rotulo', 'giro');
const lat = Number(arg('lat', '15.3')), lng = Number(arg('lng', '-101.4'));
const alt = Number(arg('alt', '1.2')), passos = Number(arg('passos', '6')), ate = Number(arg('ate', '85'));
const saida = path.resolve('docs/evidencias/globo');
fs.mkdirSync(saida, { recursive: true });

const ch = await abrirChrome({ perfil: 'obs-chrome-giro', largura: 1100, altura: 900 });
try {
  await ch.ir('http://127.0.0.1:5173/' + arg('url', ''));
  await esperar(9000);
  const st = (m) => ch.avaliar(`performance.getEntriesByType('resource').map(e=>e.name).find(n=>n.includes('/src/store/${m}.ts')) ?? '/src/store/${m}.ts'`);
  await ch.avaliar(`import(${JSON.stringify(await st('globeStore'))}).then(m => { const s = m.useGlobeStore.getState(); if (s.rotate) s.toggleRotate(); return 1; })`);
  await ch.avaliar(`import(${JSON.stringify(await st('layerStore'))}).then(m => { const s = m.useLayerStore.getState(); s.setWind(false); return 1; })`);
  const ui = await st('uiStore');
  for (let k = 0; k <= passos; k++) {
    const d = (ate * k) / passos;
    await ch.avaliar(`import(${JSON.stringify(ui)}).then(m => { m.useUIStore.getState().focar(${lat}, ${lng + d}, ${alt}); return 1; })`);
    await esperar(k === 0 ? 7000 : 2600);
    if (k === 0) await ch.avaliar(`document.querySelectorAll('aside, header, footer, [class*="dock"], [class*="toolbar"], [class*="status"]').forEach(e => e.style.visibility='hidden')`);
    await ch.captura(path.join(saida, `${rotulo}-g${k}.png`));
    console.log(`passo ${k}: camera ${(lng + d).toFixed(1)}°, alvo a ${d.toFixed(0)}° do centro`);
  }
} finally { ch.fechar(); }
