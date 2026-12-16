import type { Lease } from '../pipeline/scheduler.ts';
export class BudgetError extends Error { constructor(message: string) { super(message); this.name = 'BudgetError'; } }
export interface Allocation { readonly bytes: number; release(): void }
/** Contabilidade determinística. Bytes do driver e overhead JS são estimativas declaradas. */
export class ByteBudget {
  readonly limit: number; private resident = 0; private reserved = 0; private peak = 0;
  constructor(limit: number) { if (!Number.isSafeInteger(limit) || limit < 1) throw new Error('Orçamento inválido'); this.limit = limit; }
  snapshot() { return { limit: this.limit, resident: this.resident, reserved: this.reserved, used: this.resident + this.reserved, peak: this.peak }; }
  reserve(bytes: number) {
    if (!Number.isSafeInteger(bytes) || bytes < 0) throw new Error('Custo inválido');
    if (this.resident + this.reserved + bytes > this.limit) throw new BudgetError('Recurso ou conjunto protegido excede o orçamento');
    this.reserved += bytes; this.peak = Math.max(this.peak, this.resident + this.reserved); let state: 'reserved'|'resident'|'released' = 'reserved';
    return { bytes, commit: () => { if (state !== 'reserved') throw new Error('Reserva já consumida'); state = 'resident'; this.reserved -= bytes; this.resident += bytes; },
      release: () => { if (state === 'released') return; if (state === 'reserved') this.reserved -= bytes; else this.resident -= bytes; state = 'released'; } };
  }
}
interface Entry<T> { value: T; bytes: number; refs: number; used: number; allocation: Allocation; metadata: Allocation }
export class ResourceCache<T> {
  private entries = new Map<string, Entry<T>>(); private clock = 0;
  private hits = 0; private misses = 0; private evictions = 0;
  readonly budget: ByteBudget; readonly metadata: ByteBudget; readonly maxEntries: number;
  private readonly destroy: (value:T) => void;
  constructor(budget:ByteBudget, metadata:ByteBudget, maxEntries=4096, destroy:(value:T)=>void=()=>{}) {
    if(!Number.isSafeInteger(maxEntries)||maxEntries<1)throw new Error('Limite de entradas inválido');
    this.budget=budget;this.metadata=metadata;this.maxEntries=maxEntries;this.destroy=destroy;
  }
  private lease(entry:Entry<T>):Lease<T> { entry.refs++;entry.used=++this.clock;let released=false;
    return {value:entry.value,release:()=>{if(released)return;released=true;entry.refs--;entry.used=++this.clock;}}; }
  acquire(key:string):Lease<T>|null { const e=this.entries.get(key);if(!e){this.misses++;return null;}this.hits++;return this.lease(e); }
  private oldest() { return [...this.entries].filter(([,e])=>e.refs===0).sort((a,b)=>a[1].used-b[1].used)[0]; }
  makeRoom(bytes:number){if(bytes>this.budget.limit)throw new BudgetError('Recurso maior que o orçamento');while(this.budget.snapshot().used+bytes>this.budget.limit){const old=this.oldest();if(!old)throw new BudgetError('CPU protegida não cabe no orçamento');this.remove(old[0]);}}
  remove(key:string):boolean {const e=this.entries.get(key);if(!e||e.refs)return false;this.entries.delete(key);e.allocation.release();e.metadata.release();this.evictions++;this.destroy(e.value);return true;}
  admit(key:string,value:T,bytes:number):Lease<T> {
    const existing=this.entries.get(key);if(existing)return this.lease(existing);
    const metaBytes=512+key.length*2;
    if(bytes>this.budget.limit||metaBytes>this.metadata.limit)throw new BudgetError('Item individual maior que o orçamento');
    while(this.budget.snapshot().used+bytes>this.budget.limit || this.metadata.snapshot().used+metaBytes>this.metadata.limit || this.entries.size>=this.maxEntries){
      const oldest=this.oldest();if(!oldest)throw new BudgetError('Conjunto protegido não cabe no cache');this.remove(oldest[0]);
    }
    const allocation=this.budget.reserve(bytes);let metadata;
    try{metadata=this.metadata.reserve(metaBytes);}catch(e){allocation.release();throw e;}
    allocation.commit();metadata.commit();const entry={value,bytes,refs:0,used:++this.clock,allocation,metadata};this.entries.set(key,entry);return this.lease(entry);
  }
  /** Transferência para outro proprietário (pool), somente sem leitores/desenhos. */
  extract(predicate:(value:T)=>boolean):T|null {const match=[...this.entries].filter(([,e])=>e.refs===0&&predicate(e.value)).sort((a,b)=>a[1].used-b[1].used)[0];
    if(!match)return null;const [key,e]=match;this.entries.delete(key);e.allocation.release();e.metadata.release();return e.value;}
  trim(target=0):boolean {while(this.budget.snapshot().used>target){const e=this.oldest();if(!e)return false;this.remove(e[0]);}return true;}
  clear(force=false) {for(const [key,e] of [...this.entries]){if(force){this.entries.delete(key);e.allocation.release();e.metadata.release();this.destroy(e.value);}else this.remove(key);}}
  snapshot(){return {entries:this.entries.size,protectedEntries:[...this.entries.values()].filter(e=>e.refs>0).length,
    references:[...this.entries.values()].reduce((n,e)=>n+e.refs,0),hits:this.hits,misses:this.misses,evictions:this.evictions,bytes:this.budget.snapshot(),metadata:this.metadata.snapshot()};}
}
const MiB=1024**2;
export const LOW_MEMORY=typeof location!=='undefined'&&new URLSearchParams(location.search).get('terrainBudget')==='low';
export const RESOURCE_LIMITS={cpuBytes:(LOW_MEMORY?16:128)*MiB,gpuBytes:(LOW_MEMORY?16:256)*MiB,metadataBytes:4*MiB,
  idlePoolBytes:32*MiB,uploadBytes:4*MiB,uploadUnits:2,uploadMs:3,uploadChunkBytes:2*MiB};

