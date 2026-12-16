// tools/bloco-zoom.mjs
// -----------------------------------------------------------------------------
// O RECORTE 3D DURANTE O ZOOM: nível, tiles e quadros.
//
//   node tools/bloco-zoom.mjs --rotulo=antes [--lat= --lng= --passos=10]
//
// O defeito de troca de nível não aparece numa captura parada: ele é a
// sequência. Aqui cada passo da roda do mouse vira uma linha de número e um
// quadro em docs/evidencias/bloco-padrao/.
// -----------------------------------------------------------------------------
import fs from 'node:fs';
import path from 'node:path';
import { abrirChrome, esperar } from './cdp.mjs';

const arg = (k, d) => { const p = process.argv.find(a => a.startsWith(`--${k}=`)); return p ? p.slice(k.length + 3) : d; };
const rotulo = arg('rotulo', 'zoom'), lat = arg('lat', '-23.87'), lng = arg('lng', '-46.42');
const passos = Number(arg('passos', '10')), espera = Number(arg('espera', '1200'));
const saida = path.resolve('docs/evidencias/bloco-padrao');
fs.mkdirSync(saida, { recursive: true });

const ch = await abrirChrome({ perfil: 'obs-chrome-bloco', largura: 1600, altura: 1000, gpu: 'hardware' });
try {
  await ch.ir('http://127.0.0.1:5173/' + arg('url', ''));
  await esperar(6000);
  const urlStore = await ch.avaliar(`performance.getEntriesByType('resource').map(e => e.name)
    .find(n => n.includes('/src/store/blocoStore.ts')) ?? '/src/store/blocoStore.ts'`);
  await ch.avaliar(`import(${JSON.stringify(urlStore)}).then(m => { m.useBlocoStore.getState().abrir(${lat}, ${lng}); return 1; })`);
  for (let i = 0; i < 60; i++) {
    const t = await ch.avaliar(`document.querySelector('section.bloco')?.innerText ?? ''`);
    if (/Detalhe na tela/.test(t) && !/montando o terreno/.test(t)) break;
    await esperar(500);
  }
  await esperar(2500);
  const palco = await ch.avaliar(`(() => { const r = document.querySelector('section.bloco .bloco-palco').getBoundingClientRect();
    return JSON.stringify({ x: r.x + r.width / 2, y: r.y + r.height / 2 }); })()`);
  const p = JSON.parse(palco);
  // Lido da própria cena (window.obsBloco), e não do texto do painel: o painel
  // mostra só o nível mais fino, e o que interessa aqui é o conjunto.
  const linha = async () => JSON.parse(await ch.avaliar(`JSON.stringify(window.obsBloco?.niveisDesenhados?.() ?? null)`) ?? 'null');
  console.log('passo  níveis NA VISTA (z:tiles)          espalhamento  trocas');
  for (let k = 0; k <= passos; k++) {
    if (k > 0) {
      await ch.cdp('Input.dispatchMouseEvent', { type: 'mouseWheel', x: p.x, y: p.y, deltaX: 0, deltaY: -240 });
      await esperar(espera);
    }
    const l = await linha();
    const desc = l ? l.visiveis.map((x) => `${x.z}:${x.n}`).join(' ') : '-';
    console.log(`  ${String(k).padStart(2)}   ${desc.padEnd(36)} ${String(l?.espalhamentoNaVista ?? '-').padStart(6)}  ${String(l?.trocasDeNivel ?? '-').padStart(5)}  ${(l?.motivos ?? []).join(' ')}`);
    await ch.captura(path.join(saida, `${rotulo}-z${String(k).padStart(2, '0')}.png`),
      JSON.parse(await ch.avaliar(`(() => { const r = document.querySelector('section.bloco .bloco-palco').getBoundingClientRect();
        return JSON.stringify({ x: r.x, y: r.y, width: r.width, height: r.height }); })()`)));
  }
  if (ch.console.length) console.log('console:', ch.console.slice(0, 5));
} finally { ch.fechar(); }
