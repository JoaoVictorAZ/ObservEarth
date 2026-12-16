import assert from 'node:assert/strict';
import { build } from 'esbuild';
import fs from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
const dir=path.resolve('node_modules/.cache/terrain-store'); await fs.mkdir(dir,{recursive:true});
const output=path.join(dir,'store.mjs');
await build({entryPoints:['src/store/blocoStore.ts'],outfile:output,bundle:true,format:'esm',platform:'node',packages:'external',plugins:[{
  name:'controlled-relief',setup(b){b.onResolve({filter:/bloco\/relevo\.ts$/},()=>({path:'relief',namespace:'controlled'}));
  b.onLoad({filter:/.*/,namespace:'controlled'},()=>({loader:'js',resolveDir:process.cwd(),contents:`
    export { caixaEmVolta, temCoberturaDeRelevo } from ${JSON.stringify(path.resolve('src/bloco/relevoCalculo.ts'))};
    export function montarRelevo(caixa,quality,signal){return new Promise((resolve,reject)=>globalThis.terrainPending.push({caixa,quality,signal,resolve,reject}));}
  `}));}
}]});
// A CARGA DA GRADE é a rota de volta (?terrainPath=worker) desde que os tiles
// viraram o padrão (E8.3): por tiles o store não baixa grade nenhuma. Este
// teste exercita a grade, então declara o caminho antes de importar o store.
globalThis.location={search:'?terrainPath=worker'};
globalThis.terrainPending=[]; const {useBlocoStore:store}=await import(pathToFileURL(output).href);
const pending=globalThis.terrainPending, tick=()=>new Promise(r=>setTimeout(r,0));
const state=()=>store.getState();
const start=async(lat,lng)=>{state().abrir(lat,lng);const p=state().carregar();await tick();return {promise:p};};
const a=await start(-3,-60), duplicate=state().carregar();await tick();assert.equal(pending.length,1);
const b=await start(28,87), freshA=await start(-3,-60);assert.equal(pending.length,3);assert.ok(pending[0].signal.aborted);assert.ok(pending[1].signal.aborted);
pending[2].resolve({tiles:1,id:'new A'});pending[0].resolve({tiles:1,id:'old A'});pending[1].reject(Error('old B'));
await Promise.all([a.promise,b.promise,freshA.promise,duplicate]);assert.equal(state().relevo.id,'new A');assert.equal(state().erro,null);
state().fechar();state().abrir(-3,-60);await state().carregar();assert.equal(pending.length,3);
state().setQualidade('detalhe');const quality=state().carregar();await tick();assert.equal(pending[3].quality,'detalhe');
state().fechar();pending[3].resolve({tiles:1,id:'closed'});await quality;assert.equal(state().relevo.id,'new A');assert.equal(state().carregando,false);
state().abrir(-3,-60);const before=state().carregar();await tick();state().setLadoKm(120);const after=state().carregar();await tick();
assert.ok(pending[4].signal.aborted);pending[4].reject(Error('old size'));pending[5].resolve({tiles:1,id:'120km'});await Promise.all([before,after]);assert.equal(state().relevo.id,'120km');
state().abrir(90,0);await state().carregar();assert.match(state().erro,/Web Mercator/);assert.equal(pending.length,6);state().fechar();
console.log('PASS store: A→B→A, dedup, reopen, quality, close, size, invalid latitude (7 scenarios)');
