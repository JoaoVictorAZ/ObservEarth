import test from 'node:test';
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { SyntheticSource } from '../src/terrain/sources/synthetic.ts';
import { regionalSource } from '../src/terrain/sources/regional.ts';
import { TerrainTree } from '../src/terrain/core/tree.ts';
import { projectedError, visibleBounds, selectTerrain } from '../src/terrain/core/selection.ts';
import { TerrainManager } from '../src/terrain/core/manager.ts';
import { WORLD_METERS } from '../src/terrain/core/spatial.ts';
import { buildTileMesh } from '../src/terrain/pipeline/tileMesh.ts';

const source=new SyntheticSource({maxLevel:3});
const view=(extra={})=>({viewId:'test',frame:1,datasetGeneration:0,origin:[0,0,0],cameraPosition:[0,0,WORLD_METERS],viewport:[600,600],
  projection:{kind:'orthographic',heightMeters:WORLD_METERS},frustumPlanes:[],exaggeration:1,...extra});
const options={maxVisits:128,maxDraw:4,targetSSE:.0001,minFootprint:0};
const state=ready=>tile=>ready.has(tile.key)?'ready':'missing';
const fixture=()=>{const tree=new TerrainTree(source,100),root=tree.roots[0],children=tree.expand(root.key).tiles;return {tree,root,children};};
const area=tiles=>tiles.reduce((n,t)=>n+1/4**t.id.z,0);
function nonoverlap(tiles){for(const a of tiles)for(const b of tiles)if(a!==b&&b.id.z>=a.id.z){const scale=2**(b.id.z-a.id.z);assert.ok(Math.floor(b.id.x/scale)!==a.id.x||Math.floor(b.id.y/scale)!==a.id.y,'pai e filho sobrepostos');}}

