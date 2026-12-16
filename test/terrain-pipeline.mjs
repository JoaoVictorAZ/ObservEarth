import test from 'node:test';
import assert from 'node:assert/strict';
import { PriorityScheduler, PipelineError, delay } from '../src/terrain/pipeline/scheduler.ts';
import { LatestOperation } from '../src/terrain/pipeline/latest.ts';
import { TerrainWorkerPool } from '../src/terrain/pipeline/workerPool.ts';
import { runTask, transferBuffers } from '../src/terrain/pipeline/tasks.ts';
import { montarGrade } from '../src/bloco/relevoCalculo.ts';
import { tilesMercator } from '../src/tiles.ts';
import * as THREE from 'three';
const signal = () => new AbortController().signal;
const tick = () => new Promise(r => setTimeout(r, 0));
const gate = () => { let resolve, reject; const promise = new Promise((a,b) => { resolve=a; reject=b; }); return { promise, resolve, reject }; };
const request = (s,key,run,opts={}) => s.request(key, opts.source ?? 'a', opts.bytes ?? 10, opts.priority ?? 0, opts.signal ?? signal(), run, opts.retained);

test('limites global e por fonte abrangem toda a tarefa', async () => {
  const s = new PriorityScheduler({concurrency:3,perSource:2}); const gates = Array.from({length:6},gate);
  const ts = gates.map((g,i)=>request(s,String(i),()=>g.promise,{source:i<4?'a':'b'}));
  await tick(); assert.equal(s.snapshot().active,3); assert.equal(s.snapshot().queued,3);
  gates.forEach(g=>g.resolve(1)); const leases=await Promise.all(ts.map(t=>t.result)); leases.forEach(l=>l.release());
  assert.equal(s.snapshot().reservedBytes,0); assert.equal(s.snapshot().peakActive,3);
});
test('deduplicação mantém consumidor restante e release é idempotente', async () => {
  const s=new PriorityScheduler(), g=gate(), a=new AbortController(); let calls=0;
  const one=request(s,'same',()=>{calls++;return g.promise;},{signal:a.signal}); const rejected=assert.rejects(one.result,{name:'AbortError'});
  const two=request(s,'same',()=>{throw Error('duplicate');}); await tick(); a.abort(); g.resolve(7);
  await rejected; const lease=await two.result; assert.equal(lease.value,7); assert.equal(calls,1);
  assert.equal(s.snapshot().reservedBytes,10); two.cancel(); assert.equal(s.snapshot().reservedBytes,10);
  lease.release(); lease.release(); assert.equal(s.snapshot().reservedBytes,0);
});
test('prioridade atualizada e cancelamento de item ainda na fila', async () => {
  const s=new PriorityScheduler({concurrency:1}), g=gate(), order=[];
  const first=request(s,'first',()=>g.promise); await tick();
  const a=request(s,'a',async()=>order.push('a')), b=request(s,'b',async()=>order.push('b'));
  const c=request(s,'c',async()=>order.push('c')); const rejected=assert.rejects(c.result,{name:'AbortError'});
  b.setPriority(9); c.cancel(); g.resolve(0);
  for (const t of [first,b,a]) (await t.result).release(); await rejected; assert.deepEqual(order,['b','a']);
});
test('backpressure espera lease residente; reserva antecede despacho', async () => {
  const s=new PriorityScheduler({byteLimit:100}); const first=await request(s,'a',async()=>1,{bytes:100,retained:()=>40}).result;
  let called=false; const second=request(s,'b',async()=>{called=true; return 2;},{bytes:70});
  await tick(); assert.equal(called,false); assert.equal(s.snapshot().reservedBytes,40);
  first.release(); (await second.result).release(); assert.equal(s.snapshot().reservedBytes,0); assert.ok(s.snapshot().peakBytes<=100);
});
test('fila cheia e item maior que orçamento são rejeitados antes do trabalho', async () => {
  const s=new PriorityScheduler({queueLimit:1,byteLimit:100}); const first=request(s,'a',async()=>0);
  await assert.rejects(request(s,'b',async()=>assert.fail('dispatch')).result,/Fila/);
  await assert.rejects(request(s,'c',async()=>assert.fail('dispatch'),{bytes:101}).result,/orçamento/);
  (await first.result).release();
});
test('retry transitório tem três tentativas; falha permanente apenas uma', async () => {
  const s=new PriorityScheduler({retryBaseMs:0}); let calls=0;
  await assert.rejects(request(s,'a',async()=>{calls++;throw new PipelineError('transient',true);}).result,/transient/);
  assert.equal(calls,3); assert.equal(s.snapshot().retries,2); calls=0;
  await assert.rejects(request(s,'b',async()=>{calls++;throw new PipelineError('permanent');}).result,/permanent/);
  assert.equal(calls,1); assert.equal(s.snapshot().reservedBytes,0);
});
test('timeout cancela trabalho cooperativo e libera reservas', async () => {
  const s=new PriorityScheduler({timeoutMs:5,attempts:2,retryBaseMs:0});
  await assert.rejects(request(s,'a',async sig=>{await delay(1000,sig);}).result,/Tempo limite/);
  assert.equal(s.snapshot().retries,1); assert.equal(s.snapshot().reservedBytes,0);
});
test('cancelar durante backoff impede outra tentativa', async () => {
  const s=new PriorityScheduler({retryBaseMs:100}), controller=new AbortController(); let calls=0;
  const t=request(s,'a',async()=>{calls++;throw new PipelineError('transient',true);},{signal:controller.signal});
  const rejected=assert.rejects(t.result,{name:'AbortError'}); await tick(); controller.abort(); await rejected; await tick();
  assert.equal(calls,1); assert.equal(s.snapshot().reservedBytes,0);
});
test('trabalho que ignora abort mantém slot e bytes até encerrar', async () => {
  const s=new PriorityScheduler({concurrency:1}), g=gate(), c=new AbortController(); let next=false;
  const old=request(s,'a',()=>g.promise,{signal:c.signal}); const rejected=assert.rejects(old.result,{name:'AbortError'});
  await tick(); c.abort(); const fresh=request(s,'a',async()=>{next=true;return 2;}); await tick();
  assert.equal(next,false); assert.equal(s.snapshot().active,1); assert.equal(s.snapshot().reservedBytes,10);
  g.resolve(1); await rejected; (await fresh.result).release(); assert.equal(s.snapshot().reservedBytes,0);
});
test('A → B → A só publica a última geração; erro antigo é descartado', async () => {
  const latest=new LatestOperation(), gates=[gate(),gate(),gate()], values=[], errors=[], signals=[], runs=[];
  for (let i=0;i<3;i++) { runs.push(latest.run(i===1?'B':'A',s=>{signals.push(s);return gates[i].promise;},v=>values.push(v),e=>errors.push(e))); await tick(); }
  gates[2].resolve('new A'); gates[0].resolve('old A'); gates[1].reject(Error('old B')); await Promise.all(runs);
  assert.deepEqual(values,['new A']); assert.deepEqual(errors,[]); assert.equal(signals[0].aborted,true);
});
test('fechamento antes de despachar e descarte de lease tardia', async () => {
  let called=false, discarded=0; const latest=new LatestOperation(v=>v.release());
  const cancelled=latest.run('a',async()=>{called=true;},()=>assert.fail(),()=>assert.fail()); latest.cancel(); await cancelled; assert.equal(called,false);
  const g=gate(), pending=latest.run('b',()=>g.promise,()=>assert.fail(),()=>assert.fail()); await tick(); latest.cancel();
  g.resolve({release(){discarded++;}}); await pending; assert.equal(discarded,1);
});
class FakeWorker {
  onmessage=null; onerror=null; onmessageerror=null; terminated=false; messages=[];
  postMessage(message,transfer){this.messages.push(structuredClone(message,{transfer}));}
  terminate(){this.terminated=true;}
  reply(){const {id}=this.messages.at(-1);this.onmessage({data:{id,ok:true,result:{value:42,timings:{}}}});}
}
test('transferência destaca buffer; abort termina worker e substitui sem aceitar resposta antiga', async () => {
  const workers=[], pool=new TerrainWorkerPool(()=>{const w=new FakeWorker();workers.push(w);return w;},{size:1,queueLimit:1});
  const c=new AbortController(), bytes=new Uint8Array(4);
  const first=pool.run('grid',()=>({input:{bytes},transfer:[bytes.buffer]}),c.signal); const rejected=assert.rejects(first,{name:'AbortError'});
  assert.equal(bytes.byteLength,0); let prepared=false;
  const next=pool.run('grid',()=>{prepared=true;return {input:{},transfer:[]};},signal());
  await assert.rejects(pool.run('grid',()=>assert.fail(),signal()),/cheia/); assert.equal(prepared,false);
  c.abort(); await rejected; assert.equal(workers[0].terminated,true); assert.equal(prepared,true);
  workers[0].reply(); workers[1].reply(); assert.equal((await next).value,42); assert.equal(pool.snapshot().peakActive,1); pool.dispose();
});
test('timeout e crash recriam worker; cancelamento enfileirado não aloca buffers', async () => {
  const workers=[], pool=new TerrainWorkerPool(()=>{const w=new FakeWorker();workers.push(w);return w;},{size:1,timeoutMs:10});
  await assert.rejects(pool.run('grid',()=>({input:{},transfer:[]}),signal()),/tempo limite/);
  const active=pool.run('grid',()=>({input:{},transfer:[]}),signal()), rejected=assert.rejects(active,/falhou/);
  const c=new AbortController(), queued=pool.run('grid',()=>assert.fail('alocou'),c.signal), cancelled=assert.rejects(queued,{name:'AbortError'});
  c.abort(); workers[1].onerror({preventDefault(){}}); await Promise.all([rejected,cancelled]);
  assert.equal(pool.snapshot().active,0); assert.equal(pool.snapshot().queued,0); pool.dispose();
});
function fixture(){
  const caixa={latSul:-2,latNorte:2,lngOeste:179,lngLeste:181};
  const raw=tilesMercator(179,-2,181,2,2).map(tile=>{
    const pixels=new Uint8ClampedArray(16*16*4);
    for(let i=0;i<256;i++){const h=(i%31)-15;pixels.set([128+Math.floor(h/256),(h%256+256)%256,128,i%17?255:0],i*4);}
    return {tile,dados:pixels,largura:16};
  });
  const dem=raw.map(t=>({tile:t.tile,largura:t.largura,valores:Float32Array.from({length:256},(_,i)=>t.dados[i*4]*256+t.dados[i*4+1]+t.dados[i*4+2]/256-32768),valido:Uint8Array.from({length:256},(_,i)=>t.dados[i*4+3]?1:0)}));
  return {caixa,raw,dem};
}
test('reamostragem DEM e RGBA preserva valores, máscara e estatísticas no antimeridiano', async()=>{
  const {caixa,raw,dem}=fixture(); const legacy=montarGrade(caixa,'leve',raw,raw.length,raw.length);
  const result=await runTask('grid',{caixa,qualidade:'leve',tiles:dem,planned:raw.length,requested:raw.length});
  assert.deepEqual(result.value,legacy); assert.ok(result.value.campo.valido.some(v=>v===1));
});
test('mesh preparada preserva normais, bounds e input residente dentro da reserva', async()=>{
  const {caixa,dem}=fixture(), relevo=montarGrade(caixa,'leve',dem,dem.length,dem.length);
  const mesh=(await runTask('mesh',{relevo,seaThreshold:0})).value;
  const geo=new THREE.BufferGeometry();geo.setAttribute('position',new THREE.BufferAttribute(mesh.terrain.posicao,3));geo.setIndex(new THREE.BufferAttribute(mesh.terrain.indice,1));geo.computeVertexNormals();
  assert.deepEqual(mesh.normals,geo.getAttribute('normal').array);assert.ok(Number.isFinite(mesh.terrainSphere.radius));
  assert.ok(relevo.campo.valores.byteLength>0);assert.ok(transferBuffers(mesh).reduce((sum,b)=>sum+b.byteLength,0)<relevo.campo.nx*relevo.campo.ny*256+4*1024**2);
});
