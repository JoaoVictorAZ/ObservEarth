// tools/sonda-carga.mjs
// -----------------------------------------------------------------------------
// QUANTO CUSTA ABRIR O APLICATIVO. (14/10/2026)
// -----------------------------------------------------------------------------
// Nasceu de um relatorio de Lighthouse com desempenho 34 e "minifique o
// JavaScript, economia de 6.382 KiB". Esse numero nao existe no build de
// producao -- la o codigo JA esta minificado --, entao ou a medicao foi tirada
// do servidor de desenvolvimento, ou ha algo muito errado no `dist`. Decidir
// isso exige medir OS DOIS com o mesmo instrumento, e e o que esta aqui.
//
// O que mede, com cache FRIO (a primeira visita e a que importa):
//   FCP / LCP        -- quando aparece algo, e quando aparece a coisa grande
//   bloqueio         -- soma do que passa de 50 ms em tarefa longa (o TBT)
//   bytes por tipo   -- quem pesa, separando script de imagem e de dado
//
//   node tools/sonda-carga.mjs --url=http://127.0.0.1:5173/ --rotulo=dev
// -----------------------------------------------------------------------------

import { abrirChrome, esperar } from './cdp.mjs';

const arg = (k, d) => { const p = process.argv.find(a => a.startsWith(`--${k}=`)); return p ? p.slice(k.length + 3) : d; };
const url = arg('url', 'http://127.0.0.1:5173/');
const rotulo = arg('rotulo', 'carga');
const espera = Number(arg('espera', '25000'));

