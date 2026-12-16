import { abrirChrome, esperar } from './cdp.mjs';
const ch = await abrirChrome({ perfil: 'obs-chrome-flag', largura: 1440, altura: 900, gpu: 'hardware' });
try {
  for (const u of ['', '?orcamento=tile']) {
    await ch.ir('http://127.0.0.1:5173/' + u);
    await esperar(9000);
    const r = await ch.avaliar(`import('/src/mapaBase.ts').then(m => JSON.stringify({ busca: location.search, fonte: m.BASE_FONTE }))`);
    console.log(JSON.stringify(u) + ' -> ' + r);
  }
} finally { ch.fechar(); }
process.exit(0);