test('SSE perspectiva usa distância ao volume, viewport físico e exagero',()=>{
  const tile={...source.describe({z:0,x:0,y:0}),bounds:{space:'EPSG:3857+height',min:[-1,-1,0],max:[1,1,0]},geometricError:{meters:2,kind:'measured'}};
  const actual=projectedError(tile,view({cameraPosition:[0,0,10],exaggeration:3,viewport:[800,600],projection:{kind:'perspective',fovYRadians:Math.PI/2}}));
  assert.ok(Math.abs(actual.sse-180)<1e-8);assert.equal(actual.distance,10);
});
test('SSE ortográfico não depende da distância; câmera interna não divide por zero',()=>{
  const tile=source.describe({z:0,x:0,y:0});
  assert.equal(projectedError(tile,view()).sse,projectedError(tile,view({cameraPosition:[0,0,1]})).sse);
  assert.ok(Number.isFinite(projectedError(tile,view({cameraPosition:[0,0,0],projection:{kind:'perspective',fovYRadians:1}})).sse));
});
test('frustum rejeita antes de pedidos e desenho; nenhuma vista não inicia trabalho',()=>{
  const {tree,root}=fixture(),ready=new Set([root.key]);
  const outside=view({frustumPlanes:[[1,0,0,-WORLD_METERS*2]]});
  assert.equal(visibleBounds(root.bounds,outside),false);
  const s=selectTerrain(tree,[outside],state(ready),[root],options);assert.equal(s.requests.size,0);assert.equal(s.draw.length,0);assert.equal(s.visited,0);
  assert.equal(selectTerrain(tree,[],state(ready),[root],options).draw.length,0);
});
test('cobertura vem antes dos descendentes quando a raiz está ausente',()=>{
  const {tree,root}=fixture();const s=selectTerrain(tree,[view()],state(new Set()),[],options);
  assert.deepEqual([...s.requests.keys()],[root.key]);assert.equal(s.complete,false);
});
test('pai permanece até todos os filhos visíveis prontos; troca não sobrepõe',()=>{
  const {tree,root,children}=fixture(),ready=new Set([root.key,...children.slice(0,3).map(t=>t.key)]);
  let s=selectTerrain(tree,[view()],state(ready),[root],options);assert.deepEqual(s.draw.map(t=>t.key),[root.key]);assert.equal(area(s.draw),1);
  ready.add(children[3].key);s=selectTerrain(tree,[view()],state(ready),[root],options);assert.equal(s.draw.length,4);assert.equal(area(s.draw),1);nonoverlap(s.draw);
});
test('falha de filho mantém cobertura do ancestral; NoData é registrado separadamente',()=>{
  const {tree,root,children}=fixture(),ready=new Set([root.key,...children.slice(0,3).map(t=>t.key)]);
  const failed=t=>t.key===children[3].key?'failed':state(ready)(t);
  const a=selectTerrain(tree,[view()],failed,[root],options);assert.equal(area(a.draw),1);assert.equal(a.draw[0].key,root.key);
  const absent=t=>t.key===children[3].key?'absent':state(ready)(t);
  const b=selectTerrain(tree,[view()],absent,[root],options);assert.equal(area(b.draw),.75);assert.equal(b.absent,1);assert.equal(b.complete,true);nonoverlap(b.draw);
});
test('filhos fora da câmera não bloqueiam refinamento; união das vistas é considerada',()=>{
  const {tree,root,children}=fixture(),right=children.filter(t=>t.id.x===1),ready=new Set([root.key,...right.map(t=>t.key)]);
  const east=view({frustumPlanes:[[1,0,0,-1]]});
  const s=selectTerrain(tree,[east],state(ready),[root],options);assert.equal(s.draw.length,2);assert.ok(s.draw.every(t=>t.id.x===1));
  const all=selectTerrain(tree,[east,view({frustumPlanes:[[-1,0,0,-1]]})],state(ready),[root],options);
  assert.equal(all.draw[0].key,root.key);assert.equal(all.requests.size,2);
});
test('zoom out sem pai residente preserva descendentes e solicita ancestral',()=>{
  const {tree,root,children}=fixture(),ready=new Set(children.map(t=>t.key));
  const coarse={...options,targetSSE:1e9};let s=selectTerrain(tree,[view()],state(ready),children,coarse);
  assert.equal(s.draw.length,4);assert.equal(area(s.draw),1);assert.ok(s.requests.has(root.key));nonoverlap(s.draw);
  ready.add(root.key);s=selectTerrain(tree,[view()],state(ready),children,coarse);assert.deepEqual(s.draw.map(t=>t.key),[root.key]);
});
test('budget de visitas e folhas impede expansão sem limite',()=>{
  const {tree,root,children}=fixture(),ready=new Set([root.key,...children.map(t=>t.key)]);
  const s=selectTerrain(tree,[view()],state(ready),[root],{...options,maxVisits:1,maxDraw:1});
  assert.ok(s.visited<=1);assert.equal(s.draw.length,1);assert.ok(s.budgetStops>0);
});
test('raízes regionais e antimeridiano permanecem limitados e contínuos',()=>{
  const regional=regionalSource(source,{west:179,south:-1,east:181,north:1});assert.ok(regional.roots().length<=4);
  const tiles=regional.roots().map(c=>regional.describe(c));assert.equal(new Set(tiles.map(t=>t.key)).size,tiles.length);
  assert.ok(tiles.every(t=>t.bounds.min[0]>=regional.region.min[0]&&t.bounds.max[0]<=regional.region.max[0]));
  const wide=regionalSource(source,{west:-80,south:-80,east:80,north:80});assert.ok(wide.roots().length<=4);
  assert.throws(()=>regionalSource(source,{west:-170,south:-80,east:170,north:80}),/180°/);
});
test('mesh por tile recorta XY, interpola metros SEM exagero e mantém normais voltadas para cima',async()=>{
  const s=new SyntheticSource({maxLevel:0,tileSize:8,amplitude:0}),coord={z:0,x:0,y:0},data=await s.read(coord,new AbortController().signal);
  data.payload.heights.fill(100);
  const region={space:'EPSG:3857+height',min:[-200,-100,-32768],max:[300,400,32768]};
  const mesh=buildTileMesh({payload:data.payload,coord,region,origin:[50,150,0],samples:5});
  // 25 do terreno + 4 lados × (tira de base + tira de topo de parede). Este
  // tile é recortado pela região nos QUATRO lados: nenhuma saia de LOD, porque
  // não há vizinho, e PAREDE em toda a volta -- que é o bloco visto de fora.
  assert.equal(mesh.terrain.vertices,65);
  assert.equal(mesh.terrain.triangulos,32+32,'terreno mais as quatro paredes');
  assert.equal(mesh.skirt.triangulos,0,'cortina de LOD pendurada na borda do recorte');
  assert.equal(mesh.wall.triangulos,32,'a borda do recorte devia virar parede');
  assert.ok(mesh.terrain.altitude.every(h=>h===100));
  for(let i=0;i<25;i++){assert.ok(Math.abs(mesh.terrain.posicao[i*3])<=250);assert.equal(mesh.terrain.posicao[i*3+2],100);assert.equal(mesh.normals[i*3+2],1);}
});
test('amostras NoData não participam de triângulos',async()=>{
  const s=new SyntheticSource({maxLevel:0,tileSize:8}),coord={z:0,x:0,y:0},data=await s.read(coord,new AbortController().signal);
  data.payload.valid.fill(0);data.payload.heights.fill(NaN);
  const mesh=buildTileMesh({payload:data.payload,coord,region:s.describe(coord).bounds,origin:[0,0,0],samples:5});
  assert.equal(mesh.terrain.indice.length,0);assert.ok(mesh.terrain.posicao.every(Number.isFinite));
});
class FakeBackend {
  cache=new Map();pending=new Map();refs=0;released=0;priorities=[];
  ready(t){return this.cache.has(t.key);}drawable(r){return this.cache.has(r.key);}
  lease(resource){this.refs++;let freed=false;return {value:resource,release:()=>{if(!freed){freed=true;this.refs--;this.released++;}}};}
  acquire(t){const r=this.cache.get(t.key);return r?this.lease(r):null;}
  request(t,priority,signal){let resolve;const result=new Promise(r=>resolve=r);this.pending.set(t.key,{resolve,signal});this.priorities.push(priority);return {result,setPriority:p=>this.priorities.push(p),cancel(){}};}
  finish(key){const p=this.pending.get(key),r={key};this.cache.set(key,r);p.resolve(this.lease(r));this.pending.delete(key);}
}
const flush=async()=>{await Promise.resolve();await Promise.resolve();await Promise.resolve();};
test('manager não cancela recurso publicado pela fence antes da entrega da Promise',async()=>{
  const b=new FakeBackend(),m=new TerrainManager(source,b,{...options,maxNodes:100,maxPending:2,targetSSE:1e9});
  m.update([view()]);const key=[...b.pending.keys()][0],pending=b.pending.get(key);
  b.cache.set(key,{key});m.update([view()]);
  assert.equal(m.snapshot().draw,1);assert.equal(pending.signal.aborted,false);
  b.finish(key);await flush();assert.equal(m.snapshot().cancelled,0);assert.equal(m.snapshot().lateDiscarded,0);
  assert.equal(b.refs,1);m.dispose();assert.equal(b.refs,0);
});
test('manager cancela pedidos fora de vista e descarta resposta tardia',async()=>{
  const b=new FakeBackend(),m=new TerrainManager(source,b,{...options,maxNodes:100,maxPending:2});m.update([view()]);
  const key=[...b.pending.keys()][0];m.update([]);assert.equal(b.pending.get(key).signal.aborted,true);
  b.finish(key);await flush();assert.equal(b.refs,0);assert.equal(m.snapshot().lateDiscarded,1);m.dispose();
});
test('manager limita pedidos, atualiza prioridade e libera referências ao encerrar',async()=>{
  const b=new FakeBackend(),m=new TerrainManager(source,b,{...options,maxNodes:100,maxPending:2});m.update([view()]);
  b.finish([...b.pending.keys()][0]);await flush();m.update([view()]);m.update([view()]);
  assert.equal(m.snapshot().draw,1);assert.ok(m.snapshot().pending<=2);assert.ok(b.priorities.length>3);
  m.dispose();for(const key of [...b.pending.keys()])b.finish(key);await flush();assert.equal(b.refs,0);assert.equal(m.snapshot().held,0);
});

