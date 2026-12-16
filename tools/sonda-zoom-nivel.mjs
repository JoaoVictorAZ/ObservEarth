// tools/sonda-zoom-nivel.mjs
// -----------------------------------------------------------------------------
// "A QUALIDADE DO MAPA NAO MELHORA QUANDO EU APROXIMO" -- a sonda que mede.
// -----------------------------------------------------------------------------
// Para cada altitude, voa ate o ponto e le o nivel que a piramide da BASE
// escolheu, com a janela e a densidade REAIS do canvas (que nao sao as da
// janela do navegador: o painel lateral tira largura). Se o nivel repete entre
// duas altitudes, aproximar nao trouxe detalhe nenhum.
//
//   node tools/sonda-zoom-nivel.mjs [--lat= --lng= --alts=0.2,0.1,...]
// -----------------------------------------------------------------------------

import { abrirChrome, esperar } from './cdp.mjs';

const arg = (k, d) => { const p = process.argv.find(a => a.startsWith(`--${k}=`)); return p ? p.slice(k.length + 3) : d; };
const lat = Number(arg('lat', '-23.55')), lng = Number(arg('lng', '-46.63'));
const alts = arg('alts', '0.2,0.1,0.07,0.05,0.035,0.025,0.012,0.006,0.003').split(',').map(Number);

// --densidade=2 simula uma tela de retina: o orcamento de texeis cresce com o
// quadrado dela, e e onde a contagem fixa de tiles perdia DOIS niveis.
const densidade = Number(arg('densidade', '1'));
const ch = await abrirChrome({
  perfil: 'obs-chrome-zoom' + (densidade === 1 ? '' : densidade),
  largura: Number(arg('largura', '1440')), altura: Number(arg('altura', '900')), gpu: 'hardware',
  extras: densidade === 1 ? [] : [`--force-device-scale-factor=${densidade}`],
});
try {
  await ch.ir('http://127.0.0.1:5173/' + arg('url', ''));
  await esperar(9000);
  await ch.avaliar(`import('/src/store/globeStore.ts').then(m => { const s = m.useGlobeStore.getState(); if (s.rotate) s.toggleRotate(); })`);
  await esperar(2000);

  console.log('alt\tgraus\tlarguraPx\tdpr\taspecto\tnivel\tvivos\tpintados\tcomRelevo');
  for (const a of alts) {
    await ch.avaliar(`import('/src/store/uiStore.ts').then(m => { m.useUIStore.getState().focar(${lat}, ${lng}, ${a}); return 1; })`);
    await esperar(10000);
    const linha = await ch.avaliar(`(() => {
      const d = window.obsMapaBase ? window.obsMapaBase() : null;
      const g = window.obsVista ? window.obsVista() : null;
      return [${a}, g ? g.larguraGraus.toFixed(2) : 'x', g ? g.larguraPx : 'x', g ? g.dpr : 'x',
        g ? g.aspecto.toFixed(3) : 'x', d ? d.nivel : 'x', d ? d.vivos : 'x', d ? d.pintados : 'x',
        d ? d.comRelevo : 'x'].join('\t');
    })()`);
    console.log(linha);
  }
  if (ch.console.length) console.log('console:', ch.console.slice(0, 6));
} finally {
  ch.fechar();
}

// SAIDA EXPLICITA. O `fechar` mata o Chrome mas o soquete do CDP mantem o
// laco de eventos do node vivo: sem isto o processo fica pendurado depois de
// imprimir tudo, e duas sondas em sequencia na mesma linha de comando nunca
// chegam na segunda. Travou duas medicoes antes de ser notado (14/10/2026).
process.exit(0);
