import { abrirChrome, esperar } from './cdp.mjs';
const ch = await abrirChrome({ perfil: 'obs-chrome-vento', largura: 1440, altura: 900, gpu: 'hardware' });
try {
  await ch.ir('http://127.0.0.1:4173/');
  await esperar(25000);
  const r = await ch.avaliar(`JSON.stringify(performance.getEntriesByType('resource')
    .filter(e => e.name.includes('/api/wind'))
    .map(e => ({ u: e.name.split('/api/')[1], kb: Math.round((e.transferSize||0)/1024), ini: Math.round(e.startTime) })))`);
  console.log(JSON.parse(r).map(e => `${e.ini} ms  ${e.kb} kB  ${e.u}`).join('\n'));
} finally { ch.fechar(); }
process.exit(0);
