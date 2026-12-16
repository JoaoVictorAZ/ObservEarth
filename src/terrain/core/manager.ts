import type { FrameState, TerrainTile, TileSource } from './contracts.ts';
import { TerrainTree } from './tree.ts';
import { selectTerrain, visibleBounds, type Selection, type SelectionOptions, type TileState } from './selection.ts';
import type { Lease, Ticket } from '../pipeline/scheduler.ts';

export interface SelectionBackend<T> {
  ready(tile:TerrainTile):boolean; acquire(tile:TerrainTile):Lease<T>|null; drawable(resource:T):boolean;
  /**
   * `vista` identifica QUEM pede, para a cota justa do escalonador (E6.4).
   * Opcional: um backend que ignore continua correto, só perde a cota.
   */
  request(tile:TerrainTile,priority:number,signal:AbortSignal,vista?:string):Ticket<T|null>;
}
interface Pending<T> { controller:AbortController; ticket:Ticket<T|null>; ultimoPedido:number }

// -----------------------------------------------------------------------------
// CARENCIA ANTES DE ABORTAR UM PEDIDO EM VOO
// -----------------------------------------------------------------------------
// Relato de 25/09/2026: "o modelo 3D fica constantemente modificando e
// atualizando os tiles, deixando blocos sem definicao e inconstantes".
//
// Aqui estava a maior parte do desperdicio. Um pedido em voo era abortado por
// ter saido da selecao DAQUELE QUADRO -- e a selecao oscila, porque ela e
// realimentada (`previous` decide a histerese) e o orcamento de desenho a faz
// recuar e avancar. Medido com a CAMERA PARADA sobre Sao Paulo, em 26 s:
//
//     940 pedidos iniciados, 357 cancelados (38%), para um recorte que precisa
//     de ~28 tiles. O conjunto desenhado oscilava entre 2 e 28, com periodo de
//     ~2 s, e o nivel trocava ~2 vezes por segundo, indefinidamente.
//
// Cancelar um pedido em voo joga fora tudo o que ja se gastou nele -- rede,
// decodificacao, upload -- e o quadro seguinte costuma pedi-lo de volta.
//
// A CARENCIA sai da medicao: o ciclo de oscilacao e de ~2 s, entao 3 s cobre
// um ciclo inteiro com meia folga. Nao e espera cega: quando a fila aperta, a
// vaga e tomada de quem esta ha mais tempo sem ser pedido (ver update), de
// modo que trabalho util nunca fica atras de trabalho obsoleto.
const CARENCIA_MS = 3000;

