// Laboratório local: serve o build de produção e salva relatórios E0/E2 separados.
// Não faz parte do servidor público da aplicação.
import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
const app = express();
// Porta configurável: um laboratório de outra sessão pode estar vivo na 5174
// servindo um build antigo, e derrubar um processo alheio não é opção.
const port = Number(process.env.LAB_PORT ?? 5174);
const dir = path.resolve('docs/evidencias/etapa0');
fs.mkdirSync(dir, { recursive: true });
if (!fs.existsSync('dist/terrain-baseline.html')) throw new Error('Execute o build antes de iniciar o laboratório.');
const assets = fs.readdirSync('dist/assets').map(name => ({ name, sha256: crypto.createHash('sha256').update(fs.readFileSync(path.join('dist/assets', name))).digest('hex') }));
const build = { ...JSON.parse(fs.readFileSync('dist/terrain-build.json', 'utf8')), servedAt: new Date().toISOString(), kind: 'vite-production',
  commit: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(),
  workingTree: 'Instrumentação E0 ainda não commitada; hashes identificam o build executado.',
  node: process.version, os: `${os.platform()} ${os.release()} ${os.arch()}`, cpu: os.cpus()[0]?.model,
  logicalCpus: os.cpus().length, ramBytes: os.totalmem(),
  three: JSON.parse(fs.readFileSync('node_modules/three/package.json', 'utf8')).version, assets };