const ch = await abrirChrome({ perfil: 'obs-chrome-carga', largura: 1440, altura: 900, gpu: 'hardware' });
try {
  // CACHE FRIO E SEM EXTENSAO. O proprio relatorio avisava que extensoes
  // atrapalharam a medicao dele; o perfil daqui e limpo, e o cache e desligado
  // para medir a PRIMEIRA visita, que e a que decide a impressao.
  await ch.cdp('Network.enable');
  await ch.cdp('Network.clearBrowserCache');
  // CACHE VAZIO, MAS LIGADO -- e a diferenca nao e sutil. Com
  // `setCacheDisabled` o navegador deixa de DEDUPLICAR pedidos iguais
  // dentro da mesma carga, e a medicao contou a grade de vento duas vezes:
  // 18,2 MB onde a primeira visita real baixa 9,1 MB. O segundo pedido
  // existe (um efeito do React roda duas vezes), mas custa zero byte.
  // Cache vazio ja e o que define primeira visita; desligar o cache mede
  // um navegador que ninguem usa. (15/10/2026)

  // OS OBSERVADORES PRECISAM EXISTIR ANTES DA PAGINA. LCP e tarefa longa sao
  // eventos: quem chega depois deles so ve o que o buffer guardou, e o buffer
  // nao e garantido. Este script roda em todo documento novo, antes de
  // qualquer script da aplicacao.
  await ch.cdp('Page.addScriptToEvaluateOnNewDocument', { source: `
    window.__obsLcp = null; window.__obsBloqueio = 0; window.__obsLongas = 0;
    try {
      new PerformanceObserver((l) => { for (const e of l.getEntries()) window.__obsLcp = e.startTime; })
        .observe({ type: 'largest-contentful-paint', buffered: true });
      new PerformanceObserver((l) => { for (const e of l.getEntries()) {
        window.__obsLongas++; window.__obsBloqueio += Math.max(0, e.duration - 50);
      } }).observe({ type: 'longtask', buffered: true });
    } catch {}
  ` });

  await ch.ir(url);
  await esperar(espera);

  // SEM EXPRESSAO REGULAR AQUI, e nao e preciosismo: este trecho viaja como
  // TEXTO ate o navegador, e barra invertida dentro de texto dentro de heredoc
  // ja se perdeu uma vez -- /\\.(png|jpg)/ chegou do outro lado como
  // /.(png|jpg)/ e o navegador recusou. Teste de sufixo faz o mesmo e nao tem
  // o que escapar.
  const bruto = await ch.avaliar(`(() => {
    const sufixo = (n, lista) => {
      const sem = n.split('?')[0].toLowerCase();
      return lista.some((e) => sem.endsWith(e));
    };
    const paint = performance.getEntriesByType('paint');
    const fcp = paint.find((e) => e.name === 'first-contentful-paint');
    const porTipo = {};
    let total = 0, semTamanho = 0;
    for (const e of performance.getEntriesByType('resource')) {
      const n = e.transferSize || 0;
      total += n;
      if (!e.transferSize) semTamanho++;
      let t = 'outro';
      if (e.initiatorType === 'xmlhttprequest' || e.initiatorType === 'fetch' || e.name.includes('/api/')) t = 'dado';
      else if (sufixo(e.name, ['.png', '.jpg', '.jpeg', '.webp', '.svg', '.avif'])) t = 'imagem';
      else if (e.initiatorType === 'script' || sufixo(e.name, ['.js', '.mjs', '.ts', '.tsx'])) t = 'script';
      else if (e.initiatorType === 'css' || sufixo(e.name, ['.css'])) t = 'estilo';
      porTipo[t] = (porTipo[t] || 0) + n;
    }
    return JSON.stringify({
      fcp: fcp ? Math.round(fcp.startTime) : null,
      lcp: window.__obsLcp ? Math.round(window.__obsLcp) : null,
      bloqueio: window.__obsBloqueio === undefined ? null : Math.round(window.__obsBloqueio),
      longas: window.__obsLongas === undefined ? null : window.__obsLongas,
      pedidos: performance.getEntriesByType('resource').length,
      semTamanho, total, porTipo,
      // OS DEZ MAIORES, por rota. "18,9 MB de dado" nao diz o que cortar;
      // "um pedido de 11 MB" diz. As rotas com z/y/x sao somadas numa linha
      // so, senao a lista vira cem tiles de 30 kB e esconde o que pesa.
      maiores: (() => {
        const porRota = {};
        for (const e of performance.getEntriesByType('resource')) {
          const u = new URL(e.name, location.href);
          const rota = u.pathname.split('/').filter((p) => p && !/^[0-9.-]+$/.test(p)).join('/') || '(raiz)';
          const r = porRota[rota] || (porRota[rota] = { n: 0, bytes: 0 });
          r.n++; r.bytes += e.transferSize || 0;
        }
        return Object.entries(porRota).sort((a, b) => b[1].bytes - a[1].bytes).slice(0, 10)
          .map(([rota, r]) => rota + ' x' + r.n + ' = ' + Math.round(r.bytes / 1024) + ' kB');
      })(),
    });
  })()`);

  const m = JSON.parse(bruto);
  const kb = (n) => (n / 1024).toFixed(0).padStart(7) + ' kB';
  console.log(`\n== ${rotulo}  (${url})`);
  console.log(`FCP            ${m.fcp === null ? 'nao observado' : (m.fcp / 1000).toFixed(2) + ' s'}`);
  console.log(`LCP            ${m.lcp === null ? 'nao observado' : (m.lcp / 1000).toFixed(2) + ' s'}`);
  console.log(`bloqueio       ${m.bloqueio === null ? 'nao observado' : m.bloqueio + ' ms em ' + m.longas + ' tarefas longas'}`);
  console.log(`pedidos        ${m.pedidos}  (${m.semTamanho} sem tamanho informado)`);
  console.log(`total        ${kb(m.total)}`);
  for (const [t, n] of Object.entries(m.porTipo).sort((a, b) => b[1] - a[1])) {
    console.log(`  ${t.padEnd(10)} ${kb(n)}`);
  }
  console.log("");
  console.log("os maiores, por rota:");
  for (const l of m.maiores) console.log('  ' + l);
  if (ch.console.length) console.log('console:', ch.console.slice(0, 4));
} finally {
  ch.fechar();
}
process.exit(0);
