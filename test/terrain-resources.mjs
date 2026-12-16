import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { ByteBudget, ResourceCache, BudgetError, fittingQuality, ownResidency } from '../src/terrain/resources/memory.ts';
import { GPUResourceManager, textureBytes } from '../src/terrain/resources/gpu.ts';
import { geometryBytes } from '../src/diagnostics/terrainResources.ts';
const signal=()=>new AbortController().signal;
test('reservas e residência compartilham teto, rollback idempotente',()=>{
  const b=new ByteBudget(100),a=b.reserve(60);assert.equal(b.snapshot().reserved,60);assert.throws(()=>b.reserve(41),BudgetError);
  a.commit();assert.equal(b.snapshot().resident,60);assert.throws(()=>a.commit());const c=b.reserve(40);c.release();c.release();a.release();assert.equal(b.snapshot().used,0);assert.equal(b.snapshot().peak,100);
});
test('LRU preserva referências compartilhadas e fallback protegido',()=>{
  const destroyed=[],cache=new ResourceCache(new ByteBudget(100),new ByteBudget(8192),10,v=>destroyed.push(v));
  const a=cache.admit('A','A',50),second=cache.acquire('A'),b=cache.admit('B','B',50);a.release();b.release();
  const c=cache.admit('C','C',50);assert.deepEqual(destroyed,['B']);assert.equal(cache.snapshot().bytes.used,100);
  assert.throws(()=>cache.admit('D','D',1),BudgetError);second.release();c.release();cache.clear();assert.equal(cache.snapshot().bytes.used,0);assert.equal(cache.snapshot().metadata.used,0);
});
test('metadata e quantidade de entradas limitam itens mesmo de zero bytes',()=>{
  const cache=new ResourceCache(new ByteBudget(100),new ByteBudget(1100),2);
  for(let i=0;i<500;i++)cache.admit(String(i),i,0).release();assert.equal(cache.snapshot().entries,2);assert.ok(cache.snapshot().metadata.used<=1100);
  assert.throws(()=>cache.admit('x'.repeat(1000),1,1),BudgetError);cache.clear();
});
test('navegação prolongada atinge patamar e descarte repetido não duplica',()=>{
  let destroyed=0;const c=new ResourceCache(new ByteBudget(300),new ByteBudget(4096),4,()=>destroyed++);
  for(let i=0;i<1000;i++)c.admit(String(i),{i},100).release();assert.equal(c.snapshot().entries,3);assert.equal(c.snapshot().bytes.peak,300);
  c.clear();c.clear();assert.equal(destroyed,1000);assert.equal(c.snapshot().bytes.used,0);
});
test('CPU e GPU independentes e proprietário da grade mantém pin por consumidor',()=>{
  const cpu=new ResourceCache(new ByteBudget(100),new ByteBudget(4096)),gpu=new ResourceCache(new ByteBudget(100),new ByteBudget(4096));
  const resident=cpu.admit('A',{},50),owner=ownResidency(cpu,'A',resident),releaseView=owner.retain();gpu.admit('A',{},80).release();gpu.clear();
  owner.release();owner.release();assert.equal(cpu.snapshot().references,1);assert.equal(cpu.trim(),false);releaseView();cpu.clear();assert.equal(cpu.snapshot().bytes.used,0);
});
test('coarsening deixa metade do orçamento para transição e rejeita mínimo impossível',()=>{
  assert.equal(fittingQuality('detalhe',256*1024**2),'detalhe');assert.equal(fittingQuality('detalhe',16*1024**2),'leve');
  assert.throws(()=>fittingQuality('leve',1024),BudgetError);
});
class FakeGL {
  ARRAY_BUFFER=1;ELEMENT_ARRAY_BUFFER=2;FLOAT=3;UNSIGNED_INT=4;DYNAMIC_DRAW=5;NO_ERROR=0;SYNC_GPU_COMMANDS_COMPLETE=6;WAIT_FAILED=7;ALREADY_SIGNALED=8;CONDITION_SATISFIED=9;TIMEOUT_EXPIRED=10;
  serial=0;bound=new Map();live=new Map();uploads=[];deleted=0;ready=false;error=0;
  createBuffer(){const buffer={id:++this.serial};this.live.set(buffer,new Uint8Array());return buffer;}
  bindVertexArray(){} bindBuffer(target,buffer){this.bound.set(target,buffer);}
  bufferData(target,size){this.live.set(this.bound.get(target),new Uint8Array(size));}
  bufferSubData(target,offset,data){const dest=this.live.get(this.bound.get(target));assert.ok(offset+data.length<=dest.length);dest.set(data,offset);this.uploads.push({offset,bytes:data.length});}
  getError(){const e=this.error;this.error=0;return e;}
  deleteBuffer(buffer){assert.ok(this.live.has(buffer),'dupla liberação nativa');this.live.delete(buffer);this.deleted++;}
  fenceSync(){return {}; } deleteSync(){} flush(){} clientWaitSync(){return this.ready?this.ALREADY_SIGNALED:this.TIMEOUT_EXPIRED;}
}
const sphere={center:[0,0,0],radius:1};
function prepared(scale=1){return {terrain:{posicao:Float32Array.from({length:27},(_,i)=>i*scale),altitude:new Float32Array(9),indice:new Uint32Array([0,1,2,3,4,5,6,7,8]),vertices:9,triangulos:3},
  normals:new Float32Array(27),terrainSphere:sphere,walls:{posicao:new Float32Array(18),altitude:new Float32Array(6),pisoM:-1,pisoY:-.001},wallsSphere:sphere,water:null,waterSphere:null};}