// -----------------------------------------------------------------------------
// O QUE DECIDE RECUAR: BURACO, E NÃO "FALTA ALGO". (25/09/2026)
// -----------------------------------------------------------------------------
// Relato: "o modelo 3D fica constantemente modificando e atualizando os tiles,
// deixando blocos sem definição e inconstantes". Antes bastava um descendente
// qualquer não ter chegado para o ancestral pronto ser desenhado SOZINHO,
// jogando fora toda a cobertura fina já publicada. Medido no navegador, com a
// câmera PARADA sobre São Paulo: sempre havia um pedido pendente (≈60 contra 8
// em voo), e o conjunto desenhado desabava de 20 tiles para 2 a cada ~2 s.
const fundo={maxVisits:512,maxDraw:32,targetSSE:.0001,minFootprint:0};

test('cobertura fina é publicada mesmo incompleta, se não houver buraco',()=>{
  const {tree,root,children}=fixture();
  // Raiz e os quatro filhos prontos; os netos, nenhum. Cada filho recua para
  // si mesmo -- cobre a própria área -- e a raiz deve publicar os quatro.
  const pronto=new Set([root.key,...children.map(c=>c.key)]);
  const s=selectTerrain(tree,[view()],state(pronto),[],fundo);
  assert.equal(s.draw.length,4,'a raiz voltou a engolir os filhos prontos');
  assert.deepEqual(s.draw.map(t=>t.id.z).sort(),[1,1,1,1]);
  // O detalhe continua sendo pedido: publicar o que cobre não encerra a busca.
  assert.ok(s.requests.size>0,'parou de pedir o detalhe que falta');
  nonoverlap(s.draw);
});