// -----------------------------------------------------------------------------
// QUANTAS ENTRADAS A GPU GUARDA, E POR QUE ISSO DERRUBAVA O RECORTE 3D
// -----------------------------------------------------------------------------
// Relato de 25/09/2026: "o modelo 3D fica constantemente modificando e
// atualizando os tiles, deixando blocos sem definicao e inconstantes".
//
// O teto era 32 ENTRADAS, escrito a mao, contra um orcamento de desenho de 40
// tiles (maxDraw em tiledScene.ts). Os dois nunca puderam valer ao mesmo
// tempo. Quando a selecao enchia as 32 e todas estavam referenciadas, cold()
// ficava vazio e makeRoom LANCAVA -- o manager marcava o tile como `failed`
// com espera, a selecao recuava, soltava, pedia de novo. Medido com a camera
// PARADA: 922 pedidos em 26 s (35/s), 319 cancelados (35%) e o conjunto
// desenhado oscilando entre 2 e 28 tiles.
//
// O teto de ENTRADAS nunca deveria ser o limite: quem limita memoria e o
// orcamento de BYTES, que sabe o tamanho de cada coisa. O numero de entradas
// existe so para o Map nao crescer sem fim. Entao ele passa a sair dos bytes.
//
// O CUSTO TIPICO foi medido nesta mesma sessao: 32 entradas ocupavam 30 MiB no
// recorte de Sao Paulo, no nivel 12 -- 0,94 MiB por tile. Com 256 MiB cabem
// ~272, muito acima dos 2x40 que uma transicao completa precisa (a cobertura
// anterior e a nova vivem juntas ate a nova fechar).
//
// O piso de 32 preserva o perfil de pouca memoria, onde os 16 MiB de
// orcamento barram bem antes da contagem.

/** Bytes de um tile na GPU no caso tipico. Medido em 25/09/2026. */
export const CUSTO_TIPICO_DO_TILE_GPU=Math.round(0.94*MiB);
/** Teto de entradas do gerenciador de GPU, derivado do orcamento de bytes. */
export const MAX_ENTRADAS_GPU=Math.max(32,Math.ceil(RESOURCE_LIMITS.gpuBytes/CUSTO_TIPICO_DO_TILE_GPU));

export const cpuResources=new ResourceCache<unknown>(new ByteBudget(RESOURCE_LIMITS.cpuBytes),new ByteBudget(RESOURCE_LIMITS.metadataBytes));
export interface Residency { release():void; retain():()=>void }
export function ownResidency<T>(cache:ResourceCache<T>,key:string,lease:Lease<T>):Residency {
  let released=false;return {release:()=>{if(!released){released=true;lease.release();}},retain:()=>{const held=cache.acquire(key);if(!held)throw new BudgetError('Recurso CPU não residente');return held.release;}};
}
/** Reserva metade da GPU para a transição entre cobertura anterior e nova. */
export function fittingQuality(requested:'leve'|'medio'|'detalhe',gpuLimit=RESOURCE_LIMITS.gpuBytes):'leve'|'medio'|'detalhe' {
  const levels=['leve','medio','detalhe'] as const, sizes={leve:192,medio:384,detalhe:768};
  for(let i=levels.indexOf(requested);i>=0;i--){const q=levels[i];if(sizes[q]**2*176+MiB<=gpuLimit/2)return q;}
  throw new BudgetError('Nem a representação leve cabe com reserva para a transição');
}