function setup(options={}){const gl=new FakeGL();let resets=0;const renderer={getContext:()=>gl,resetState:()=>resets++,initTexture:t=>t.onUpdate?.(t)};
  const manager=new GPUResourceManager(renderer,{byteLimit:2048,metadataLimit:32768,frameBytes:96,chunkBytes:48,frameUnits:2,frameMs:3,now:()=>0,poolBytes:1024,...options});
  return {gl,manager,resets:()=>resets};}
async function finish(m,gl,p){for(let i=0;i<50&&m.snapshot().uploading;i++){m.tick();gl.ready=true;}return p;}
test('admissão GPU precede alocação; buffer grande demais não cria VBO',async()=>{
  const {manager:m,gl}=setup({byteLimit:100});await assert.rejects(m.prepare('A',prepared(),signal()),BudgetError);assert.equal(gl.live.size,0);assert.equal(m.snapshot().bytes.used,0);m.dispose();
});
test('upload é fracionado e READY espera fence, não construção da geometria',async()=>{
  const {manager:m,gl}=setup();const p=m.prepare('A',prepared(),signal());let ready=false;p.then(()=>ready=true);
  assert.ok(m.snapshot().bytes.reserved>0);assert.equal(m.snapshot().bytes.resident,0);
  for(let i=0;i<15;i++){m.tick();assert.ok(m.snapshot().lastFrameBytes<=96);assert.ok(m.snapshot().lastFrameUnits<=2);}
  await Promise.resolve();assert.equal(ready,false);assert.ok(gl.uploads.length>2);
  gl.ready=true;m.tick();const l=await p;assert.equal(m.drawable(l.value),true);assert.equal(m.snapshot().bytes.reserved,0);
  assert.deepEqual(new Float32Array(gl.live.get(l.value.terrain.getAttribute('position').buffer).buffer),prepared().terrain.posicao);
  l.release();m.dispose();assert.equal(gl.live.size,0);
});
test('GPU cache compartilha geometria sem novo upload; pool conserva os VBOs',async()=>{
  const {manager:m,gl}=setup();const a=await finish(m,gl,m.prepare('A',prepared(),signal()));const geo=a.value.terrain,buffer=geo.getAttribute('position').buffer;
  const shared=m.acquire('A');assert.equal(shared.value.terrain,geo);a.release();assert.equal(m.snapshot().active,1);shared.release();
  const uploads=m.snapshot().uploadBytes,hit=m.acquire('A');m.tick();assert.equal(m.snapshot().uploadBytes,uploads);hit.release();
  const b=await finish(m,gl,m.prepare('B',prepared(2),signal()));assert.equal(b.value.terrain,geo);assert.equal(b.value.terrain.getAttribute('position').buffer,buffer);assert.equal(m.snapshot().reuses,1);
  assert.deepEqual(new Float32Array(gl.live.get(buffer).buffer),prepared(2).terrain.posicao);b.release();m.dispose();m.dispose();assert.equal(gl.live.size,0);
});
test('conjunto protegido impede eviction; liberado permite pressão controlada',async()=>{
  const {manager:m,gl}=setup({byteLimit:410,poolBytes:1});const a=await finish(m,gl,m.prepare('A',prepared(),signal()));
  await assert.rejects(m.prepare('B',prepared(),signal()),BudgetError);assert.equal(m.drawable(a.value),true);a.release();
  const b=await finish(m,gl,m.prepare('B',prepared(),signal()));assert.equal(m.snapshot().evictions,1);assert.ok(m.snapshot().bytes.peak<=410);b.release();m.dispose();
});

