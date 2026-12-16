import { urlDoTerreno } from '../core/urlTerreno.ts';
import type { Bounds, TerrainTile, TileSource, Vec3, TileResult } from '../core/contracts.ts';
import { terrainPipeline } from '../pipeline/service.ts';
import { abortError, delay, PipelineError, type Lease, type Ticket } from '../pipeline/scheduler.ts';
import { transferBuffers } from '../pipeline/tasks.ts';
import { cpuResources, BudgetError } from '../resources/memory.ts';
import { GPUResourceManager, type GPUAsset } from '../resources/gpu.ts';
import type { AmostraDeRaizes } from '../core/estatistica.ts';
import { acquireTile, TileSizeError } from '../sources/browserIO.ts';
import type { SyntheticOptions } from '../sources/synthetic.ts';

export interface TiledBackendOptions { synthetic?:SyntheticOptions; delayMs?:number; faultLevel?:number; fault?:'error'|'absent'; samples?:number;
  /**
   * Coletor da estatística do recorte (E5.6).
   *
   * Recebe as cargas das RAÍZES no caminho por onde elas já passam. A escolha
   * de ficar aqui, e não na cena, é o que garante custo zero: a raiz é baixada
   * para desenhar de qualquer jeito, e a estatística aproveita a mesma carga
   * antes de ela ser liberada para o cache.
   */
  coletor?:AmostraDeRaizes }
/** Adapta E2/E3 ao trabalho por tile, mantendo limites compartilhados com o bloco worker. */
export class TiledBackend {
  readonly samples:number;
  private readonly prefix:string;

  // CAMPOS EXPLÍCITOS, e não parameter properties.
  //
  // `constructor(readonly source: TileSource, ...)` é açúcar do TypeScript que
  // GERA código, e o modo de remoção de tipos do Node
  // (`--experimental-strip-types`) apaga anotações sem transformar nada — por
  // isso ele rejeita essa forma e o módulo inteiro deixa de carregar sob teste.
  //
  // O projeto já tinha batido nisto duas vezes: ver as notas em `src/pausa.ts`
  // e `src/forecastPlayer.ts`. E uma terceira em `bloco/cena.ts` derrubou
  // `test/bloco-rampa.mjs`, que não tem nada a ver com cenas — ele só importa
  // `rampaDoRecorte` do mesmo arquivo.
  //
  // Aqui o custo seria pior: E5 precisa testar bordas e troca de LOD, e esses
  // testes importam exatamente este módulo.
  readonly source:TileSource;
  readonly gpu:GPUResourceManager;
  readonly region:Bounds;
  readonly origin:Vec3;
  readonly options:TiledBackendOptions;

  // O EXAGERO NÃO ENTRA AQUI — nem como campo, nem na chave. (E5.2)
  //
  // Ele era parâmetro do construtor e componente do prefixo de cache, o que
  // fazia de cada valor do controle um conjunto de tiles diferente: mover o
  // deslizador descartava tudo que estava residente e rebaixava o recorte
  // inteiro. Como a malha agora sai em metros reais e o exagero é uniform de
  // vértice, o mesmo tile serve a qualquer altura.
  //
  // O prefixo virou `v2` porque a semântica de `z` mudou: um tile `v1` em
  // cache está multiplicado e apareceria com o exagero aplicado duas vezes.

  constructor(source:TileSource,gpu:GPUResourceManager,region:Bounds,origin:Vec3,
    options:TiledBackendOptions={}) {
    this.source=source;
    this.gpu=gpu;
    this.region=region;
    this.origin=origin;
    this.options=options;
    this.samples=options.samples??33;
    this.prefix=JSON.stringify(['tiled-mesh-v2',region.min,region.max,origin,this.samples,options.fault??'',options.faultLevel??-1]);
  }
  private registrarDoCache(tile:TerrainTile){
    const c=this.options.coletor;if(!c)return;
    const lease=cpuResources.acquire(tile.key) as Lease<TileResult>|null;
    // Sem carga no cache, NÃO registra: quem fecha a conta dessa raiz é
    // `carregarRaizes`, que busca de novo. Registrar `null` aqui deixava a
    // amostra e a máscara de mar com um buraco do tamanho da raiz -- a água
    // cortada em linha reta da captura de Cabo Frio (26/09).
    try{if(lease&&lease.value.kind==='data')c.registrar(tile.id,lease.value.payload);}
    finally{lease?.release();}
  }

