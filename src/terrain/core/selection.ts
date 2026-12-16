import type { Bounds, FrameState, TerrainTile } from './contracts.ts';
import { localBounds } from './spatial.ts';
import type { TerrainTree } from './tree.ts';

export function visibleBounds(bounds: Bounds, view: FrameState): boolean {
  if(bounds.min[0]>=bounds.max[0]||bounds.min[1]>=bounds.max[1])return false;
  const b = localBounds(bounds, view.origin, view.exaggeration);
  return view.frustumPlanes.every(([x,y,z,w]) => x*(x>=0?b.max[0]:b.min[0])+y*(y>=0?b.max[1]:b.min[1])+z*(z>=0?b.max[2]:b.min[2])+w >= 0);
}
export function projectedError(tile: TerrainTile, view: FrameState) {
  const b = localBounds(tile.bounds, view.origin, view.exaggeration);
  const distance = Math.hypot(...view.cameraPosition.map((c,i)=>Math.max(b.min[i]-c,0,c-b.max[i])));
  const pixelsPerMeter = view.projection.kind === 'orthographic'
    ? view.viewport[1]/Math.max(1e-9,view.projection.heightMeters)
    : view.viewport[1]/(2*Math.tan(view.projection.fovYRadians/2)*Math.max(distance,1e-6));
  return { distance, sse: tile.geometricError.meters*view.exaggeration*pixelsPerMeter,
    footprint: Math.max(b.max[0]-b.min[0],b.max[1]-b.min[1])*pixelsPerMeter };
}
export type TileState = 'missing'|'ready'|'absent'|'failed'|'loading';
export interface SelectionOptions {
  maxVisits:number; maxDraw:number; targetSSE:number; minFootprint:number;
  /**
   * HISTERESE DE REFINAMENTO, ≥ 1. (E5.4)
   *
   * O limiar de entrada e o de saída passam a ser diferentes: para COMEÇAR a
   * refinar um nó é preciso cruzar o alvo; para PARAR, é preciso cair abaixo do
   * alvo dividido por este fator. Sem a folga, um nó cujo critério oscila em
   * torno do limiar — e ele oscila, porque a câmera nunca fica exatamente
   * parada — troca de nível a cada quadro, descarta pedidos no meio e pisca.
   *
   * 1 desliga, e é o padrão: os testes de seleção que existiam antes da E5.4
   * medem o comportamento sem folga, e mudar o padrão mudaria o que eles
   * afirmam sem que ninguém tivesse decidido isso.
   */
  histerese?:number;
  /**
   * QUALIDADE TEMPORÁRIA, ≥ 1. (E5.4)
   *
   * Multiplica os dois limiares: acima de 1 exige mais para refinar, ou seja,
   * aceita menos detalhe. Quem mexe nisto é a cena, durante movimento de
   * câmera, e devolve a 1 gradualmente quando a interação cessa.
   *
   * O motivo não é desempenho de quadro: é que durante um deslocamento longo
   * quase todo tile pedido fica obsoleto antes de chegar, e pedir menos é pedir
   * melhor.
   */
  qualidade?:number;
  /**
   * NÍVEL MÍNIMO NA TELA, para o recorte não virar remendo. (23/09/2026)
   *
   * Sem isto, a seleção decide cada tile só pelo erro dele: a parte longe da
   * câmera fica no nível 10 e a perto no 12, lado a lado na mesma vista --
   * medido no recorte de São Paulo, três níveis simultâneos dentro do frustum
   * (10:3 11:2 12:8). O olho lê isso como defeito, e não como economia.
   *
   * Quem chama passa `zMaisFino - 1` do quadro anterior: um nível de diferença
   * é o que a saia cobre e o que não se percebe. Tile que não consegue refinar
   * (fonte no limite, orçamento estourado) continua como está -- este campo
   * pede, não obriga.
   */
  nivelMinimo?:number;
}
export interface Decision { key:string; level:number; sse:number; distance:number; reason:string; state:TileState }
export interface Selection {
  draw:TerrainTile[]; hold:Set<string>; requests:Map<string,{tile:TerrainTile;priority:number}>;
  decisions:Decision[]; visited:number; culled:number; budgetStops:number; unresolved:number; absent:number; complete:boolean;
}
/** O resultado de um ramo: o que desenhar, se já chegou tudo, e se cobre a área. */
interface Parte { draw:TerrainTile[]; complete:boolean; cobre:boolean }
/** Núcleo determinístico, sem renderer ou I/O. A publicação é um conjunto inteiro. */
export function selectTerrain(tree:TerrainTree, views:readonly FrameState[], state:(tile:TerrainTile)=>TileState,
  previous:readonly TerrainTile[], options:SelectionOptions):Selection {
  const out:Selection={draw:[],hold:new Set(),requests:new Map(),decisions:[],visited:0,culled:0,budgetStops:0,unresolved:0,absent:0,complete:true};
  let leaves=tree.roots.length;
  tree.protect(previous.map(t=>t.key).filter(key=>tree.get(key)));
  const seen=new Set<string>();
  const visible=(tile:TerrainTile)=>views.some(v=>visibleBounds(tile.bounds,v));
  const descendant=(child:TerrainTile,parent:TerrainTile)=>child.id.z>=parent.id.z&&
    Math.floor(child.id.x/2**(child.id.z-parent.id.z))===parent.id.x&&Math.floor(child.id.y/2**(child.id.z-parent.id.z))===parent.id.y;
  const request=(tile:TerrainTile,priority:number)=>{if(state(tile)==='missing'||state(tile)==='loading')out.requests.set(tile.key,{tile,priority});};
  // COBRE: este ramo tem o que desenhar em TODA a sua extensão?
  //
  // Distinta de `complete`, que pergunta "já chegou tudo o que se quer". Um
  // ramo pode cobrir a área inteira com tiles grossos (cobre, incompleto) ou
  // ter só um pedaço em detalhe e um buraco ao lado (não cobre). A diferença
  // decide se vale publicar o que existe ou recuar para o ancestral, e era o
  // que faltava -- ver o comentário em 'waiting-children'.
  // O QUE JÁ ESTÁ NA TELA TEM PREFERÊNCIA SOBRE O ANCESTRAL. (26/09/2026)
  //
  // Esta ordem estava invertida, e era o dente de serra: o ancestral pronto
  // era desenhado SOZINHO, jogando fora a cobertura fina que estava publicada.
  // Como refinar um nível sempre cria um buraco momentâneo (os filhos ainda
  // não chegaram), o conjunto desabava a CADA passo de refinamento e subia de
  // novo. Medido com 12 s sem tocar em nada, depois de mexer: a contagem
  // oscilava entre 2 e 35, com 29 mudanças em 47 amostras.
  //
  // A troca é segura por causa de uma invariante: `previous` é um conjunto que
  // COBRE a vista -- é o que foi publicado no quadro anterior. Então os
  // descendentes de um tile dentro de `previous` cobrem exatamente a área dele.
  // Só vale se TODOS continuarem prontos e visíveis; faltando um, a área teria
  // buraco e aí o ancestral é mesmo o certo.
  // `manter`: este recuo é por NÃO TER PODIDO refinar, e não por querer o
  // nível grosso. Nesse caso o que já está publicado tem preferência sobre o
  // ancestral -- e é o que tira o dente de serra. Quando a seleção de fato
  // quer o nível do tile (zoom para fora, pegada pequena), `manter` é falso e
  // o ancestral é o certo, senão o afastamento nunca soltaria os finos.
  const fallback=(tile:TerrainTile,manter=false):Parte=>{
    if(manter){
      // A invariante que torna isto seguro: `previous` cobre a vista, então os
      // descendentes dele dentro deste tile cobrem exatamente a área do tile.
      // Faltando um, a área teria buraco e o ancestral volta a ser o certo.
      const antigos=previous.filter(t=>descendant(t,tile)&&visible(t));
      if(antigos.length&&antigos.every(t=>state(t)==='ready')){
        for(const t of antigos)out.hold.add(t.key);
        const soOTile=antigos.length===1&&antigos[0].key===tile.key;
        return {draw:antigos,complete:soOTile,cobre:true};
      }
    }
    if(state(tile)==='ready'){out.hold.add(tile.key);return {draw:[tile],complete:true,cobre:true};}
    // Descendentes já apresentados são mantidos durante a aquisição do ancestral.
    const old=previous.filter(t=>descendant(t,tile)&&visible(t)&&state(t)==='ready');
    for(const t of old)out.hold.add(t.key);
    return {draw:old,complete:false,cobre:false};
  };
  // O CRITÉRIO DE DIVISÃO, num lugar só: o plano de orçamento e a visita
  // precisam responder igual, senão o plano reserva vaga para quem a visita
  // não vai dividir.
  const splitTest=(tile:TerrainTile)=>{
    const relevant=views.filter(v=>visibleBounds(tile.bounds,v));
    const measures=relevant.map(v=>projectedError(tile,v));
    const sse=Math.max(...measures.map(m=>m.sse)),footprint=Math.max(...measures.map(m=>m.footprint));
    const hasOld=previous.some(t=>t.key!==tile.key&&descendant(t,tile));
    const folga=hasOld?Math.max(1,options.histerese??1):1;
    const q=Math.max(1,options.qualidade??1);
    const alvoSSE=options.targetSSE/folga*q,alvoPixel=options.minFootprint/folga*q;
    const abaixoDoMinimo=tile.id.z<(options.nivelMinimo??0);
    const wantsSplit=!tile.terminal&&(abaixoDoMinimo||(sse>alvoSSE&&footprint>alvoPixel));
    return {relevant,measures,sse,footprint,hasOld,alvoPixel,abaixoDoMinimo,wantsSplit};
  };

  // O ORÇAMENTO DE DESENHO VAI PRIMEIRO PARA O QUE É GRANDE NA TELA. (26/09/2026)
  //
  // A visita é em profundidade, na ordem das raízes e dos filhos. Com o teto
  // `maxDraw` atingido -- e ele é atingido: 64 tiles na captura de Cabo Frio --
  // quem ganhava as vagas era o PRIMEIRO ramo visitado, não o mais próximo da
  // câmera. O canto noroeste refinava inteiro e o primeiro plano ficava grosso;
  // um giro pequeno mudava qual ramo chegava antes ao teto, e o recorte
  // inteiro trocava de nível: o "recarrega os tiles e buga tudo" do relato.
  //
  // Aqui as vagas são distribuídas por pegada em pixels, a maior primeiro,
  // antes da visita. A histerese entra na prioridade: quem já estava dividido
  // pesa `histerese` vezes mais, e um empate não troca de dono a cada quadro.
  // A visita só divide quem está no plano; o resto é 'draw-budget'.
  const planned=new Set<string>();
  {
    const heap:{tile:TerrainTile;score:number}[]=[];
    const push=(tile:TerrainTile)=>{
      if(!visible(tile)||tile.availability==='absent')return;
      const t=splitTest(tile);if(!t.wantsSplit)return;
      const score=t.abaixoDoMinimo?Infinity:t.footprint*(t.hasOld?Math.max(1,options.histerese??1):1);
      heap.push({tile,score});
    };
    let planLeaves=tree.roots.filter(visible).length,expansions=0;
    for(const root of tree.roots)push(root);
    while(heap.length&&expansions<options.maxVisits){
      let best=0;for(let i=1;i<heap.length;i++)if(heap[i].score>heap[best].score)best=i;
      const {tile}=heap.splice(best,1)[0];
      // O ÍNDICE É LIMITADO (maxNodes) e cada expansão pode despejar folhas
      // frias -- inclusive nós que este plano acabou de pôr na fila. Sem a
      // proteção abaixo, expandir um deles lançava "Pai não residente" e o
      // laço da cena morria (relato de 26/09, logo depois deste plano entrar).
      // Protege o que está em jogo; o que mesmo assim tiver saído, pula.
      tree.protect([...previous.map(t=>t.key),...planned,tile.key,...heap.map(h=>h.tile.key)].filter(key=>tree.get(key)));
      if(!tree.get(tile.key))continue;
      const expanded=tree.expand(tile.key);expansions++;
      if(expanded.kind!=='children')continue;
      const children=expanded.tiles.filter(visible);
      if(!children.length)continue;
      if(planLeaves+children.length-1>options.maxDraw)continue;
      planLeaves+=children.length-1;planned.add(tile.key);
      for(const c of children)push(c);
    }
  }

  // IRMÃOS À ESPERA DE VISITA. Visitar o primeiro filho expande o ramo dele,
  // e a expansão pode despejar do índice o irmão que ainda nem foi visitado --
  // depois, expandir o irmão lançava "Pai não residente". Com o plano de
  // orçamento expandindo mais nós, isso passou a acontecer no uso normal.
  const emEspera=new Set<string>();
  const protegerTudo=()=>tree.protect([...seen,...emEspera,...planned,...previous.map(t=>t.key)].filter(key=>tree.get(key)));
  const emOrdem=<T,>(tiles:readonly TerrainTile[],f:(t:TerrainTile)=>T):T[]=>{
    for(const t of tiles)emEspera.add(t.key);
    const r:T[]=[];
    for(const t of tiles){emEspera.delete(t.key);r.push(f(t));}
    return r;
  };
  const visit=(tile:TerrainTile):Parte=>{
    if(!visible(tile)){out.culled++;return {draw:[],complete:true,cobre:true};}
    if(out.visited>=options.maxVisits){out.budgetStops++;return fallback(tile,true);}
    out.visited++;seen.add(tile.key);
    protegerTudo();
    const status=state(tile);
    const {relevant,measures,sse,footprint,hasOld,alvoPixel,wantsSplit}=splitTest(tile);
    const distance=Math.min(...measures.map(m=>m.distance));
    const facing=Math.max(...relevant.map(v=>{
      if(!v.cameraDirection)return 0;
      const b=localBounds(tile.bounds,v.origin,v.exaggeration);
      const delta=b.min.map((c,i)=>(c+b.max[i])/2-v.cameraPosition[i]);
      return delta.reduce((sum,d,i)=>sum+d*v.cameraDirection![i],0)/Math.max(1,Math.hypot(...delta));
    }));
    const priority=1e9-tile.id.z*1e5+Math.min(sse,1e4)+facing*100-Math.log2(1+distance);
    const decision:Decision={key:tile.key,level:tile.id.z,sse:Math.min(sse,1e15),distance,reason:'sse',state:status};out.decisions.push(decision);
    if(status==='absent'||tile.availability==='absent'){out.absent++;decision.reason='source-absent';return {draw:[],complete:true,cobre:true};}
    // `hasOld` (em splitTest) é também a resposta a "este nó JÁ estava
    // refinado no quadro anterior?", e é sobre ela que a histerese decide.
    if(!wantsSplit){
      decision.reason=tile.terminal?'source-limit':footprint<=alvoPixel?'pixel-footprint':'sse';
      if(status==='ready')return fallback(tile);
      request(tile,priority);
      // Recuperar cobertura por ramo, sem presumir que descendentes de outra câmera cobrem a vista atual.
      if(hasOld&&tree.get(tile.key)){const children=tree.expand(tile.key);if(children.kind==='children'){
        const parts=emOrdem(children.tiles,cover);
        return {draw:parts.flatMap(p=>p.draw),complete:parts.every(p=>p.complete),cobre:parts.every(p=>p.cobre)};
      }}
      return fallback(tile);
    }
    if(status!=='ready'&&!hasOld){request(tile,priority);decision.reason='coverage-first';return fallback(tile,true);}
    // Rede de segurança: despejado apesar da proteção, recua em vez de lançar.
    if(!tree.get(tile.key)){out.budgetStops++;decision.reason='metadata-budget';return fallback(tile,true);}
    const expanded=tree.expand(tile.key);
    if(expanded.kind==='budget'){out.budgetStops++;decision.reason='metadata-budget';return fallback(tile,true);}
    const children=expanded.tiles.filter(visible);
    if(!children.length)return {draw:[],complete:true,cobre:true};
    if(!planned.has(tile.key)||leaves+children.length-1>options.maxDraw){out.budgetStops++;decision.reason='draw-budget';request(tile,priority);return fallback(tile,true);}
    leaves+=children.length-1;
    const parts=emOrdem(children,visit);
    if(parts.every(p=>p.complete)){decision.reason='children-ready';
      return {draw:parts.flatMap(p=>p.draw),complete:true,cobre:parts.every(p=>p.cobre)};}
    decision.reason='waiting-children';
    // RECUAR SÓ QUANDO HÁ BURACO DE VERDADE. (25/09/2026)
    //
    // Antes bastava um descendente qualquer não ter chegado para o ancestral
    // pronto ser desenhado SOZINHO -- jogando fora toda a cobertura fina que já
    // estava na tela. Medido com a câmera parada sobre São Paulo: ~60 pedidos
    // pendentes contra 8 em voo, então sempre havia um descendente faltando, e
    // o conjunto desenhado desabava de 20 tiles para 2 a cada ~2 s. Era isso
    // que se via como "o recorte fica trocando os tiles e perdendo definição".
    //
    // O que importa não é se falta algo, e sim se o que existe COBRE a área.
    // Cobrindo, publica-se o detalhe e continua-se pedindo o resto.
    if(status==='ready'&&!parts.every(p=>p.cobre))return fallback(tile,true);
    request(tile,priority);
    return {draw:parts.flatMap(p=>p.draw),complete:false,cobre:parts.every(p=>p.cobre)};
  };
  const cover=(tile:TerrainTile):Parte=>{
    if(!visible(tile)){out.culled++;return {draw:[],complete:true,cobre:true};}
    if(out.visited>=options.maxVisits)return fallback(tile);
    out.visited++;seen.add(tile.key);protegerTudo();
    if(state(tile)==='ready')return fallback(tile);
    if(state(tile)==='absent'||tile.availability==='absent'){out.absent++;return {draw:[],complete:true,cobre:true};}
    if(!previous.some(t=>descendant(t,tile)))return {draw:[],complete:false,cobre:false};
    if(!tree.get(tile.key))return fallback(tile);
    const expanded=tree.expand(tile.key);if(expanded.kind==='budget')return fallback(tile);
    const parts=emOrdem(expanded.tiles,cover);
    return {draw:parts.flatMap(p=>p.draw),complete:parts.every(p=>p.complete),cobre:parts.every(p=>p.cobre)};
  };
  for(const root of tree.roots){const part=visit(root);out.draw.push(...part.draw);if(!part.complete){out.complete=false;out.unresolved++;}}
  if(out.draw.length>options.maxDraw){
    // Transição atômica também na redução: aguardar ancestrais antes de gastar os slots liberados.
    out.draw=previous.filter(tile=>visible(tile)&&state(tile)==='ready');out.complete=false;out.budgetStops++;
  }
  for(const tile of out.draw)out.hold.add(tile.key);
  // tree.expand pode podar apenas folhas frias; conservar todos os nós consultados nesta seleção.
  tree.protect([...new Set([...seen,...out.hold,...out.requests.keys()])].filter(key=>tree.get(key)));
  return out;
}