test('com BURACO de verdade, recua para o ancestral e cobre a área',()=>{
  const {tree,root,children}=fixture();
  // Um dos filhos não chegou e não tem nada anterior para mostrar: a área dele
  // ficaria vazia. Aí a raiz inteira é o certo, mesmo perdendo detalhe.
  const pronto=new Set([root.key,...children.slice(1).map(c=>c.key)]);
  const s=selectTerrain(tree,[view()],state(pronto),[],fundo);
  assert.deepEqual(s.draw.map(t=>t.key),[root.key],'desenhou com buraco');
});

test('o ancestral só some quando os filhos cobrem: a área desenhada não encolhe',()=>{
  const {tree,root,children}=fixture();
  const semBuraco=selectTerrain(tree,[view()],state(new Set([root.key,...children.map(c=>c.key)])),[],fundo);
  const comBuraco=selectTerrain(tree,[view()],state(new Set([root.key,...children.slice(1).map(c=>c.key)])),[],fundo);
  assert.ok(Math.abs(area(semBuraco.draw)-area(comBuraco.draw))<1e-12,
    'os dois casos têm que cobrir a mesma área do planeta');
});

test('a carência cobre o ciclo medido de oscilação, e sair da vista não espera',()=>{
  // Duas regras, e a distinção entre elas é o conserto: sair da VISTA é motivo
  // (o teste 'manager cancela pedidos fora de vista' acima exige o aborto
  // imediato); sair da SELEÇÃO do quadro não é, porque a seleção oscila.
  // Medido no navegador com a câmera parada: ciclo de ~2 s, 940 pedidos
  // iniciados e 357 cancelados em 26 s antes da carência; 327 e 99 depois.
  const src=readFileSync(new URL('../src/terrain/core/manager.ts',import.meta.url),'utf8');
  const ms=Number(/const CARENCIA_MS\s*=\s*(\d+)/.exec(src)?.[1]);
  assert.ok(ms>=2000,`carência de ${ms} ms não cobre o ciclo de 2 s medido`);
  assert.ok(ms<=10000,'carência longa demais vira fila entupida de pedido obsoleto');
  // E A VAGA SÓ SAI DE QUEM ESFRIOU. A primeira versão cedia a vaga a "quem
  // está há mais tempo sem ser pedido" sem exigir QUANTO tempo -- e como a
  // seleção pede mais do que cabe na fila, a troca acontecia a cada quadro.
  // Medido com o recorte JÁ ASSENTADO e a câmera parada: 76 pedidos iniciados
  // e 53 cancelados por segundo, para sempre, e um ramo inteiro preso no tile
  // de nível 9 porque os pedidos dele morriam antes de chegar. Depois: zero e
  // zero, com o conjunto congelado em 64 tiles.
  const esfriar=Number(/const ESFRIAR_MS\s*=\s*CARENCIA_MS\s*\/\s*(\d+)/.exec(src)?.[1]);
  assert.ok(esfriar>=2, 'a vaga voltou a ser tomada de pedido quente');
  assert.ok(/agora-p\.ultimoPedido>ESFRIAR_MS/.test(src),
    'o limiar de esfriamento saiu do filtro de vítimas');
  assert.ok(/ultimoPedido-y\[1\]\.ultimoPedido/.test(src),
    'a vítima deixou de ser a mais fria de todas');
  assert.ok(/!naVista\(key\)\|\|agora-pending\.ultimoPedido>CARENCIA_MS/.test(src),
    'fora de vista voltou a esperar a carência');
});