// E A VAGA SO E TOMADA DE QUEM JA ESFRIOU. (25/09/2026, segunda passada)
//
// A primeira versao cedia a vaga para "o que esta ha mais tempo sem ser
// pedido", sem exigir quanto tempo. Como a selecao pede mais tiles do que cabe
// na fila, havia sempre trabalho novo esperando -- e a troca acontecia A CADA
// QUADRO. Medido com o recorte JA ASSENTADO e a camera parada: 76 pedidos
// iniciados e 53 cancelados por segundo, indefinidamente.
//
// O estrago nao era so gasto. Um ramo inteiro do recorte ficava preso no tile
// de nivel 9 -- um bloco gigante e borrado ao lado dos de nivel 13 -- porque
// os pedidos de nivel 10 e 11 dele eram cancelados antes de chegar, sempre.
// Era esta a queixa: "fica recarregando os tiles, impossivel de ver".
//
// Agora a vaga so sai de quem esta parado ha mais de metade da carencia. Se
// ninguem esfriou, espera-se o quadro seguinte -- que e o certo: a fila cheia
// de trabalho que esta chegando nao e um problema, e a definicao de ocupada.
const ESFRIAR_MS = CARENCIA_MS / 2;
/** Seleção e retenção transacional. O backend não escolhe a câmera nem descendentes. */
export class TerrainManager<T> {
  readonly tree:TerrainTree;
  private readonly held=new Map<string,Lease<T>>();
  private vista='';
  private readonly pending=new Map<string,Pending<T>>();
  private readonly outcomes=new Map<string,{state:'absent'|'failed';attempts:number;retryAt:number;message?:string}>();
  private previous:TerrainTile[]=[];
  private closed=false;
  private frame=0;
  private stats={started:0,cancelled:0,failed:0,absent:0,lateDiscarded:0,peakPending:0,peakDraw:0};
  selection:Selection|null=null;
  readonly source:TileSource;
  readonly backend:SelectionBackend<T>;
  readonly options:SelectionOptions & {maxPending:number;maxNodes:number};
  private readonly now:()=>number;
  constructor(source:TileSource,backend:SelectionBackend<T>,options:SelectionOptions & {maxPending:number;maxNodes:number},
    now:()=>number=()=>performance.now()) {this.source=source;this.backend=backend;this.options=options;this.now=now;this.tree=new TerrainTree(source,options.maxNodes);}
  private state=(tile:TerrainTile):TileState=>{
    const held=this.held.get(tile.key);if(held&&!this.backend.drawable(held.value)){held.release();this.held.delete(tile.key);}
    if(this.held.has(tile.key)||this.backend.ready(tile))return 'ready';
    if(this.pending.has(tile.key))return 'loading';
    const outcome=this.outcomes.get(tile.key);
    if(outcome?.state==='absent')return 'absent';
    if(outcome?.state==='failed'&&(outcome.attempts>=3||this.now()<outcome.retryAt))return 'failed';
    return 'missing';
  };
  update(views:readonly FrameState[]):readonly {tile:TerrainTile;resource:T}[] {
    if(this.closed)return [];
    this.frame++;
    // A vista que pede é a do quadro. Com mais de uma câmera ativa vale a
    // primeira: o pedido é o mesmo tile para todas, e a cota existe para
    // separar SUPERFÍCIES, não câmeras da mesma superfície.
    this.vista=views[0]?.viewId??'';
    const selection=selectTerrain(this.tree,views,this.state,this.previous,this.options);this.selection=selection;
    // Fixar todos os candidatos prontos antes de liberar pais ou iniciar nova admissão.
    for(const key of selection.hold){if(this.held.has(key))continue;const tile=this.tree.get(key);if(tile){const lease=this.backend.acquire(tile);if(lease)this.held.set(key,lease);}}
    const draw=selection.draw.filter(tile=>this.held.has(tile.key));
    for(const [key,lease] of this.held)if(!selection.hold.has(key)){lease.release();this.held.delete(key);}
    // A fence pode publicar no cache antes de a Promise entregar a lease neste frame.
    // Se a seleção já fixou o recurso pronto, deixar essa entrega concluir normalmente.
    // SAIR DA VISTA E MOTIVO; SAIR DA SELECAO DO QUADRO NAO E.
    //
    // O pedido de um tile que a camera deixou de enxergar morre na hora -- ele
    // nao vai voltar a ser util. Ja o que continua visivel mas ficou de fora
    // desta selecao costuma voltar no quadro seguinte, e e esse que ganha a
    // carencia.
    const agora=this.now();
    const naVista=(key:string)=>{const t=this.tree.get(key);return !!t&&views.some(v=>visibleBounds(t.bounds,v));};
    for(const [key,pending] of this.pending){
      if(selection.requests.has(key)||this.held.has(key)){pending.ultimoPedido=agora;continue;}
      if(!naVista(key)||agora-pending.ultimoPedido>CARENCIA_MS){
        pending.controller.abort();this.pending.delete(key);this.stats.cancelled++;
      }
    }
    for(const {tile,priority} of [...selection.requests.values()].sort((a,b)=>b.priority-a.priority)){
      const existing=this.pending.get(tile.key);if(existing){existing.ticket.setPriority(priority);continue;}
      if(this.pending.size>=this.options.maxPending){
        // A fila esta cheia e ha trabalho UTIL esperando: a vaga vem de quem
        // esta ha mais tempo sem ser pedido. Sem isto a carencia entupiria a
        // fila com pedidos obsoletos.
        const velho=[...this.pending.entries()]
          .filter(([k,p])=>!selection.requests.has(k)&&!this.held.has(k)&&agora-p.ultimoPedido>ESFRIAR_MS)
          .sort((x,y)=>x[1].ultimoPedido-y[1].ultimoPedido)[0];
        if(!velho)break;
        velho[1].controller.abort();this.pending.delete(velho[0]);this.stats.cancelled++;
      }
      const controller=new AbortController(),ticket=this.backend.request(tile,priority,controller.signal,this.vista),pending={controller,ticket,ultimoPedido:agora};
      this.pending.set(tile.key,pending);this.stats.started++;this.stats.peakPending=Math.max(this.stats.peakPending,this.pending.size);
      void ticket.result.then(lease=>{
        if(this.closed||controller.signal.aborted||this.pending.get(tile.key)!==pending){lease.release();this.stats.lateDiscarded++;return;}
        if(lease.value===null){lease.release();this.outcomes.set(tile.key,{state:'absent',attempts:0,retryAt:Infinity});this.stats.absent++;}
        else{this.held.get(tile.key)?.release();this.held.set(tile.key,lease as Lease<T>);this.outcomes.delete(tile.key);}
      },error=>{
        if(controller.signal.aborted||this.closed)return;
        const attempts=(this.outcomes.get(tile.key)?.attempts??0)+1;
        this.outcomes.set(tile.key,{state:'failed',attempts,retryAt:this.now()+1000*attempts,message:String(error)});this.stats.failed++;
      }).finally(()=>{if(this.pending.get(tile.key)===pending)this.pending.delete(tile.key);});
    }
    this.previous=draw;this.stats.peakDraw=Math.max(this.stats.peakDraw,draw.length);
    this.tree.protect([...new Set([...selection.hold,...this.pending.keys(),...draw.map(t=>t.key)])].filter(key=>this.tree.get(key)));
    this.tree.prune(Math.min(this.options.maxNodes,Math.max(this.tree.roots.length,64)));
    for(const key of this.outcomes.keys())if(!this.tree.get(key))this.outcomes.delete(key);
    return draw.map(tile=>({tile,resource:this.held.get(tile.key)!.value}));
  }
  // As últimas mensagens de falha, para o diagnóstico dizer POR QUE um tile não
  // veio. Sem isto a falha só aparecia como contador, e a causa ficava no Map.
  snapshot(){return {...this.stats,ultimasFalhas:[...this.outcomes.values()].filter(o=>o.state==='failed'&&o.message).slice(-5).map(o=>o.message!),
    frame:this.frame,pending:this.pending.size,held:this.held.size,draw:this.previous.length,
    nodes:this.tree.size,metadataBytesEstimate:this.tree.size*1024,outcomes:this.outcomes.size,
    selection:this.selection?{visited:this.selection.visited,culled:this.selection.culled,budgetStops:this.selection.budgetStops,
      unresolved:this.selection.unresolved,absent:this.selection.absent,complete:this.selection.complete,decisions:this.selection.decisions}:null};}
  dispose(){if(this.closed)return;this.closed=true;for(const p of this.pending.values())p.controller.abort();this.pending.clear();
    for(const lease of this.held.values())lease.release();this.held.clear();this.previous=[];this.outcomes.clear();this.tree.protect([]);this.tree.prune();}
}
