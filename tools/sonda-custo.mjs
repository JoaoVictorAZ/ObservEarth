// tools/sonda-custo.mjs
// -----------------------------------------------------------------------------
// O QUE O QUADRO CUSTA, e se as camadas vetoriais ainda chegam. (14/10/2026)
// -----------------------------------------------------------------------------
// Duas perguntas numa sonda, porque as duas mudaram juntas:
//
//   RENDER  -- chamadas de desenho e triangulos por quadro. "Otimizei" sem
//              este numero e opiniao.
//   GZIP    -- os tiles de area e estrada passaram a sair comprimidos; se o
//              leitor binario do navegador tivesse quebrado, a camada
//              simplesmente nao apareceria. `obsAreas` conta o que chegou.
//
//   node tools/sonda-custo.mjs [--lat= --lng= --alts=] [--url=?orcamento=tile]
// -----------------------------------------------------------------------------

import { abrirChrome, esperar } from './cdp.mjs';

const arg = (k, d) => { const p = process.argv.find(a => a.startsWith(`--${k}=`)); return p ? p.slice(k.length + 3) : d; };
const lat = Number(arg('lat', '-23.55')), lng = Number(arg('lng', '-46.63'));
const alts = arg('alts', '0.05,0.012').split(',').map(Number);

const ch = await abrirChrome({ perfil: 'obs-chrome-custo', largura: 1440, altura: 900, gpu: 'hardware' });
try {
  await ch.ir('http://127.0.0.1:5173/' + arg('url', ''));
  await esperar(10000);
  await ch.avaliar(`import('/src/store/globeStore.ts').then(m => { const s = m.useGlobeStore.getState(); if (s.rotate) s.toggleRotate(); })`);
  await esperar(2000);

  console.log('alt\tnivel\tvivos\tpintados\tchamadas\ttriangulos\ttexturas\tareas(tiles/feicoes)');
  for (const a of alts) {
    await ch.avaliar(`import('/src/store/uiStore.ts').then(m => { m.useUIStore.getState().focar(${lat}, ${lng}, ${a}); return 1; })`);
    await esperar(12000);
    // O CONTADOR DE DESENHO E POR QUADRO, e o three.js o zera no inicio de
    // cada render. Ler de fora, a esmo, pega um quadro pela metade -- a
    // primeira versao disto devolvia "1 chamada, 0 triangulos", que e o
    // quadro em que nada foi desenhado. Desliga o zerar automatico, zera a
    // mao, espera tres quadros e divide.
    await ch.avaliar(`new Promise((pronto) => {
      const r = window.obsRenderer && window.obsRenderer();
      if (!r) return pronto(0);
      r.info.autoReset = false; r.info.reset();
      let n = 0;
      const passo = () => { n++; if (n < 4) requestAnimationFrame(passo); else pronto(n); };
      requestAnimationFrame(passo);
    })`);
    const linha = await ch.avaliar(`(() => {
      const b = window.obsMapaBase ? window.obsMapaBase() : null;
      const r = window.obsRender ? window.obsRender() : null;
      const ar = window.obsAreas ? window.obsAreas() : null;
      const q = (o, k) => (o && o[k] !== undefined ? o[k] : 'x');
      return [${a}, q(b,'nivel'), q(b,'vivos'), q(b,'pintados'),
        q(r,'chamadas'), q(r,'triangulos'), q(r,'texturas'),
        ar ? (ar.prontos + '/' + ar.poligonos) : 'x'].join('\t');
    })()`);
    console.log(linha);
  }
  if (ch.console.length) console.log('console:', ch.console.slice(0, 8));
} finally {
  ch.fechar();
}

// SAIDA EXPLICITA. O `fechar` mata o Chrome mas o soquete do CDP mantem o
// laco de eventos do node vivo: sem isto o processo fica pendurado depois de
// imprimir tudo, e duas sondas em sequencia na mesma linha de comando nunca
// chegam na segunda. Travou duas medicoes antes de ser notado (14/10/2026).
process.exit(0);
