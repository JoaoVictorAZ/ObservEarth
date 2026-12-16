import assert from 'node:assert/strict';
import * as THREE from 'three';
import { Samples, TerrainMetrics, terrainConfig, terrainMetrics } from '../src/diagnostics/terrainMetrics.ts';
import { geometryBytes, observeUploads } from '../src/diagnostics/terrainResources.ts';
import { TERRAIN_PROTOCOL, TERRAIN_SCENARIOS } from '../src/diagnostics/terrainScenarios.ts';

let tests = 0;
const test = (name, run) => { run(); tests++; console.log(`PASS ${name}`); };
test('percentis vazios são indisponíveis, não zero', () => {
  assert.equal(new Samples().summary().p95, null);
});
test('nearest rank conserva picos e limita amostras sem perder totais', () => {
  const samples = new Samples(3);
  [1, 2, 100, 4, 5, NaN, Infinity, -1].forEach(n => samples.add(n));
  assert.deepEqual(samples.summary(), { count: 5, retained: 3, mean: 22.4, min: 1, max: 100, p50: 5, p95: 100, p99: 100 });
});
test('capacidade inválida não cria coleta sem limite', () => {
  for (const n of [0, -1, Infinity, 1.5]) assert.throws(() => new Samples(n));
});
test('sem opt-in, instrumentação não coleta nem lê relógio', () => {
  const m = new TerrainMetrics(() => { throw new Error('relógio indevido'); });
  assert.equal(m.start(), null); assert.equal(m.beginLoad({}), undefined);
  m.sample('x', 2); m.count('x'); m.gauge('x', 2); m.end('x', null);
});
test('gerações concorrentes atribuem primeiro desenho ao recorte correto', () => {
  let now = 0;
  const m = new TerrainMetrics(() => now); m.enabled = true; m.reset();
  const a = m.beginLoad({ name: 'A' }); now = 10;
  const b = m.beginLoad({ name: 'B' });
  assert.throws(() => m.reset(), /carregamentos/);
  now = 20; m.finishLoad(b); b.coverage = 'complete';
  now = 30; m.firstDraw(b.id);
  now = 40; m.finishLoad(a); a.coverage = 'partial'; m.firstDraw(a.id);
  now = 50; m.firstDraw(b.id); // não sobrescreve a primeira apresentação
  const report = m.snapshot();
  assert.equal(report.loads[0].firstDrawMs, 40);
  assert.equal(report.loads[0].firstCoverageMs, null);
  assert.equal(report.loads[1].firstCoverageMs, 20);
  assert.equal(report.gauges.loadsActive.current, 0);
  assert.equal(report.gauges.loadsActive.peak, 2);
  report.loads[0].gridBytes = 99;
  assert.equal(m.snapshot().loads[0].gridBytes, 0);
});
test('erro encerra contagem uma única vez e libera reset', () => {
  let now = 1; const m = new TerrainMetrics(() => now); m.enabled = true;
  const trace = m.beginLoad({}); now = 9;
  m.finishLoad(trace, new Error('rede')); m.finishLoad(trace);
  assert.equal(m.snapshot().loads[0].status, 'error');
  assert.equal(m.snapshot().gauges.loadsActive.current, 0);
  m.reset(); assert.equal(m.snapshot().loads.length, 0);
});

test('cobertura com qualidade reduzida não aprova qualidade solicitada', () => {
  let now = 0; const m = new TerrainMetrics(() => now); m.enabled = true;
  const trace = m.beginLoad({ qualidade: 'detalhe' });
  trace.coverage = 'complete'; trace.targetQualityReached = false;
  now = 10; m.finishLoad(trace); now = 20; m.firstDraw(trace.id);
  assert.equal(m.snapshot().loads[0].firstCoverageMs, 20);
  assert.equal(m.snapshot().loads[0].targetQualityMs, null);
});
test('histórico de traces é limitado até com carregamentos concorrentes', () => {
  const m = new TerrainMetrics(() => 0); m.enabled = true;
  const traces = Array.from({ length: 100 }, () => m.beginLoad({}));
  assert.equal(m.snapshot().loads.length, 64);
  assert.equal(m.snapshot().counters.loadTracesOmitted, 36);
  traces.forEach(trace => m.finishLoad(trace)); m.reset();
});
test('chave legado/novo é explícita e não finge implementação disponível', () => {
  // Padrão por tiles desde a E8.3; as duas rotas de volta continuam explícitas.
  assert.deepEqual(terrainConfig(''), { enabled: false, requested: 'tiled', available: true, active: 'tiled' });
  assert.equal(terrainConfig('?terrainPath=worker').active, 'worker');
  assert.equal(terrainConfig('?terrainPath=legacy').active, 'legacy');
  assert.equal(terrainConfig('?terrainPath=tiled&terrainDiagnostics=1').active, 'tiled');
  assert.equal(terrainConfig('?terrainPath=unknown').available, false);
  assert.equal(terrainConfig('?terrainPath=legacy&terrainDiagnostics=1').enabled, true);
});
test('estimativa não duplica geometrias/atributos compartilhados', () => {
  const root = new THREE.Group(); const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(9), 3));
  geometry.setIndex(new THREE.BufferAttribute(new Uint16Array([0, 1, 2]), 1));
  root.add(new THREE.Mesh(geometry), new THREE.Mesh(geometry));
  assert.deepEqual(geometryBytes(root), { cpuGeometryBytes: 42, gpuGeometryBytesEstimate: 42, vertices: 3, geometries: 1 });
  geometry.dispose();
});
test('observação de upload mantém callback anterior e não se instala duas vezes', () => {
  terrainMetrics.enabled = true; terrainMetrics.reset();
  const geo = new THREE.BufferGeometry(); const attr = new THREE.BufferAttribute(new Float32Array(9), 3);
  let calls = 0; attr.onUpload(() => calls++); geo.setAttribute('position', attr);
  const mesh = new THREE.Mesh(geo); observeUploads(mesh); observeUploads(mesh); attr.onUploadCallback();
  assert.equal(calls, 1); assert.equal(terrainMetrics.snapshot().counters.attributeUploadBytes, 36);
  assert.equal(terrainMetrics.snapshot().counters.attributeUploads, 1);
  terrainMetrics.enabled = false; geo.dispose();
});
test('protocolo fixa seis cenários e 3 x 60 segundos', () => {
  assert.equal(TERRAIN_SCENARIOS.length, 6);
  assert.equal(new Set(TERRAIN_SCENARIOS.map(s => s.id)).size, 6);
  assert.equal(TERRAIN_PROTOCOL.seconds * TERRAIN_PROTOCOL.repetitions, 180);
  assert.equal(TERRAIN_PROTOCOL.dpr, 1);
});
console.log(`${tests} testes de instrumentação passaram.`);
