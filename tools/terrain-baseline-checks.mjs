// Captura todos os testes, inclusive os que ficariam após a primeira falha de &&.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
const label = process.argv[2];
if (!['before', 'after'].includes(label)) throw new Error('Use before ou after');
const stage = process.argv[3] ?? 'etapa0';
if (!/^etapa[0-9]+$/.test(stage)) throw new Error('Etapa inválida');
const dir = path.resolve('docs/evidencias', stage);
fs.mkdirSync(dir, { recursive: true });
const pkg = JSON.parse(fs.readFileSync('package.json', 'utf8'));
const commands = pkg.scripts.test.split(' && ').map(command => {
  const args = command.split(' ');
  if (args.shift() !== 'node' || args.some(a => !/^[\w./-]+$/.test(a))) {
    throw new Error(`Comando não suportado: ${command}`);
  }
  return args;
});
commands.push(['node_modules/typescript/bin/tsc', '-b']);
commands.push(['node_modules/vite/bin/vite.js', 'build']);
const results = [];
const startedAt = new Date().toISOString();
for (const args of commands) {
  const start = performance.now();
  const result = spawnSync(process.execPath, args, { encoding: 'utf8', timeout: 120_000, maxBuffer: 16 * 1024 * 1024 });
  const name = args.join(' ');
  const log = `${label}-${results.length.toString().padStart(3, '0')}.log`;
  fs.writeFileSync(path.join(dir, log), `${result.stdout ?? ''}\n${result.stderr ?? ''}\n${result.error?.message ?? ''}`);
  results.push({ command: `node ${name}`, exitCode: result.status, signal: result.signal, error: result.error?.message ?? null, durationMs: Math.round(performance.now() - start), log });
  console.log(`${result.status === 0 ? 'PASS' : 'FAIL'} ${name}`);
}
const git = spawnSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' });
const report = { schemaVersion: 1, label, startedAt, finishedAt: new Date().toISOString(), commit: git.stdout.trim(), node: process.version, platform: `${os.platform()} ${os.release()} ${os.arch()}`, cpu: os.cpus()[0]?.model, logicalCpus: os.cpus().length, ramBytes: os.totalmem(), total: results.length, passed: results.filter(r => r.exitCode === 0).length, results };
fs.writeFileSync(path.join(dir, `${label}-checks.json`), `${JSON.stringify(report, null, 2)}\n`);
console.log(JSON.stringify({ label, passed: report.passed, total: report.total }));
process.exitCode = report.passed === report.total ? 0 : 1;
