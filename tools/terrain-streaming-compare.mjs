// Comparação descritiva: os perfis têm geometrias e protocolos diferentes.
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
const [baselineFile, normalFile, lowFile] = process.argv.slice(2);
if (!lowFile) throw new Error('Uso: node tools/terrain-streaming-compare.mjs baseline.json default.json low.json');
const read = file => JSON.parse(fs.readFileSync(file, 'utf8'));
const baseline = read(baselineFile), normal = read(normalFile), low = read(lowFile);
const range = values => {
  const finite = values.filter(Number.isFinite);
  return finite.length ? {min: Math.min(...finite), max: Math.max(...finite)} : null;
};
const summaries = [normal, low].map((report, i) => {
  assert.equal(report.passed, true);
  assert.equal(report.monitorError, null);
  assert.equal(report.results.length, 9);
  assert.equal(report.build, normal.build, 'Perfis devem usar o mesmo build');
  assert.equal(report.build, report.hostBuild.id, 'Build servido diferente da página');
  const real = report.results.filter(r => r.initial);
  assert.equal(real.length, 6);
  const snapshots = real.flatMap(r => [r.initial, r.near, r.far, r.pan]);
  const {cpu, gpu, pipeline} = report.cleanup;
  assert.equal(cpu.bytes.used + gpu.bytes.used + pipeline.tiles.reservedBytes + pipeline.stages.reservedBytes, 0);
  assert.equal(report.culling.after.drawCalls, 0);
  const rows = real.map(result => {
    const runs = baseline.results.filter(r => r.scenario.id === result.scenario && r.status === 'measured' && r.validVisibility);
    const loads = runs.flatMap(r => r.measurements.loads).filter(l => l.coverage === 'complete');
    assert.equal(loads.length, 3, `Baseline sem três coberturas: ${result.scenario}`);
    assert.ok(Number.isFinite(result.initial.firstCoverageMs), `Sem cobertura E4: ${result.scenario}`);
    return {scenario: result.scenario, baselineCoverageMs: range(loads.map(l => l.firstCoverageMs)),
      tiledCoverageMs: result.initial.firstCoverageMs, tiledFirstDrawMs: result.initial.firstDrawMs,
      initialTriangles: result.initial.triangles,
      initialVertices: result.initial.draw.reduce((n, d) => n + d.vertices, 0),
      selectionP95Ms: result.pan.selectionMs.p95, frameCpuP95Ms: result.pan.frameCpuMs.p95};
  });
  return {source: path.basename(i ? lowFile : normalFile), profile: report.profile, build: report.build,
    rows, coverageMs: range(rows.map(r => r.tiledCoverageMs)), peakDraw: report.peakDraw,
    peakVisits: report.peakVisits, peakCpuBytes: cpu.bytes.peak, peakGpuBytes: gpu.bytes.peak,
    peakTrianglesAtCheckpoints: Math.max(...snapshots.map(s => s.triangles)),
    peakUploadBytes: gpu.peakFrameBytes, peakUploadUnits: gpu.peakFrameUnits,
    uploadOverTimeFrames: gpu.overTimeFrames, selectionP95Ms: range(rows.map(r => r.selectionP95Ms)),
    cleanupBytes: 0, cullingDrawCalls: 0};
});
const output = {schemaVersion: 1, baseline: path.basename(baselineFile),
  comparablePerformance: false,
  method: 'E0: 3 passagens de 60 s, grade média integral, exagero 14, viewport 960×600. E4: uma passagem funcional por perfil, tiles 33×33, exagero 8, viewport 960×520. Caches/rede não controlados; perfis E4 em abas concorrentes. Sem ganho percentual ou equivalência de qualidade.',
  profiles: summaries};
const destination = path.join(path.dirname(normalFile), 'comparison.json');
fs.writeFileSync(destination, JSON.stringify(output, null, 2) + '\n');
console.log(JSON.stringify(output, null, 2));