test('pool limitado prioriza capacidade recentemente liberada sem duplicar residência',async()=>{
  const {manager:m,gl}=setup({poolBytes:384});
  const a=await finish(m,gl,m.prepare('A',prepared(),signal()));
  const b=await finish(m,gl,m.prepare('B',prepared(2),signal()));
  const recent=b.value.terrain; a.release();b.release();
  assert.equal(m.snapshot().available,1);assert.equal(m.snapshot().bytes.used,768);
  const c=await finish(m,gl,m.prepare('C',prepared(3),signal()));
  assert.equal(c.value.terrain,recent);assert.equal(m.snapshot().allocations,12);
  c.release();m.dispose();assert.equal(gl.live.size,0);
});
test('fila cheia por metadados não ultrapassa teto e cancelar libera reservas',async()=>{
  const {manager:m,gl}=setup({maxEntries:1}),c=new AbortController();const p=m.prepare('A',prepared(),c.signal);const rejected=assert.rejects(p,{name:'AbortError'});
  await assert.rejects(m.prepare('B',prepared(),signal()),BudgetError);m.tick();c.abort();await rejected;
  assert.equal(m.snapshot().bytes.used,0);assert.equal(m.snapshot().metadata.used,0);assert.equal(gl.live.size,0);m.dispose();
});
test('falha WebGL libera resultado parcial e preserva motivo',async()=>{
  const {manager:m,gl}=setup();const p=m.prepare('A',prepared(),signal()),failed=assert.rejects(p,/Upload WebGL/);gl.error=1285;m.tick();await failed;assert.equal(gl.live.size,0);assert.equal(m.snapshot().bytes.used,0);m.dispose();
});
test('perda de contexto invalida handle e não publica upload antigo',async()=>{
  const {manager:m,gl}=setup();const a=await finish(m,gl,m.prepare('A',prepared(),signal()));const p=m.prepare('B',prepared(),signal()),failed=assert.rejects(p,{name:'AbortError'});
  m.contextLost();await failed;assert.equal(m.drawable(a.value),false);a.release();m.contextRestored();const c=await finish(m,gl,m.prepare('A',prepared(),signal()));assert.equal(c.value.generation,1);c.release();m.dispose();
});
test('alvo temporal interrompe despacho entre unidades, sem fingir preempção',async()=>{
  let now=0;const {manager:m,gl}=setup({now:()=>now,frameMs:3});const original=gl.bufferSubData.bind(gl);gl.bufferSubData=(...args)=>{original(...args);now+=4;};
  const p=m.prepare('A',prepared(),signal());m.tick();assert.equal(m.snapshot().lastFrameUnits,1);assert.equal(m.snapshot().overTimeFrames,1);
  const a=await finish(m,gl,p);a.release();m.dispose();
});
test('texturas compartilham contagem, incluem mipmaps e respeitam unidade',()=>{
  const tex=new THREE.DataTexture(new Uint8Array(4*4*4),4,4);tex.generateMipmaps=true;assert.equal(textureBytes(tex),84);
  const {manager:m}=setup({chunkBytes:96,frameBytes:96});const a=m.retainTexture(tex),b=m.retainTexture(tex);assert.equal(m.snapshot().bytes.used,84);m.tick();assert.equal(m.snapshot().lastFrameBytes,84);
  a();assert.equal(m.snapshot().textures,1);b();b();assert.equal(m.snapshot().bytes.used,0);
  const large=new THREE.DataTexture(new Uint8Array(256),8,8);assert.throws(()=>m.retainTexture(large),BudgetError);m.dispose();large.dispose();
});
test('diagnóstico não conta duas vezes geometria ou VBO compartilhado',async()=>{
  const {manager:m,gl}=setup();const a=await finish(m,gl,m.prepare('A',prepared(),signal())),root=new THREE.Group();root.add(new THREE.Mesh(a.value.terrain),new THREE.Mesh(a.value.terrain));
  const bytes=geometryBytes(root);assert.equal(bytes.cpuGeometryBytes,0);assert.equal(bytes.gpuGeometryBytesEstimate,288);assert.equal(bytes.geometries,1);a.release();m.dispose();
});
test('GPU estabiliza em percurso de 100 regiões com alocação reutilizada',async()=>{
  const {manager:m,gl}=setup();for(let i=0;i<100;i++){const l=await finish(m,gl,m.prepare(String(i),prepared(i),signal()));l.release();assert.ok(m.snapshot().availableBytes<=1024);}
  assert.equal(m.snapshot().entries,1);assert.equal(m.snapshot().allocations,6);assert.equal(m.snapshot().reuses,99);m.clear();assert.equal(gl.live.size,0);m.dispose();
});
