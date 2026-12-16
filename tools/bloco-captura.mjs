// tools/bloco-captura.mjs
// -----------------------------------------------------------------------------
// Captura do RECORTE 3D PADRÃO, do jeito que ele abre para quem usa o app --
// sem flag na URL. É a régua do "antes e depois": se a captura não muda, o
// passo não mudou nada para o usuário.
//
//   pré-requisitos: backend em :3001 e Vite em :5173
//   node tools/bloco-captura.mjs --rotulo=antes [--lat=-23.87 --lng=-46.42]
//        [--camadas=elevacao,declividade,orientacao,sombreamento]
//
// Grava em docs/evidencias/bloco-padrao/<rotulo>-<camada>.png.
// -----------------------------------------------------------------------------

import fs from 'node:fs';
import path from 'node:path';
import { abrirChrome, esperar } from './cdp.mjs';

const arg = (k, d) => process.argv.find(a => a.startsWith(`--${k}=`))?.split('=')[1] ?? d;
const rotulo = arg('rotulo', 'captura'), lat = arg('lat', '-23.87'), lng = arg('lng', '-46.42');
const camadas = arg('camadas', 'elevacao').split(',');
const caminho = arg('caminho', ''), zoom = Number(arg('zoom', '0'));
// --lado=500 troca o lado do recorte; --botoes=A|B clica cada botão pelo texto
// e captura depois de cada um; --rolar=Sismos traz aquele título à vista no
// painel antes das capturas (a coluna do painel rola).
const lado = arg('lado', ''), botoes = arg('botoes', '') ? decodeURIComponent(arg('botoes', '')).split('|') : [];
const rolar = arg('rolar', '');
const ROTULO = { elevacao: 'Elevação', declividade: 'Declividade', orientacao: 'Orientação', sombreamento: 'Sombreamento' };
const saida = path.resolve('docs/evidencias/bloco-padrao');
fs.mkdirSync(saida, { recursive: true });

const ch = await abrirChrome({ perfil: 'obs-chrome-bloco', largura: 1600, altura: 1000, gpu: 'hardware' });
const arquivos = [];
try {
  await ch.ir(`http://127.0.0.1:5173/${caminho ? `?terrainPath=${caminho}` : ''}`);
  await esperar(6000);
  // A URL EXATA que a página carregou. Depois de uma edição, o Vite serve o
  // módulo como blocoStore.ts?t=<carimbo>; importar sem o carimbo dá OUTRA
  // instância do store, e abrir o painel nela não abre nada na tela -- foi o
  // que aconteceu na primeira captura "depois".
  const urlDoStore = await ch.avaliar(`performance.getEntriesByType('resource').map(e => e.name)
    .find(n => n.includes('/src/store/blocoStore.ts')) ?? '/src/store/blocoStore.ts'`);
  const store = (expr) => ch.avaliar(`import(${JSON.stringify(urlDoStore)}).then(m => { const s = m.useBlocoStore.getState(); ${expr} })`);
  await store(`s.abrir(${lat}, ${lng}); ${lado ? `s.setLadoKm(${Number(lado)});` : ''} return true;`);
  // Espera o relevo: o store diz quando terminou de montar.
  for (let i = 0; i < 300; i++) {
    // Pronto é: relevo em grade carregado (worker/legacy) OU o painel por tiles
    // sem "montando o terreno" na tela -- por tiles não existe relevo em grade.
    const grade = await store('return !!s.relevo && !s.carregando;');
    const tiles = await ch.avaliar(`(() => { const t = document.querySelector('section.bloco')?.innerText ?? '';
      return /Detalhe na tela/.test(t) && !/montando o terreno/.test(t) && !/refinando/.test(t); })()`);
    if (grade || tiles) break;
    await esperar(300);
  }
  await esperar(2500);
  // O catálogo sísmico chega por rede, depois do terreno.
  for (let i = 0; i < 100; i++) {
    const t = await ch.avaliar(`document.querySelector('section.bloco')?.innerText ?? ''`);
    if (!/Consultando o catálogo/.test(t)) break;
    await esperar(300);
  }
  if (rolar) await ch.avaliar(`(() => { const h = [...document.querySelectorAll('section.bloco h3')]
    .find(h => h.textContent.trim() === ${JSON.stringify(rolar)}); h?.scrollIntoView({ block: 'start' }); return !!h; })()`);
  await esperar(800);
  const caixa = () => ch.avaliar(`(() => { const e = document.querySelector('section.bloco'); if (!e) return null;
    const r = e.getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height }; })()`);
  for (const c of camadas) {
    if (c !== 'elevacao') {
      const ok = await ch.avaliar(`(() => { const b = [...document.querySelectorAll('section.bloco button')]
        .find(b => b.textContent.trim() === ${JSON.stringify(ROTULO[c])}); if (!b) return false; b.click(); return true; })()`);
      if (!ok) { console.log(`camada ${c}: botão não existe neste painel`); continue; }
      // A análise é calculada na primeira camada que precisa dela.
      for (let i = 0; i < 200; i++) {
        const t = await ch.avaliar(`document.querySelector('section.bloco')?.innerText ?? ''`);
        if (!/Calculando a análise/.test(t)) break;
        await esperar(300);
      }
      await esperar(1500);
    }
    const r = await caixa();
    arquivos.push(await ch.captura(path.join(saida, `${rotulo}-${c}.png`), r ?? undefined));
  }
  for (const [k, b] of botoes.entries()) {
    const ok = await ch.avaliar(`(() => { const e = [...document.querySelectorAll('section.bloco button')]
      .find(e => e.textContent.trim() === ${JSON.stringify(b)}); if (!e) return false; e.click(); return true; })()`);
    if (!ok) { console.log(`botão "${b}" não existe`); continue; }
    await esperar(3000);
    arquivos.push(await ch.captura(path.join(saida, `${rotulo}-botao${k + 1}.png`), (await caixa()) ?? undefined));
  }
  // APROXIMAR: roda do mouse sobre o centro do palco, como a pessoa faz.
  if (zoom > 0) {
    const p = await ch.avaliar(`(() => { const r = document.querySelector('section.bloco .bloco-palco').getBoundingClientRect();
      return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`);
    for (let k = 0; k < zoom; k++) {
      await ch.cdp('Input.dispatchMouseEvent', { type: 'mouseWheel', x: p.x, y: p.y, deltaX: 0, deltaY: -240 });
      await esperar(250);
    }
    // Tempo para o LOD refinar (por tiles); no bloco por grade não muda nada.
    for (let i = 0; i < 60; i++) {
      const tx = await ch.avaliar(`document.querySelector('section.bloco')?.innerText ?? ''`);
      if (!/refinando/.test(tx)) break;
      await esperar(500);
    }
    await esperar(2000);
    arquivos.push(await ch.captura(path.join(saida, `${rotulo}-aproximado.png`), (await caixa()) ?? undefined));
    const linhas = (await ch.avaliar(`document.querySelector('section.bloco')?.innerText ?? ''`)).split('\n');
    const i = linhas.findIndex(l => /Detalhe na tela|^Amostra/.test(l));
    console.log('detalhe depois de aproximar:', linhas.slice(i, i + 3).join(' | '));
  }
  console.log(arquivos.join('\n'));
  if (ch.console.length) console.log('console:', ch.console.slice(0, 6));
} finally { ch.fechar(); }