  /**
   * AS RAÍZES DA ESTATÍSTICA, BUSCADAS POR CONTA PRÓPRIA. (26/09/2026)
   *
   * O coletor era alimentado só pelo caminho do DESENHO, e esse caminho não
   * garante que cada raiz passe com carga: acerto na GPU não traz carga, e uma
   * raiz que falhou por cota não tentava de novo para a estatística. Sobravam
   * duas saídas ruins -- esperar para sempre (piso padrão, rampa absoluta, sem
   * água) ou fechar com buraco (máscara pela metade). As duas apareceram.
   *
   * Aqui cada raiz é pedida pela MESMA chave do desenho -- o agendador junta os
   * dois pedidos num só, então não há download a mais -- e tenta de novo com
   * espera crescente. Só depois da última tentativa ela entra como ausente, e
   * a amostra sai marcada como parcial pelo próprio coletor (faltantes).
   */
  async carregarRaizes(raizes:readonly TerrainTile[],signal:AbortSignal,tentativas=4){
    const c=this.options.coletor;if(!c)return;
    await Promise.all(raizes.map(async tile=>{
      for(let k=0;k<tentativas;k++){
        if(signal.aborted||c.pronta)return;
        try{
          const r=await this.cargaDaRaiz(tile,signal);
          c.registrar(tile.id,r);return;
        }catch(erro){
          if(signal.aborted)return;
          if(k===tentativas-1){c.registrar(tile.id,null);return;}
          await delay(1000*3**k,signal).catch(()=>undefined);
        }
      }
    }));
  }
  private async cargaDaRaiz(tile:TerrainTile,signal:AbortSignal){
    const cached=cpuResources.acquire(tile.key) as Lease<TileResult>|null;
    if(cached){try{return cached.value.kind==='data'?cached.value.payload:null;}finally{cached.release();}}
    const lease=await this.pedirCarga(tile,1e6,signal,'').result;
    try{return lease.value.kind==='data'?lease.value.payload:null;}finally{lease.release();}
  }
  /** O pedido da carga (rede + decodificação), o mesmo do desenho e da estatística. */
  private pedirCarga(tile:TerrainTile,priority:number,signal:AbortSignal,vista:string){
    const pipeline=terrainPipeline();
    const cost=this.source.estimate(tile.id);
    return pipeline.tiles.request(tile.key,this.source.info.identity.dataset,cost.maxEncodedBytes+cost.decodedBytes+cost.temporaryBytesEstimate,
      priority,signal,async workerSignal=>{
        let response:TileResult;
        if(this.options.synthetic){response=(await pipeline.workers.run('synthetic',()=>({input:{coord:tile.id,options:this.options.synthetic!},transfer:[]}),workerSignal)).value;}
        else {
          const {z,x,y}=tile.id;
          const encoded=await acquireTile(urlDoTerreno(z,y,x),workerSignal,cost.maxEncodedBytes)
            .catch(error=>{if(workerSignal.aborted)throw abortError();throw new PipelineError(String(error),!(error instanceof TileSizeError));});
          if(encoded.status===404)return {kind:'absent',reason:'not-found'} as const;
          if(encoded.status<200||encoded.status>=300)throw new PipelineError(`HTTP ${encoded.status}`,encoded.status>=500||[408,429].includes(encoded.status));
          response=(await pipeline.workers.run('decode',()=>({input:{coord:tile.id,encoded},transfer:[encoded.bytes.buffer as ArrayBuffer]}),workerSignal)).value;
        }
        if(response.kind==='error')throw new PipelineError(response.message,response.retryable);
        if(response.kind==='cancelled')throw abortError();return response;
      },r=>r.kind==='data'?r.payload.bytes:0,vista);
  }
  key(tile:TerrainTile){return `${this.prefix}:${tile.key}`;}
  ready(tile:TerrainTile){return this.gpu.has(this.key(tile));}
  acquire(tile:TerrainTile){return this.gpu.acquire(this.key(tile));}
  drawable(asset:GPUAsset){return this.gpu.drawable(asset);}
  request(tile:TerrainTile,priority:number,signal:AbortSignal,vista=''):Ticket<GPUAsset|null> {
    let active:Pick<Ticket<unknown>,'setPriority'>|undefined;
    const pipeline=terrainPipeline();
    const result=(async():Promise<Lease<GPUAsset|null>>=>{
      signal.throwIfAborted();
      // ACERTO NA GPU NÃO TRAZ CARGA: a raiz entra na estatística se ainda
      // estiver no cache de CPU; se não, carregarRaizes a busca.
      const hit=this.acquire(tile);if(hit){this.registrarDoCache(tile);return hit;}
      let payloadLease:Lease<TileResult>|null=null;
      try {
        if(this.options.delayMs)await delay(this.options.delayMs,signal);
        if(tile.id.z>=(this.options.faultLevel??Infinity)&&tile.id.x%2===0){
          if(this.options.fault==='error')throw new PipelineError('Falha de filho simulada',true);
          if(this.options.fault==='absent')return {value:null,release(){}};
        }
        const cached=cpuResources.acquire(tile.key);
        if(cached)payloadLease=cached as Lease<TileResult>;
        else {
          const ticket=this.pedirCarga(tile,priority,signal,vista);
          active=ticket;payloadLease=await ticket.result;
          if(payloadLease.value.kind==='data'){
            try{const cached=cpuResources.admit(tile.key,payloadLease.value,payloadLease.value.payload.bytes) as Lease<TileResult>;payloadLease.release();payloadLease=cached;}
            catch(error){if(!(error instanceof BudgetError))throw error;}
          }
        }
        signal.throwIfAborted();const data=payloadLease.value;
        // Ausência declarada (404) é definitiva e fecha a raiz; falha não --
        // ver carregarRaizes.
        this.options.coletor?.registrar(tile.id,data.kind==='data'?data.payload:null);
        if(data.kind!=='data')return {value:null,release(){}};
        const stage=pipeline.stages.request(this.key(tile),'tiled-mesh',data.payload.bytes*2+this.samples**2*128+1024**2,
          priority,signal,async workerSignal=>{
            const p=data.payload;
            const prepared=await pipeline.workers.run('tileMesh',()=>{
              const payload={...p,heights:p.heights.slice(),valid:p.valid.slice()};
              const input={payload,coord:tile.id,region:this.region,origin:this.origin,samples:this.samples};
              return {input,transfer:transferBuffers(input)};
            },workerSignal);
            return prepared.value;
          },r=>transferBuffers(r).reduce((n,b)=>n+b.byteLength,0),vista);
        active=stage;const prepared=await stage.result;
        try{signal.throwIfAborted();if(!prepared.value.terrain.indice.length)return {value:null,release(){}};return await this.gpu.prepare(this.key(tile),prepared.value,signal);}
        finally{prepared.release();}
      }finally{payloadLease?.release();}
    })();
    return {result,setPriority(value){priority=value;active?.setPriority(value);},cancel(){/* O manager possui o AbortController. */}};
  }
}