app.get('/__terrain-baseline/build', (_req, res) => res.json(build));
app.get('/__terrain-baseline/health', async (_req, res) => {
  try {
    const response = await fetch('http://127.0.0.1:3001/api/health', { signal: AbortSignal.timeout(3000) });
    res.json(response.ok ? { ok: true } : { ok: false, error: `Backend respondeu HTTP ${response.status}.` });
  } catch {
    res.status(503).json({ ok: false, error: 'Backend de terreno indisponível na porta 3001. Inicie-o com PRECOMPUTE=off antes da coleta.' });
  }
});
app.post('/__terrain-baseline/report', express.json({ limit: '2mb' }), (req, res) => {
  if (![ `http://127.0.0.1:${port}`, `http://localhost:${port}` ].includes(req.get('origin'))) return res.sendStatus(403);
  const report = req.body;
  if (report?.schemaVersion !== 1 || typeof report.startedAt !== 'string' || !/^\d{4}-\d{2}-\d{2}T[\d:.]+Z$/.test(report.startedAt)
    || !Array.isArray(report.results) || report.results.length > 18) return res.sendStatus(400);
  const name = `browser-${report.startedAt.replace(/[^0-9]/g, '')}.json`;
  // A E0 é histórica; a comparação da E8.2 grava na pasta da própria etapa.
  const destino = report.destino === 'etapa8' ? 'etapa8' : 'etapa0';
  const pasta = path.resolve('docs/evidencias', destino);
  fs.mkdirSync(pasta, { recursive: true });
  fs.writeFileSync(path.join(pasta, name), `${JSON.stringify(report, null, 2)}\n`);
  res.json({ file: `docs/evidencias/${destino}/${name}` });
});
app.post('/__terrain-pipeline/report', express.json({ limit: '2mb' }), (req, res) => {
  if (![`http://127.0.0.1:${port}`, `http://localhost:${port}`].includes(req.get('origin'))) return res.sendStatus(403);
  const report = req.body;
  if (typeof report?.startedAt !== 'string' || !/^\d{4}-\d{2}-\d{2}T[\d:.]+Z$/.test(report.startedAt)
    || !['worker', 'legacy'].includes(report.path) || !Array.isArray(report.results) || report.results.length > 6) return res.sendStatus(400);
  if (report.build !== build.id) return res.status(409).json({ error: 'Build da página difere do servidor; recarregue.' });
  const destination = path.resolve('docs/evidencias/etapa2'); fs.mkdirSync(destination, { recursive: true });
  const name = `browser-${report.path}-${report.startedAt.replace(/[^0-9]/g, '')}.json`;
  fs.writeFileSync(path.join(destination, name), `${JSON.stringify({ ...report, hostBuild: build }, null, 2)}\n`);
  res.json({ file: `docs/evidencias/etapa2/${name}` });
});
app.post('/__terrain-resources/report', express.json({ limit: '2mb' }), (req, res) => {
  if (![`http://127.0.0.1:${port}`, `http://localhost:${port}`].includes(req.get('origin'))) return res.sendStatus(403);
  const report=req.body;
  if(typeof report?.startedAt!=='string'||!/^\d{4}-\d{2}-\d{2}T[\d:.]+Z$/.test(report.startedAt)||!['default','low'].includes(report.profile)||!Array.isArray(report.results)||report.results.length>30)return res.sendStatus(400);
  if(report.build!==build.id)return res.status(409).json({error:'Build divergente; recarregue a página.'});
  const destination=path.resolve('docs/evidencias/etapa3');fs.mkdirSync(destination,{recursive:true});
  const name=`browser-${report.profile}-${report.startedAt.replace(/[^0-9]/g,'')}.json`;
  fs.writeFileSync(path.join(destination,name),JSON.stringify({...report,hostBuild:build},null,2)+'\n');res.json({file:`docs/evidencias/etapa3/${name}`});
});
app.post('/__terrain-streaming/report', express.json({limit:'4mb'}), (req,res)=>{
  if(![`http://127.0.0.1:${port}`,`http://localhost:${port}`].includes(req.get('origin')))return res.sendStatus(403);
  const report=req.body;
  if(typeof report?.startedAt!=='string'||!/^\d{4}-\d{2}-\d{2}T[\d:.]+Z$/.test(report.startedAt)||!['default','low'].includes(report.profile)||!Array.isArray(report.results)||report.results.length>12)return res.sendStatus(400);
  if(report.build!==build.id)return res.status(409).json({error:'Build divergente; recarregue a página.'});
  const destination=path.resolve('docs/evidencias/etapa4');fs.mkdirSync(destination,{recursive:true});
  const name=`browser-${report.profile}-${report.startedAt.replace(/[^0-9]/g,'')}.json`;
  fs.writeFileSync(path.join(destination,name),JSON.stringify({...report,hostBuild:build},null,2)+'\n');res.json({file:`docs/evidencias/etapa4/${name}`});
});
app.get('/api/terrain/:z/:y/:x', async (req, res) => {
  if (!Object.values(req.params).every(v => /^\d{1,6}$/.test(v))) return res.sendStatus(400);
  try {
    const response = await fetch(`http://127.0.0.1:3001${req.path}`, { signal: AbortSignal.timeout(45_000) });
    res.status(response.status);
    for (const header of ['content-type', 'cache-control', 'etag', 'last-modified']) {
      const value = response.headers.get(header); if (value) res.set(header, value);
    }
    res.send(Buffer.from(await response.arrayBuffer()));
  } catch (error) { res.status(502).json({ error: error.message }); }
});
// A prévia da aplicação usa as mesmas rotas GET do backend que o proxy de desenvolvimento.
app.use('/api', async (req,res)=>{
  if(req.method!=='GET')return res.sendStatus(405);
  try{
    const response=await fetch(`http://127.0.0.1:3001${req.originalUrl}`,{signal:AbortSignal.timeout(60000)});
    res.status(response.status);
    for(const header of ['content-type','cache-control','etag','last-modified']){const value=response.headers.get(header);if(value)res.set(header,value);}
    res.send(Buffer.from(await response.arrayBuffer()));
  }catch(error){res.status(502).json({error:error.message});}
});
app.use(express.static('dist'));
const server = app.listen(port, '127.0.0.1', () => console.log(`Baseline: http://127.0.0.1:${port}/terrain-baseline.html?terrainDiagnostics=1&terrainPath=legacy`));
process.on('SIGINT', () => server.close(() => process.exit(0)));
