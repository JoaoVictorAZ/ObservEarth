import * as THREE from 'three';
import { ByteBudget, BudgetError, RESOURCE_LIMITS, MAX_ENTRADAS_GPU, cpuResources, type Allocation } from './memory.ts';
import { abortError, type Lease } from '../pipeline/scheduler.ts';
import type { PreparedMesh, SphereData } from '../pipeline/tasks.ts';
import { terrainMetrics } from '../../diagnostics/terrainMetrics.ts';
type Part='terrain'|'walls'|'water';
interface Input { part:Part; name:string; data:Float32Array|Uint32Array; size:number; sphere:SphereData }
interface BufferSlot { buffer:WebGLBuffer; attribute:THREE.GLBufferAttribute; capacity:number; input:Input|null; offset:number; allocated:boolean; part:Part; name:string }
/**
 * `triangulosTerreno` é o terreno SEM saia e sem parede. (E8.2)
 *
 * O índice da malha por tile carrega os três juntos desde a E5.1, e a conta de
 * "cobertura completa" continuava comparando o índice inteiro com (n−1)²·6 --
 * que nunca mais batia. A primeira cobertura do caminho por tiles ficou sem ser
 * medida por duas etapas, e só apareceu quando a E8.2 a usou como gatilho.
 * `null` no bloco por grade, que não tem saia.
 */
export interface GPUAsset { key:string; generation:number; terrain:THREE.BufferGeometry; walls:THREE.BufferGeometry; water:THREE.BufferGeometry|null; pisoM:number; pisoY:number; bytes:number; triangulosTerreno:number|null;
  /** altitude mínima e máxima do tile em metros; null no bloco por grade */
  alturas:{minimoM:number;maximoM:number}|null }
export const triangulosDoTerreno=(p:PreparedMesh)=>p.skirt||p.wall?p.terrain.triangulos-(p.skirt?.triangulos??0)-(p.wall?.triangulos??0):null;
interface RecordGPU { asset:GPUAsset; buffers:BufferSlot[]; refs:number; stamp:number; committed:boolean; state:'uploading'|'cached'|'active'|'retired';
  allocation:ReturnType<ByteBudget['reserve']>; metadata:Allocation; fence:WebGLSync|null; resolve?:(lease:Lease<GPUAsset>)=>void; reject?:(error:Error)=>void; cleanup?:()=>void }
