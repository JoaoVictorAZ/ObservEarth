// Inicia processos locais persistentes; não abre janelas nem altera certificados.
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
const root = process.cwd();
const dir = path.resolve('node_modules/.cache/terrain-baseline');
fs.mkdirSync(dir, { recursive: true });
async function healthy(url) {
  try { const response = await fetch(url, { signal: AbortSignal.timeout(1000) }); return response.ok; }
  catch { return false; }
}
if (await healthy('http://127.0.0.1:5174/__terrain-baseline/build')) {
  console.log('Laboratório existente reutilizado; não recompilado durante uma possível medição.');
  console.log('http://127.0.0.1:5174/terrain-baseline.html?terrainDiagnostics=1&terrainPath=legacy');
  process.exit(0);
}
for (const args of [['node_modules/typescript/bin/tsc', '-b'], ['node_modules/vite/bin/vite.js', 'build']]) {
  const result = spawnSync(process.execPath, args, { stdio: 'inherit', windowsHide: true });
  if (result.status !== 0) process.exit(result.status ?? 1);
}
const processes = [];
async function start(name, script, url, env = {}) {
  if (await healthy(url)) { console.log(`${name}: serviço existente reutilizado`); return; }
  const stdout = fs.openSync(path.join(dir, `${name}.log`), 'a');
  const stderr = fs.openSync(path.join(dir, `${name}-error.log`), 'a');
  const child = spawn(process.execPath, ['--use-system-ca', '--no-warnings=ExperimentalWarning', script], {
    cwd: root, env: { ...process.env, ...env }, detached: true, windowsHide: true, stdio: ['ignore', stdout, stderr],
  });
  child.on('error', error => console.error(`${name}: ${error.message}`));
  child.unref(); fs.closeSync(stdout); fs.closeSync(stderr);
  processes.push({ name, pid: child.pid, script });
  fs.writeFileSync(path.join(dir, 'session.json'), JSON.stringify({ root, startedAt: new Date().toISOString(), processes }, null, 2));
  for (let attempt = 0; attempt < 40; attempt++) {
    if (await healthy(url)) { console.log(`${name}: pronto, PID ${child.pid}`); return; }
    await delay(250);
  }
  throw new Error(`${name} não respondeu. Consulte ${dir}.`);
}
await start('backend', 'server/index.js', 'http://127.0.0.1:3001/api/health', { PRECOMPUTE: 'off' });
await start('laboratorio', 'tools/terrain-baseline-server.mjs', 'http://127.0.0.1:5174/__terrain-baseline/build');
console.log('http://127.0.0.1:5174/terrain-baseline.html?terrainDiagnostics=1&terrainPath=legacy');
