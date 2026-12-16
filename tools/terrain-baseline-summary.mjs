import fs from 'node:fs';
import path from 'node:path';
const file = process.argv[2];
if (!file) throw new Error('Informe o JSON exportado pelo laboratório.');
const report = JSON.parse(fs.readFileSync(file, 'utf8'));
const range = values => {
  const numbers = values.filter(v => typeof v === 'number' && Number.isFinite(v));
  return numbers.length ? { min: Math.min(...numbers), max: Math.max(...numbers) } : null;
};
const ids = ['planicie', 'montanha', 'costa', 'oceano', 'antimeridiano', 'mercator'];
const rows = ids.map(id => {
  const runs = report.results.filter(r => r.scenario.id === id);
  const measured = runs.filter(r => r.status === 'measured');
  const series = (name, stat = 'p95') => range(measured.map(r => r.measurements.metrics[name]?.[stat]));
  return { scenario: id, runs: runs.length, measured: measured.length,
    visibleRuns: measured.filter(r => r.validVisibility).length,
    drawRuns: measured.filter(r => r.measurements.loads.some(l => l.firstDrawMs != null)).length,
    fullCoverageRuns: measured.filter(r => r.measurements.loads.some(l => l.firstCoverageMs != null)).length,
    loadMs: range(measured.flatMap(r => r.measurements.loads.map(l => l.readyMs))),
    firstDrawMs: range(measured.flatMap(r => r.measurements.loads.map(l => l.firstDrawMs))),
    stationaryFrameP95Ms: series('stationaryFrameIntervalMs'), interactionFrameP95Ms: series('interactionFrameIntervalMs'),
    frameP99Ms: series('frameIntervalMs', 'p99'), maxFrameMs: series('frameIntervalMs', 'max'),
    gpuP95Ms: series('gpuBlockMs'), renderSubmitP95Ms: series('renderSubmitMs'),
    longTaskMaxMs: series('pageLongTaskMs', 'max'), resampleMs: series('resampleMs', 'mean'),
    meshMs: series('terrainMeshMs', 'mean'), rebuildMs: series('sceneRebuildMs', 'mean'),
    geometryBytes: range(measured.map(r => r.finalView.geometry.gpuGeometryBytesEstimate)),
    peakRequests: range(measured.map(r => r.measurements.gauges.requestsActive?.peak)),
    errors: runs.filter(r => r.status !== 'measured').map(r => r.error),
  };
});
const buildMatches = typeof report.build?.id === 'string' && report.build.id === report.environment?.buildId;
const complete = report.run.seconds === 60 && report.run.repetitions === 3 && buildMatches
  && rows.every(row => row.runs === 3 && row.measured === 3 && row.visibleRuns === 3 && row.drawRuns === 3);
const summary = { source: path.basename(file), buildMatches, complete,
  method: 'Faixa min–max entre estatísticas de cada passagem; não é percentil agregado.',
  missingFullCoverage: rows.filter(r => r.fullCoverageRuns < r.measured).map(r => r.scenario), rows };
console.log(JSON.stringify(summary, null, 2));
if (process.argv.includes('--save')) {
  const output = path.join(path.dirname(path.resolve(file)), `${path.basename(file, '.json')}-summary.json`);
  fs.writeFileSync(output, `${JSON.stringify(summary, null, 2)}\n`);
}
