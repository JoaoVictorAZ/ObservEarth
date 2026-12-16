// tools/sonda-perfil.mjs
// -----------------------------------------------------------------------------
// ONDE O TEMPO DA LINHA PRINCIPAL VAI, NA ABERTURA. (15/10/2026)
// -----------------------------------------------------------------------------
// `tools/sonda-carga.mjs` mede QUANTO bloqueia -- 1.109 ms em 6 tarefas longas
// no build de producao. Nao diz ONDE, e "otimizei o travamento" sem saber onde
// e chute. Este arquivo tira um perfil de CPU da abertura e soma o tempo
// PROPRIO de cada funcao.
//
// POR PADRAO MEDE O SERVIDOR DE DESENVOLVIMENTO, e isso e deliberado: no build
// os nomes estao minificados e o perfil vira uma lista de `a`, `Kt`, `vn`. O
// dev faz trabalho a mais (transformar modulo), e esse trabalho aparece com o
// nome do Vite -- da para separar do trabalho da aplicacao, que e o mesmo nos
// dois lados.
//
//   node tools/sonda-perfil.mjs [--url=] [--espera=20000] [--linhas=25]
// -----------------------------------------------------------------------------

import { abrirChrome, esperar } from './cdp.mjs';

const arg = (k, d) => { const p = process.argv.find(a => a.startsWith(`--${k}=`)); return p ? p.slice(k.length + 3) : d; };
const url = arg('url', 'http://127.0.0.1:5173/');
const espera = Number(arg('espera', '20000'));
const linhas = Number(arg('linhas', '25'));

/** O arquivo, sem o caminho e sem o cache-busting do Vite. */
function curto(u) {
  if (!u) return '(nativo)';
  try {
    const p = new URL(u).pathname;
    return p.split('/').slice(-2).join('/').split('?')[0];
  } catch { return u.slice(0, 60); }
}

const ch = await abrirChrome({ perfil: 'obs-chrome-perfil', largura: 1440, altura: 900, gpu: 'hardware' });
try {
  await ch.cdp('Network.enable');
  await ch.cdp('Network.clearBrowserCache');
  await ch.cdp('Profiler.enable');
  // 200 us: fino o bastante para separar funcoes de poucos milissegundos sem
  // o proprio amostrador virar o custo dominante.
  await ch.cdp('Profiler.setSamplingInterval', { interval: 200 });

  // A NAVEGACAO VEM PRIMEIRO, E O PERFIL LOGO ATRAS. O amostrador vive no
  // contexto de execucao, e o contexto so nasce com a pagina -- comecar antes
  // de navegar perde o perfil na troca. O custo e perder os primeiros
  // milissegundos, que sao do navegador e nao da aplicacao.
  await ch.ir(url);
  await ch.cdp('Profiler.start');
  await esperar(espera);
  const { profile } = await ch.cdp('Profiler.stop');

  const { nodes, samples, timeDeltas } = profile;
  const porId = new Map(nodes.map((n) => [n.id, n]));
  const proprio = new Map();          // id -> microssegundos
  for (let i = 0; i < samples.length; i++) {
    const id = samples[i];
    proprio.set(id, (proprio.get(id) || 0) + (timeDeltas[i] || 0));
  }

  const porFuncao = new Map();
  const porArquivo = new Map();
  let total = 0;
  for (const [id, us] of proprio) {
    const n = porId.get(id);
    if (!n) continue;
    const f = n.callFrame || {};
    // (program), (idle) e (garbage collector) sao do motor, nao da aplicacao:
    // somar ocioso com trabalho inverteria a lista inteira.
    const nome = f.functionName || '(anonima)';
    if (nome === '(idle)' || nome === '(program)' || nome === '(root)') continue;
    total += us;
    const arq = curto(f.url);
    const chave = `${nome}  ${arq}:${(f.lineNumber ?? 0) + 1}`;
    porFuncao.set(chave, (porFuncao.get(chave) || 0) + us);
    porArquivo.set(arq, (porArquivo.get(arq) || 0) + us);
  }

  const ms = (us) => (us / 1000).toFixed(0).padStart(6) + ' ms';
  console.log(`\n== perfil da abertura  (${url}, ${(espera / 1000).toFixed(0)} s)`);
  console.log(`tempo proprio somado: ${(total / 1000).toFixed(0)} ms\n`);

  console.log('por ARQUIVO:');
  for (const [a, us] of [...porArquivo].sort((x, y) => y[1] - x[1]).slice(0, linhas)) {
    console.log(`  ${ms(us)}  ${a}`);
  }
  console.log('\npor FUNCAO:');
  for (const [f, us] of [...porFuncao].sort((x, y) => y[1] - x[1]).slice(0, linhas)) {
    console.log(`  ${ms(us)}  ${f}`);
  }
  if (ch.console.length) console.log('\nconsole:', ch.console.slice(0, 4));
} finally {
  ch.fechar();
}
process.exit(0);