test('orçamento de desenho vai para o que é grande na tela, não para o primeiro ramo visitado (26/09/2026)',()=>{
  // Com o teto no limite, a visita em profundidade dava as vagas ao primeiro
  // filho da raiz -- o canto noroeste --, e não ao que estava perto da câmera.
  const {tree,root,children}=fixture();
  const ready=new Set([root.key,...children.map(t=>t.key)]);
  for(const c of children)for(const g of tree.expand(c.key).tiles)ready.add(g.key);
  const centro=t=>[(t.bounds.min[0]+t.bounds.max[0])/2,(t.bounds.min[1]+t.bounds.max[1])/2];
  // O ÚLTIMO filho na ordem de visita, com a câmera baixa sobre ele.
  const alvo=children[children.length-1],[cx,cy]=centro(alvo);
  const perto=view({cameraPosition:[cx,cy,WORLD_METERS*0.05],projection:{kind:'perspective',fovYRadians:1.2}});
  const s=selectTerrain(tree,[perto],state(ready),[root,...children],{...options,maxDraw:7});
  const finos=s.draw.filter(t=>t.id.z===2);
  assert.equal(finos.length,4,'uma divisão cabe no orçamento');
  const dentro=t=>Math.floor(t.id.x/2)===alvo.id.x&&Math.floor(t.id.y/2)===alvo.id.y;
  assert.ok(finos.every(dentro),'a divisão tem que ser a do quadrante sob a câmera');
  assert.equal(area(s.draw),1);nonoverlap(s.draw);
});

test('o plano de orçamento não expande nó despejado do índice: "Pai não residente" (26/09/2026)',()=>{
  // Índice apertado: cada expansão do plano despeja folhas frias, inclusive as
  // que ele mesmo pôs na fila. Antes da proteção isto lançava e matava o laço.
  const src=new SyntheticSource({maxLevel:6});
  const tree=new TerrainTree(src,24);
  const root=tree.roots[0];
  const perto=view({cameraPosition:[WORLD_METERS*0.1,-WORLD_METERS*0.1,WORLD_METERS*0.02],projection:{kind:'perspective',fovYRadians:1.2}});
  for(let q=0;q<6;q++){
    const s=selectTerrain(tree,[perto],()=> 'ready',[root],{...options,maxDraw:40,maxVisits:200});
    assert.ok(s.draw.length>0);
  }
});
