import { BlocoCena } from '../bloco/cena.ts';
import { useBlocoStore } from '../store/blocoStore.ts';
import { caixaEmVolta, type Qualidade } from '../bloco/relevo.ts';
import { TERRAIN_SCENARIOS } from './terrainScenarios.ts';
import { terrainPipeline } from '../terrain/pipeline/service.ts';
import { TerrainWorkerPool } from '../terrain/pipeline/workerPool.ts';
import { acquireTile } from '../terrain/sources/browserIO.ts';
import { terrainMetrics, TERRAIN_CONFIG } from './terrainMetrics.ts';
declare const __TERRAIN_BUILD_ID__: string;
const byId = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const state = () => useBlocoStore.getState();
const status = byId('status'), result = byId('result'), scenario = byId<HTMLSelectElement>('scenario'), quality = byId<HTMLSelectElement>('quality');
for (const [i,s] of TERRAIN_SCENARIOS.entries()) scenario.add(new Option(s.label,String(i)));
terrainMetrics.enabled = true;
const scene = new BlocoCena(byId('scene'));
scene.redimensionar();
new ResizeObserver(() => scene.redimensionar()).observe(byId('scene'));
let busy=false, pulses=0, clicks=0, report: Record<string,unknown> | null=null;
let frames=0, lastFrame=performance.now(), maxFrameGap=0;
const frame = (now:number) => { frames++; maxFrameGap=Math.max(maxFrameGap,now-lastFrame); lastFrame=now; requestAnimationFrame(frame); }; requestAnimationFrame(frame);
const sleep = (ms:number) => new Promise<void>(r=>setTimeout(r,ms));
const check = (condition:unknown,message:string) => { if(!condition) throw new Error(message); };
async function hash(view:ArrayBufferView) { const copy=new Uint8Array(view.buffer,view.byteOffset,view.byteLength).slice();return [...new Uint8Array(await crypto.subtle.digest('SHA-256',copy))].map(v=>v.toString(16).padStart(2,'0')).join(''); }
setInterval(()=>{
  pulses++;
  byId('queues').textContent=JSON.stringify({path:TERRAIN_CONFIG.active,heartbeat:pulses,...(TERRAIN_CONFIG.active==='worker'?terrainPipeline().snapshot():{})},null,2);
},250);
byId('interact').onclick=()=>{clicks++;byId('interact').textContent=`Testar interação: ${clicks}`;};
useBlocoStore.subscribe((next,previous)=>{if(next.relevo!==previous.relevo) scene.definirRelevo(next.relevo);if(!next.aberto)scene.definirRelevo(null);});
scene.onPreparation=(loading,error)=>{status.textContent=error??(loading?'Preparando geometria…':'Terreno pronto para interação.');};
async function load(index:number,q:Qualidade='medio') {
  const s=TERRAIN_SCENARIOS[index];state().setQualidade(q);state().abrir(s.lat,s.lng);await state().carregar();
  check(!state().erro,state().erro??'Erro de terreno');check(state().relevo?.tiles,'Nenhum tile respondeu');await scene.aguardarPronto();return state().relevo!;
}
byId('show').onclick=()=>{if(busy)return;void load(Number(scenario.value),quality.value as Qualidade).catch(e=>{status.textContent=String(e);});};
byId('close').onclick=()=>{state().fechar();status.textContent='Terreno fechado; solicitações da vista canceladas.';};
byId('export').onclick=()=>{if(!report)return;const url=URL.createObjectURL(new Blob([JSON.stringify(report,null,2)],{type:'application/json'}));const a=document.createElement('a');a.href=url;a.download='terrain-etapa2.json';a.click();URL.revokeObjectURL(url);};
byId('run').onclick=async()=>{
  if(busy)return;busy=true;(byId('run') as HTMLButtonElement).disabled=true;
  report={startedAt:new Date().toISOString(),build:__TERRAIN_BUILD_ID__,userAgent:navigator.userAgent,path:TERRAIN_CONFIG.active,visible:document.visibilityState};
  const checks:Record<string,unknown>[]=[], results:Record<string,unknown>[]=[], errors:string[]=[];
  const initialPulses=pulses, initialFrames=frames;maxFrameGap=0;
  try {
    if(TERRAIN_CONFIG.active==='worker'){
      const pipeline=terrainPipeline();
      // Respostas de rede reais; alterações de estado cancelam gerações anteriores.
      const a=TERRAIN_SCENARIOS[0],b=TERRAIN_SCENARIOS[1];state().fechar();state().setQualidade('detalhe');
      state().abrir(a.lat,a.lng);const oldA=state().carregar();await sleep(10);
      state().abrir(b.lat,b.lng);const oldB=state().carregar();await sleep(10);
      state().abrir(a.lat,a.lng);const newA=state().carregar();await Promise.all([oldA,oldB,newA]);await scene.aguardarPronto();
      check(state().relevo?.tiles && state().chave.startsWith('-3.0000|-60.0000'), 'A→B→A publicou região incorreta');checks.push({name:'A→B→A',passed:true});
      state().abrir(b.lat,b.lng);const closing=state().carregar();await sleep(5);state().fechar();await closing;await sleep(30);
      check(!state().carregando&&!state().relevo,'Fechamento publicou resultado');checks.push({name:'close',passed:true});
      const cx=caixaEmVolta(a.lat,a.lng,60), before=pipeline.snapshot().tiles.deduplicated;
      const [one,two]=await Promise.all([pipeline.relief(cx,'medio',new AbortController().signal),pipeline.relief(cx,'medio',new AbortController().signal)]);
      check(one.tiles>0&&two.tiles>0&&(pipeline.snapshot().tiles.deduplicated>before||pipeline.snapshot().cpu.hits>0),'Reutilização não exercitada');one.residency?.release();two.residency?.release();checks.push({name:'shared-deduplication-or-cache',passed:true,deduplicated:pipeline.snapshot().tiles.deduplicated-before});
      const encoded=await acquireTile('/api/terrain/0/0/0',new AbortController().signal,1024**2);check(encoded.status===200,'Tile de teste indisponível');
      const pool=new TerrainWorkerPool(()=>new Worker(new URL('../terrain/pipeline/terrain.worker.ts',import.meta.url),{type:'module'}),{size:1});
      try {const controller=new AbortController();const decoding=pool.run('decode',()=>({input:{coord:{z:0,x:0,y:0},encoded},transfer:[encoded.bytes.buffer as ArrayBuffer]}),controller.signal);
        check(encoded.bytes.byteLength===0,'Buffer não transferido');controller.abort();let aborted=false;try{await decoding;}catch(e){aborted=e instanceof Error&&e.name==='AbortError';}
        check(aborted&&pool.snapshot().terminated===1,'Decode não foi cancelado');checks.push({name:'cancel-dispatched-decode',passed:true,terminated:pool.snapshot().terminated});
      }finally{pool.dispose();}
    }
    for(const [i,s] of TERRAIN_SCENARIOS.entries()){
      status.textContent=`Verificando ${s.label}…`;const start=performance.now(), before=frames;
      const r=await load(i,'detalhe');await sleep(300);
      results.push({scenario:s.id,quality:'detalhe',tiles:r.tiles,failedTiles:r.tilesFalhos,tileCap:r.tetoDeTiles,nx:r.campo.nx,ny:r.campo.ny,min:r.minimo,max:r.maximo,p2:r.p2,p98:r.p98,removedSpikes:r.picosRemovidos,validSamples:r.campo.valido?.reduce((sum,v)=>sum+v,0),gridHash:await hash(r.campo.valores as Float32Array),maskHash:await hash(r.campo.valido!),elapsedMs:performance.now()-start,framesDuringLoad:frames-before});
      check(r.tiles>0&&r.tilesFalhos===0&&!r.tetoDeTiles,'Falha de aquisição ou teto de tiles');
    }
    const snap=TERRAIN_CONFIG.active==='worker'?terrainPipeline().snapshot():null;
    if(snap){check(snap.tiles.active===0&&snap.tiles.queued===0&&snap.tiles.reservedBytes===0&&snap.stages.active===0&&snap.stages.queued===0&&snap.stages.reservedBytes===0&&snap.workers.active===0&&snap.workers.queued===0,'Recursos em trânsito não liberados');
      check(snap.tiles.peakActive<=6&&snap.tiles.peakQueued<=64&&snap.workers.peakActive<=2&&snap.workers.peakQueued<=8&&snap.stages.peakBytes<=384*1024**2,'Limites excedidos');}
    report.passed=true;report.pipeline=snap;status.textContent='Verificação concluída. Arraste o terreno ou escolha outra região.';
  }catch(error){errors.push(String(error));report.passed=false;status.textContent=`Falha: ${error}`;}
  finally{Object.assign(report,{checks,results,errors,heartbeatPulses:pulses-initialPulses,frames:frames-initialFrames,maxFrameGapMs:maxFrameGap,clicks,metrics:terrainMetrics.snapshot(),finishedAt:new Date().toISOString(),scope:'Smoke test funcional; seis recortes em detalhe. Não substitui benchmark E0 3×60 s nem mede RAM/VRAM total.'});
    try{const saved=await fetch('/__terrain-pipeline/report',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(report)});if(!saved.ok)throw new Error(`HTTP ${saved.status}`);report.saved=await saved.json();}catch(e){report.saveError=String(e);}
    result.textContent=JSON.stringify(report,null,2);busy=false;(byId('run') as HTMLButtonElement).disabled=false;}
};
