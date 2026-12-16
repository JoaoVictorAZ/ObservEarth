// tools/sonda-captura.mjs
// -----------------------------------------------------------------------------
// CAPTURA QUE ESPERA O NIVEL FINO CHEGAR. (14/10/2026)
// -----------------------------------------------------------------------------
// O `globo-captura.mjs` espera os PEDIDOS de tile pararem de chegar. Isso nao e
// a mesma coisa que a imagem estar pronta: com o cache do navegador quente os
// pedidos param quase na hora, e a captura sai com a piramide ainda no nivel
// grosso. Foi o que aconteceu em 14/10/2026 -- duas capturas de altitude 0,05
// sairam borradas e identicas, e a diferenca que elas deviam mostrar estava la,
// medida pela sonda, o tempo todo.
//
// Aqui a espera e sobre o ESTADO, e nao sobre a rede: `obsMapaBase` diz qual
// nivel a piramide escolheu e quantos tiles dele ja pintaram. A captura so sai
// quando o nivel para de subir e tudo que esta vivo esta pintado.
//
//   node tools/sonda-captura.mjs --rotulo=x --lat= --lng= --alt= [--url=]
// -----------------------------------------------------------------------------

import fs from 'node:fs';
import path from 'node:path';
import { abrirChrome, esperar } from './cdp.mjs';

const arg = (k, d) => { const p = process.argv.find(a => a.startsWith(`--${k}=`)); return p ? p.slice(k.length + 3) : d; };
const rotulo = arg('rotulo', 'captura');
const lat = Number(arg('lat', '-23.55')), lng = Number(arg('lng', '-46.63'));
const alts = (arg('alts', arg('alt', '0.05'))).split(',').map(Number);
const saida = path.resolve('docs/evidencias/globo');
fs.mkdirSync(saida, { recursive: true });

const ch = await abrirChrome({ perfil: 'obs-chrome-captura', largura: 1440, altura: 900, gpu: 'hardware' });
try {
  await ch.ir('http://127.0.0.1:5173/' + arg('url', ''));
  await esperar(10000);
  await ch.avaliar(`import('/src/store/globeStore.ts').then(m => { const s = m.useGlobeStore.getState(); if (s.rotate) s.toggleRotate(); })`);
  // Sem vento e sem ar: a comparacao e do mapa de base, e particula em
  // movimento muda pixel entre duas capturas por conta propria.
  await ch.avaliar(`import('/src/store/layerStore.ts').then(m => { const s = m.useLayerStore.getState(); s.setWind(false); s.setOpenaqOn(false); })`);
  await esperar(2000);

  for (const alt of alts) {
  await ch.avaliar(`import('/src/store/uiStore.ts').then(m => { m.useUIStore.getState().focar(${lat}, ${lng}, ${alt}); return 1; })`);

  // Espera o ESTADO assentar: o nivel para de mudar e tudo que esta vivo esta
  // pintado, tres conferencias seguidas.
  let antes = '', estavel = 0;
  for (let i = 0; i < 40 && estavel < 3; i++) {
    await esperar(2000);
    const d = await ch.avaliar(`(() => { const b = window.obsMapaBase(); return b.nivel + '/' + b.vivos + '/' + b.pintados + '/' + b.visiveis; })()`);
    const [nivel, vivos, pintados] = String(d).split('/');
    estavel = (d === antes && vivos === pintados) ? estavel + 1 : 0;
    antes = d;
    if (i % 4 === 0) console.log(`  ... nivel ${nivel}, ${pintados}/${vivos} pintados`);
  }
  console.log(`assentou em ${antes} (nivel/vivos/pintados/visiveis)`);
  // O ESTADO QUE DECIDE O NIVEL, impresso junto: sem isto uma captura
  // que saiu diferente do esperado nao diz se a culpa e da flag, da
  // janela ou da camera.
  console.log('vista: ' + await ch.avaliar(`JSON.stringify(window.obsVista())`));
  console.log('fonte: ' + await ch.avaliar(`import('/src/mapaBase.ts').then(m => JSON.stringify(m.BASE_FONTE))`));

  await ch.avaliar(`document.querySelectorAll('aside, header, footer, [class*="dock"], [class*="toolbar"], [class*="status"]').forEach(e => e.style.visibility = 'hidden')`);
  // UM QUADRO NOVO ANTES DA FOTO. O aplicativo desenha sob demanda; se o
  // ultimo quadro e de antes de esconder os paineis, a captura sai do
  // estado velho. Acordar o laco e esperar tres quadros resolve.
  await ch.avaliar(`new Promise((p) => { window.dispatchEvent(new Event('resize')); let n = 0;
    const passo = () => { n++; if (n < 4) requestAnimationFrame(passo); else p(n); };
    requestAnimationFrame(passo); })`);
  await esperar(1200);
  const arquivo = await ch.captura(path.join(saida, `${rotulo}-alt${alt}.png`));
  console.log(arquivo);
  if (ch.console.length) console.log('console:', ch.console.slice(0, 5));
  }
} finally {
  ch.fechar();
}
process.exit(0);
