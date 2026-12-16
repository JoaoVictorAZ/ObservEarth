import { TiledScene, type TiledSceneOptions } from '../terrain/adapters/tiledScene.ts';
import { TERRAIN_SCENARIOS } from './terrainScenarios.ts';
import { caixaEmVolta } from '../bloco/relevoCalculo.ts';
import { cpuResources, LOW_MEMORY, RESOURCE_LIMITS } from '../terrain/resources/memory.ts';
import { terrainPipeline } from '../terrain/pipeline/service.ts';
import { terrainMetrics } from './terrainMetrics.ts';
declare const __TERRAIN_BUILD_ID__:string;
terrainMetrics.enabled=true;
const el=(id:string)=>document.getElementById(id)!;
const value=(id:string)=>(el(id) as HTMLSelectElement).value;
const pause=(ms:number)=>new Promise<void>(resolve=>setTimeout(resolve,ms));
const check=(condition:unknown,message:string)=>{if(!condition)throw new Error(message);};
function config(index:number,source:'terrarium'|'synthetic'='terrarium',fault='normal'):TiledSceneOptions {
  const s=TERRAIN_SCENARIOS[index],cx=caixaEmVolta(s.lat,s.lng,s.ladoKm);
  return {extent:{west:cx.lngOeste,east:cx.lngLeste,south:cx.latSul,north:cx.latNorte},source,exaggeration:8,
    delayMs:fault==='normal'?0:120,fault:fault==='error'||fault==='absent'?fault:undefined};
}
let scene=new TiledScene(el('scene'),config(1));new ResizeObserver(()=>scene.resize()).observe(el('scene'));
let report:Record<string,unknown>|null=null,busy=false,monitorError:string|null=null;
let peakDraw=0,peakVisits=0,frames=0;
function observe(){const s=scene.snapshot();frames++;peakDraw=Math.max(peakDraw,s.manager.draw);peakVisits=Math.max(peakVisits,s.manager.selection?.visited??0);
  if(s.manager.draw>s.limits.maxDraw||s.manager.pending>s.limits.maxPending||s.manager.nodes>s.limits.maxNodes||
    (s.manager.selection?.visited??0)>s.limits.maxVisits)monitorError='Limite da seleção excedido';
  if(s.gpu.bytes.used>s.gpu.bytes.limit||s.cpu.bytes.used>s.cpu.bytes.limit||s.gpu.peakFrameBytes>RESOURCE_LIMITS.uploadBytes||s.gpu.peakFrameUnits>2)monitorError='Limite de recursos excedido';
  const coords=s.draw.map(d=>JSON.parse(d.key) as [string,string,string,number,number,number]);
  for(const a of coords)for(const b of coords)if(a!==b&&b[3]>=a[3]){const scale=2**(b[3]-a[3]);if(Math.floor(b[4]/scale)===a[4]&&Math.floor(b[5]/scale)===a[5])monitorError='Pai e descendente desenhados simultaneamente';}
}
scene.onFrame=observe;
setInterval(()=>{
  const s=scene.snapshot();el('live').textContent=JSON.stringify({source:s.source,firstDrawMs:s.firstDrawMs,firstCoverageMs:s.firstCoverageMs,
    draw:s.manager.draw,pending:s.manager.pending,nodes:s.manager.nodes,visits:s.manager.selection?.visited,culling:s.manager.selection?.culled,
    limits:s.limits,gpuBytes:s.gpu.bytes,cpuBytes:s.cpu.bytes,triangles:s.triangles,selectionMs:s.selectionMs,frameCpuMs:s.frameCpuMs},null,2);
  el('decisions').textContent=JSON.stringify(s.manager.selection?.decisions??[],null,2);
  if(!busy&&!report)el('status').textContent=s.manager.failed?`Cobertura preservada · ${s.manager.failed} falhas observadas.`:
    s.manager.pending?`${s.manager.draw} tiles visíveis · ${s.manager.pending} carregando…`:`${s.manager.draw} tiles visíveis · arraste para girar e use a roda para aproximar.`;
},500);
el('show').onclick=()=>{if(!busy)scene.configure(config(Number(value('region')),value('source') as 'terrarium'|'synthetic',value('fault')));};
el('home').onclick=()=>scene.home();el('near').onclick=()=>scene.zoom(.45);el('far').onclick=()=>scene.zoom(2.2);el('pan').onclick=()=>scene.pan(.3);
const debug=()=>scene.diagnostics((el('lod') as HTMLInputElement).checked,(el('bounds') as HTMLInputElement).checked);
el('lod').onchange=debug;el('bounds').onchange=debug;
el('export').onclick=()=>{if(!report)return;const url=URL.createObjectURL(new Blob([JSON.stringify(report,null,2)],{type:'application/json'}));const a=document.createElement('a');a.href=url;a.download='terrain-etapa4.json';a.click();URL.revokeObjectURL(url);};
async function settle(timeout=30000){let stable=0;const start=performance.now();
  while(performance.now()-start<timeout){await pause(50);if(monitorError)throw new Error(monitorError);const s=scene.snapshot();
    if(s.settled&&s.manager.draw>0){if(++stable>=3)return s;}else stable=0;
  }throw new Error('Terreno não estabilizou dentro do prazo: '+JSON.stringify(scene.snapshot().manager));
}
el('run').onclick=async()=>{
  if(busy)return;busy=true;for(const button of document.querySelectorAll('button'))button.disabled=true;
  monitorError=null;peakDraw=0;peakVisits=0;frames=0;const results:Record<string,unknown>[]=[];
  report={startedAt:new Date().toISOString(),build:__TERRAIN_BUILD_ID__,profile:LOW_MEMORY?'low':'default',userAgent:navigator.userAgent};
  try{
    scene.diagnostics(false,false);
    for(let i=0;i<TERRAIN_SCENARIOS.length;i++){
      el('status').textContent=`Terrarium ${i+1}/6 · ${TERRAIN_SCENARIOS[i].label}`;scene.configure(config(i));
      const initial=await settle();scene.zoom(.4);const near=await settle();scene.zoom(6);const far=await settle();scene.pan(.25);const pan=await settle();
      results.push({scenario:TERRAIN_SCENARIOS[i].id,initial,near,far,pan});
    }
    for(const fault of ['delay','error','absent']){
      el('status').textContent=`Fonte sintética · ${fault}`;scene.configure(config(1,'synthetic',fault));const s=await settle();
      check(s.manager.draw>0,'Fonte sintética sem terreno');
      if(fault==='error')check(s.manager.failed>0,'Falha sintética não exercitada');
      if(fault==='absent')check(s.manager.absent>0,'Ausência sintética não exercitada');
      results.push({scenario:`synthetic-${fault}`,snapshot:s});
    }
    el('status').textContent='Verificando culling e descarte…';scene.lookAway();await pause(250);const before=scene.snapshot();await pause(300);const after=scene.snapshot();
    check(after.manager.draw===0&&after.drawCalls===0,'Câmera fora do recorte ainda desenhou terreno');
    check(after.manager.started===before.manager.started,'Culling iniciou pedidos invisíveis');report.culling={before,after};
    scene.dispose();const start=performance.now();
    while(performance.now()-start<10000){const p=terrainPipeline().snapshot();if(!p.tiles.active&&!p.stages.active)break;await pause(25);}
    cpuResources.clear();scene.gpu.clear();const pipeline=terrainPipeline().snapshot(),gpu=scene.gpu.snapshot(),cpu=cpuResources.snapshot();
    check(!gpu.bytes.used&&!cpu.bytes.used&&!pipeline.tiles.reservedBytes&&!pipeline.stages.reservedBytes,'Descarte reteve recursos');
    report.cleanup={pipeline,gpu,cpu};report.passed=true;
    scene=new TiledScene(el('scene'),config(1));scene.onFrame=observe;
  }catch(error){report.passed=false;report.error=String(error);}
  finally{
    Object.assign(report,{results,frames,peakDraw,peakVisits,monitorError,finishedAt:new Date().toISOString(),scope:'Prévia E4 por tiles; sem equivalência de malha/qualidade com o bloco integral.'});
    try{const response=await fetch('/__terrain-streaming/report',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(report)});if(!response.ok)throw new Error(`HTTP ${response.status}`);report.saved=await response.json();}catch(error){report.saveError=String(error);}
    el('result').textContent=JSON.stringify(report,null,2);el('status').textContent=report.passed?'Aprovado. Seleção, fallback, limites e descarte verificados.':`Falha: ${report.error}`;
    busy=false;for(const button of document.querySelectorAll('button'))button.disabled=false;
  }
};
