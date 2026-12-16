// Compara resultados científicos do mesmo build; não aprova benchmark de FPS.
import fs from 'node:fs';
import assert from 'node:assert/strict';
const [workerPath,legacyPath,outputPath]=process.argv.slice(2);
if(!workerPath||!legacyPath) throw Error('Use: node tools/terrain-pipeline-compare.mjs worker.json legacy.json [summary.json]');
const worker=JSON.parse(fs.readFileSync(workerPath,'utf8')),legacy=JSON.parse(fs.readFileSync(legacyPath,'utf8'));
assert.equal(worker.path,'worker');assert.equal(legacy.path,'legacy');assert.equal(worker.passed,true);assert.equal(legacy.passed,true);assert.equal(worker.build,legacy.build);
assert.equal(worker.results.length,6);assert.equal(legacy.results.length,6);
const keys=['scenario','quality','tiles','failedTiles','tileCap','nx','ny','min','max','p2','p98','removedSpikes','validSamples','gridHash','maskHash'];
const scenarios=worker.results.map(a=>{const b=legacy.results.find(v=>v.scenario===a.scenario);assert.ok(b);
  for(const key of keys)assert.deepEqual(a[key],b[key],`${a.scenario}: ${key}`);
  return {scenario:a.scenario,equal:true,gridHash:a.gridHash,maskHash:a.maskHash,removedSpikes:a.removedSpikes,validSamples:a.validSamples};});
const report={passed:true,build:worker.build,worker:workerPath,legacy:legacyPath,scenarios,
  scope:'Igualdade exata de grade Float32, máscara e estatísticas. Rodadas exploratórias em detalhe; cache/rede não controlados, sem inferir ganho percentual de performance.'};
if(outputPath)fs.writeFileSync(outputPath,JSON.stringify(report,null,2)+'\n');
console.log(JSON.stringify(report,null,2));