interface TextureRecord { texture:THREE.Texture; refs:number; bytes:number; allocation:Allocation; cpuAllocation:Allocation; metadata:Allocation; uploadedVersion:number; prior:THREE.Texture['onUpdate'] }
export function textureBytes(texture:THREE.Texture):number {
  const im=texture.image as {width?:number;height?:number;depth?:number;data?:ArrayBufferView};
  if(texture.mipmaps.length) return texture.mipmaps.reduce((n,m)=>{const level=m as {data?:ArrayBufferView;width:number;height:number};return n+(level.data?.byteLength??level.width*level.height*4);},0);
  let w=im?.width??1,h=im?.height??1,d=im?.depth??1;
  const pixelBytes=im?.data?im.data.byteLength/(w*h*d):4;let total=0;
  while(true){total+=w*h*d*pixelBytes;if(!texture.generateMipmaps||(w===1&&h===1&&d===1))break;w=Math.max(1,Math.floor(w/2));h=Math.max(1,Math.floor(h/2));d=Math.max(1,Math.floor(d/2));}
  return Math.ceil(total);
}
function inputs(p:PreparedMesh):Input[]{const out:Input[]=[];
  const add=(part:Part,name:string,data:Input['data'],size:number,sphere:SphereData)=>{out.push({part,name,data,size,sphere});};
  add('terrain','position',p.terrain.posicao,3,p.terrainSphere);add('terrain','alt',p.terrain.altitude,1,p.terrainSphere);
  add('terrain','normal',p.normals,3,p.terrainSphere);
  if(p.terrain.saia)add('terrain','saia',p.terrain.saia,1,p.terrainSphere);
  add('terrain','index',p.terrain.indice,1,p.terrainSphere);
  add('walls','position',p.walls.posicao,3,p.wallsSphere);add('walls','alt',p.walls.altitude,1,p.wallsSphere);
  if(p.water&&p.waterSphere&&p.water.posicao.length){add('water','position',p.water.posicao,3,p.waterSphere);add('water','prof',p.water.profundidade,1,p.waterSphere);add('water','superficie',p.water.superficie,1,p.waterSphere);}
  return out;
}
export interface GPUOptions { byteLimit?:number; metadataLimit?:number; maxEntries?:number; poolBytes?:number; frameBytes?:number; frameUnits?:number; frameMs?:number; chunkBytes?:number; now?:()=>number }
/** Backend WebGL2 explícito: Three recebe VBOs prontos, sem upload implícito de arrays grandes. */
export class GPUResourceManager {
  readonly budget:ByteBudget; readonly metadata:ByteBudget;
  private records=new Map<string,RecordGPU>(); private textures=new Map<THREE.Texture,TextureRecord>(); private clock=0; private generation=0;
  private readonly renderer:Pick<THREE.WebGLRenderer,'getContext'|'resetState'|'initTexture'>;
  private readonly gl:WebGL2RenderingContext; private readonly options:Required<GPUOptions>;
  private stats={hits:0,misses:0,evictions:0,allocations:0,reuses:0,retired:0,deletedBuffers:0,cancelled:0,
    uploadBytes:0,uploadUnits:0,peakFrameBytes:0,peakFrameUnits:0,lastFrameBytes:0,lastFrameUnits:0,lastDispatchMs:0,overTimeFrames:0};
  private lost=false; private disposed=false;
  constructor(renderer:GPUResourceManager['renderer'],options:GPUOptions={}){
    this.renderer=renderer;this.gl=renderer.getContext() as WebGL2RenderingContext;
    this.options={byteLimit:RESOURCE_LIMITS.gpuBytes,metadataLimit:RESOURCE_LIMITS.metadataBytes,maxEntries:MAX_ENTRADAS_GPU,poolBytes:RESOURCE_LIMITS.idlePoolBytes,
      frameBytes:RESOURCE_LIMITS.uploadBytes,frameUnits:RESOURCE_LIMITS.uploadUnits,frameMs:RESOURCE_LIMITS.uploadMs,chunkBytes:RESOURCE_LIMITS.uploadChunkBytes,now:()=>performance.now(),...options};
    for(const [key,value] of Object.entries(this.options))if(key!=='now'&&(!Number.isFinite(value)||Number(value)<=0))throw new Error('Limite GPU inválido');
    if(this.options.chunkBytes>this.options.frameBytes)throw new Error('Unidade maior que o frame');
    this.budget=new ByteBudget(this.options.byteLimit);this.metadata=new ByteBudget(this.options.metadataLimit);
  }
  private lease(r:RecordGPU):Lease<GPUAsset>{r.refs++;r.state='active';r.stamp=++this.clock;let released=false;return {value:r.asset,release:()=>{if(released)return;released=true;r.refs--;if(r.refs===0&&r.state!=='retired'){r.state='cached';r.stamp=++this.clock;}}};}
  acquire(key:string):Lease<GPUAsset>|null {const r=this.records.get(key);if(r&&this.drawable(r.asset)){this.stats.hits++;return this.lease(r);}this.stats.misses++;return null;}
  has(key:string):boolean {const r=this.records.get(key);return !!r&&this.drawable(r.asset);}
  drawable(asset:GPUAsset){const r=this.records.get(asset.key);return !this.lost&&asset.generation===this.generation&&r?.asset===asset&&(r.state==='active'||r.state==='cached');}
  private cold(){return [...this.records.values()].filter(r=>r.refs===0&&r.state==='cached').sort((a,b)=>a.stamp-b.stamp);}
  private pool(){let bytes=0;return this.cold().reverse().filter(r=>{if(bytes+r.asset.bytes>this.options.poolBytes)return false;bytes+=r.asset.bytes;return true;});}
  private destroy(r:RecordGPU,error:Error=abortError()){if(r.state==='retired')return;r.state='retired';this.stats.retired++;this.records.delete(r.asset.key);r.cleanup?.();
    if(r.fence){this.gl.deleteSync(r.fence);r.fence=null;}
    // Remover atributos antes de dispose evita que Three seja um segundo proprietário dos VBOs.
    for(const geo of [r.asset.terrain,r.asset.walls,r.asset.water])if(geo){for(const name of Object.keys(geo.attributes))geo.deleteAttribute(name);geo.setIndex(null);geo.dispose();}
    for(const slot of r.buffers){this.gl.deleteBuffer(slot.buffer);slot.input=null;this.stats.deletedBuffers++;}
    r.allocation.release();r.metadata.release();r.reject?.(error);r.resolve=undefined;r.reject=undefined;
  }
  private makeRoom(bytes:number,meta=8192){
    if(bytes>this.budget.limit||meta>this.metadata.limit)throw new BudgetError('Geometria individual excede orçamento GPU');
    while(this.budget.snapshot().used+bytes>this.budget.limit||this.metadata.snapshot().used+meta>this.metadata.limit||this.records.size>=this.options.maxEntries){const r=this.cold()[0];if(!r)throw new BudgetError('GPU protegida não comporta a transição');this.stats.evictions++;this.destroy(r);}
  }
  prepare(key:string,prepared:PreparedMesh,signal:AbortSignal):Promise<Lease<GPUAsset>> {
    if(signal.aborted||this.disposed||this.lost)return Promise.reject(abortError());
    const hit=this.acquire(key);if(hit)return Promise.resolve(hit);
    if(this.records.has(key))return Promise.reject(new BudgetError('Upload da mesma geometria já está em andamento'));
    if(key.length>2048)return Promise.reject(new BudgetError('Identidade GPU excessiva'));
    const source=inputs(prepared),bytes=source.reduce((n,s)=>n+s.data.byteLength,0);
    let record:RecordGPU|undefined;
    try{
      // Pool limitado: conserva geometrias, atributos E os mesmos buffers nativos.
      record=this.pool().find(r=>r.buffers.length===source.length&&r.buffers.every((b,i)=>b.part===source[i].part&&b.name===source[i].name&&b.attribute.itemSize===source[i].size&&b.capacity>=source[i].data.byteLength&&b.capacity<=Math.max(4,source[i].data.byteLength*2)));
      if(record){this.records.delete(record.asset.key);record.asset.key=key;record.state='uploading';this.stats.reuses++;}
      else{
        this.makeRoom(bytes);const allocation=this.budget.reserve(bytes);let metadata;
        try{metadata=this.metadata.reserve(8192);}catch(e){allocation.release();throw e;}metadata.commit();
        record={asset:{key,generation:this.generation,terrain:new THREE.BufferGeometry(),walls:new THREE.BufferGeometry(),water:source.some(s=>s.part==='water')?new THREE.BufferGeometry():null,pisoM:prepared.walls.pisoM,pisoY:prepared.walls.pisoY,bytes,triangulosTerreno:null,alturas:null},buffers:[],refs:0,stamp:++this.clock,committed:false,state:'uploading',allocation,metadata,fence:null};
        this.records.set(key,record);
        for(const input of source){const buffer=this.gl.createBuffer();if(!buffer)throw new BudgetError('Falha ao reservar VBO');
          const attribute=new THREE.GLBufferAttribute(buffer,input.name==='index'?this.gl.UNSIGNED_INT:this.gl.FLOAT,input.size,4,input.data.length/input.size);
          const slot={buffer,attribute,capacity:input.data.byteLength,input:null,offset:0,allocated:false,part:input.part,name:input.name};record.buffers.push(slot);
          const geo=record.asset[input.part]!;if(input.name==='index')geo.setIndex(attribute as unknown as THREE.BufferAttribute);else geo.setAttribute(input.name,attribute as unknown as THREE.BufferAttribute);this.stats.allocations++;}
      }
      this.records.set(key,record);record.asset.pisoM=prepared.walls.pisoM;record.asset.pisoY=prepared.walls.pisoY;record.asset.generation=this.generation;record.asset.triangulosTerreno=triangulosDoTerreno(prepared);record.asset.alturas=prepared.alturas??null;
      for(let i=0;i<source.length;i++){const slot=record.buffers[i],input=source[i];slot.input=input;slot.offset=0;slot.attribute.setCount(input.data.length/input.size);slot.attribute.needsUpdate=true;
        record.asset[input.part]!.boundingSphere=new THREE.Sphere(new THREE.Vector3(...input.sphere.center),input.sphere.radius);}
    }catch(error){if(record)this.destroy(record);return Promise.reject(error);}
    const pending=record;
    return new Promise((resolve,reject)=>{pending.resolve=resolve;pending.reject=reject;const abort=()=>{this.stats.cancelled++;this.destroy(pending);};pending.cleanup=()=>signal.removeEventListener('abort',abort);signal.addEventListener('abort',abort,{once:true});if(signal.aborted)abort();});
  }
  /**
   * `unidade` é o maior pedaço que sobe de uma vez. (E7.4)
   *
   * O teto da E3.4 é da UNIDADE de upload, não da residência. Uma textura em
   * camadas que sobe fatia a fatia (`addLayerUpdate`) nunca envia mais que uma
   * fatia por vez, e medi-la pelo tamanho total a recusaria sem motivo. A
   * residência continua contada inteira, que é o que o orçamento protege.
   */
  retainTexture(texture:THREE.Texture,unidade?:number):()=>void {
    const old=this.textures.get(texture);if(old){old.refs++;let done=false;return()=>{if(!done){done=true;this.releaseTexture(old);}};}
    const bytes=textureBytes(texture);if((unidade??bytes)>this.options.chunkBytes)throw new BudgetError('Textura excede unidade de upload; reduza a resolução');
    this.makeRoom(bytes,512);const allocation=this.budget.reserve(bytes);let metadata;
    try{metadata=this.metadata.reserve(512);}catch(e){allocation.release();throw e;}allocation.commit();metadata.commit();
    let cpuAllocation;try{const cpuBytes=(texture.image as {data?:ArrayBufferView})?.data?.byteLength??bytes;cpuResources.makeRoom(cpuBytes);cpuAllocation=cpuResources.budget.reserve(cpuBytes);cpuAllocation.commit();}
    catch(error){allocation.release();metadata.release();throw error;}
    const r={texture,refs:1,bytes,allocation,cpuAllocation,metadata,uploadedVersion:-1,prior:texture.onUpdate};
    texture.onUpdate=(t)=>{r.uploadedVersion=texture.version;r.prior?.(t);};this.textures.set(texture,r);let done=false;
    return()=>{if(!done){done=true;this.releaseTexture(r);}};
  }
  private releaseTexture(r:TextureRecord){if(--r.refs>0)return;this.textures.delete(r.texture);r.texture.onUpdate=r.prior;r.texture.dispose();r.allocation.release();r.cpuAllocation.release();r.metadata.release();}
  /** Chamado uma vez por frame ANTES do render da vista. Tempo é alvo não preemptivo. */
  tick(){if(this.disposed||this.lost)return;const {gl}=this,start=this.options.now();let bytes=0,units=0;
    const fits=(cost:number)=>units<this.options.frameUnits&&bytes+cost<=this.options.frameBytes&&(units===0||this.options.now()-start<this.options.frameMs);
    this.renderer.resetState();
    try{
      for(const t of this.textures.values())if(t.uploadedVersion!==t.texture.version&&fits(t.bytes)){this.renderer.initTexture(t.texture);bytes+=t.bytes;units++;}
      for(const r of this.records.values()){
        if(r.state!=='uploading')continue;
        if(r.fence){const status=gl.clientWaitSync(r.fence,0,0);if(status===gl.WAIT_FAILED){this.destroy(r,new Error('Fence GPU falhou'));continue;}
          if(status===gl.ALREADY_SIGNALED||status===gl.CONDITION_SATISFIED){gl.deleteSync(r.fence);r.fence=null;
            // Reservas novas ainda não são residência; buffers reutilizados já eram residentes.
            if(r.buffers.some(b=>b.input!==null)){for(const b of r.buffers)b.input=null;}
            if(!r.committed){r.allocation.commit();r.committed=true;}
            const resolve=r.resolve;r.resolve=undefined;r.reject=undefined;r.cleanup?.();r.cleanup=undefined;r.state='cached';resolve?.(this.lease(r));}
          continue;
        }
        for(const b of r.buffers){const input=b.input;if(!input||b.offset>=input.data.byteLength)continue;const amount=Math.min(this.options.chunkBytes,input.data.byteLength-b.offset);
          if(!fits(amount))break;
          const target=b.name==='index'?gl.ELEMENT_ARRAY_BUFFER:gl.ARRAY_BUFFER;gl.bindVertexArray(null);gl.bindBuffer(target,b.buffer);
          if(!b.allocated){gl.bufferData(target,b.capacity,gl.DYNAMIC_DRAW);b.allocated=true;}
          gl.bufferSubData(target,b.offset,new Uint8Array(input.data.buffer,input.data.byteOffset+b.offset,amount));b.offset+=amount;bytes+=amount;units++;
          const error=gl.getError();if(error!==gl.NO_ERROR)throw new Error(`Upload WebGL falhou (${error})`);
        }
        if(r.buffers.every(b=>!b.input||b.offset===b.input.data.byteLength)){
          r.fence=gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE,0);if(!r.fence)throw new Error('Fence GPU indisponível');gl.flush();}
        if(!fits(0))break;
      }
    }catch(error){for(const r of [...this.records.values()])if(r.state==='uploading')this.destroy(r,error instanceof Error?error:new Error(String(error)));}
    finally{this.renderer.resetState();const ms=this.options.now()-start;this.stats.lastDispatchMs=ms;if(ms>this.options.frameMs)this.stats.overTimeFrames++;
      this.stats.uploadBytes+=bytes;this.stats.uploadUnits+=units;this.stats.lastFrameBytes=bytes;this.stats.lastFrameUnits=units;
      this.stats.peakFrameBytes=Math.max(this.stats.peakFrameBytes,bytes);this.stats.peakFrameUnits=Math.max(this.stats.peakFrameUnits,units);
      for(const [key,value] of Object.entries(this.snapshot()))if(typeof value==='number')terrainMetrics.gauge(`gpuResources.${key}`,value);}
  }
  contextLost(){this.lost=true;this.generation++;for(const r of [...this.records.values()])this.destroy(r);}
  contextRestored(){this.lost=false;for(const t of this.textures.values()){t.uploadedVersion=-1;t.texture.needsUpdate=true;}}
  clear(){for(const r of this.cold())this.destroy(r);}
  snapshot(){const pool=this.pool();return {...this.stats,generation:this.generation,entries:this.records.size,active:[...this.records.values()].filter(r=>r.refs>0).length,
    uploading:[...this.records.values()].filter(r=>r.state==='uploading').length,available:pool.length,availableBytes:pool.reduce((n,r)=>n+r.asset.bytes,0),
    bytes:this.budget.snapshot(),metadata:this.metadata.snapshot(),textures:this.textures.size};}
  dispose(){if(this.disposed)return;this.disposed=true;for(const r of [...this.records.values()])this.destroy(r);for(const t of [...this.textures.values()]){t.refs=1;this.releaseTexture(t);}}
}
const managers=new WeakMap<THREE.WebGLRenderer,GPUResourceManager>();
export function gpuResources(renderer:THREE.WebGLRenderer){let manager=managers.get(renderer);if(!manager){manager=new GPUResourceManager(renderer);managers.set(renderer,manager);
  renderer.domElement.addEventListener('webglcontextlost',()=>manager!.contextLost());renderer.domElement.addEventListener('webglcontextrestored',()=>manager!.contextRestored());}return manager;}
