// tools/terrain-comparacao.mjs
// -----------------------------------------------------------------------------
// E8.2 — os caminhos de terreno no MESMO protocolo, na MESMA sessão, na GPU real.
//
//   pré-requisitos: build de produção (npm run build) e backend em :3001
//   node tools/terrain-comparacao.mjs [--caminhos=legacy,worker,tiled] [--segundos=60]
//
// Por que não comparar só com os arquivos da E0: eles foram medidos dois dias
// antes, com outro build, numa aba visível do Chrome, com o modelo da GPU
// mascarado. Qualquer diferença misturaria o que mudou no código com o que
// mudou no ambiente. Aqui os três caminhos rodam em sequência, no mesmo build
// de produção, no mesmo Chrome, com a GPU física identificada -- e a E0 fica
// como referência de continuidade, não como o outro lado da balança.
//
// CACHE: cada caminho abre com um perfil de navegador NOVO, então a primeira
// passagem de cada cenário tem cache do navegador frio de verdade (a E0 não
// controlava isso). O cache em disco do backend (sete dias) continua quente, e
// isso vai declarado no relatório.
//
// Nada roda em paralelo com a medição: desempenho medido com outra carga na
// máquina não mede o terreno.
// -----------------------------------------------------------------------------

import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { abrirChrome, esperar } from './cdp.mjs';

const arg = (k, d) => process.argv.find(a => a.startsWith(`--${k}=`))?.split('=')[1] ?? d;
const caminhos = arg('caminhos', 'legacy,worker,tiled').split(',');
const segundos = arg('segundos', '60');
// 5175, e não 5174: um laboratório de outra sessão pode estar vivo ali com
// um build antigo, e a página recusa medir contra build diferente do servido.
const PORTA_LAB = Number(arg('porta-lab', '5175'));
const LAB = `http://127.0.0.1:${PORTA_LAB}`;

async function ok(url) { try { return (await fetch(url, { signal: AbortSignal.timeout(2000) })).ok; } catch { return false; } }

// O servidor do laboratório serve o build de produção e grava os relatórios.
if (!await ok(`${LAB}/__terrain-baseline/build`)) {
  const log = fs.openSync(path.resolve('node_modules/.cache/terrain-comparacao-lab.log'), 'a');
  const lab = spawn(process.execPath, ['--no-warnings', 'tools/terrain-baseline-server.mjs'],
    { detached: true, stdio: ['ignore', log, log], windowsHide: true, env: { ...process.env, LAB_PORT: String(PORTA_LAB) } });
  lab.unref();
  for (let i = 0; i < 40 && !await ok(`${LAB}/__terrain-baseline/build`); i++) await esperar(250);
  if (!await ok(`${LAB}/__terrain-baseline/build`)) throw new Error(`Laboratório não subiu na ${PORTA_LAB}.`);
  console.log(`laboratório iniciado (PID ${lab.pid}); encerrar depois`);
}

const resumo = { iniciadoEm: new Date().toISOString(), segundos: +segundos, caminhos: {} };
for (const caminho of caminhos) {
  const ch = await abrirChrome({ porta: 9345, perfil: `obs-chrome-e82-${caminho}`, gpu: 'hardware', largura: 1280, altura: 1000 });
  try {
    await ch.ir(`${LAB}/terrain-baseline.html?terrainDiagnostics=1&terrainPath=${caminho}&evidencia=etapa8`);
    await esperar(3000);
    resumo.gpu ??= await ch.avaliar(`(() => { const gl = document.createElement('canvas').getContext('webgl2');
      const d = gl.getExtension('WEBGL_debug_renderer_info'); return gl.getParameter(d ? d.UNMASKED_RENDERER_WEBGL : gl.RENDERER); })()`);
    await ch.avaliar(`(() => { document.getElementById('scenario').value = ${JSON.stringify(arg('cenario', 'all'))};
      document.getElementById('repetitions').value = ${JSON.stringify(arg('repeticoes', '3'))};
      document.getElementById('duration').value = ${JSON.stringify(segundos)};
      document.getElementById('start').click(); return true; })()`);
    const inicio = Date.now();
    let status = '';
    while (Date.now() - inicio < 60 * 60e3) {
      status = await ch.avaliar('document.getElementById("status").textContent');
      if (/^(Concluído|Interrompido|Medição não iniciada)/.test(status)) break;
      await esperar(5000);
    }
    const arquivo = /Relatório: (\S+)/.exec(status)?.[1] ?? null;
    resumo.caminhos[caminho] = { status, arquivo, minutos: +((Date.now() - inicio) / 60e3).toFixed(1), console: ch.console.slice(0, 20) };
    console.log(`${caminho}: ${status}`);
  } finally { ch.fechar(); }
}
const arq = path.resolve('docs/evidencias/etapa8', `comparacao-${resumo.iniciadoEm.replace(/[^0-9]/g, '').slice(0, 14)}.json`);
fs.writeFileSync(arq, JSON.stringify(resumo, null, 1) + '\n');
console.log('resumo:', path.relative(process.cwd(), arq));
