import { BlocoCena } from '../bloco/cena.ts';
import { useBlocoStore } from '../store/blocoStore.ts';
import { terrainPipeline } from '../terrain/pipeline/service.ts';
import { cpuResources, LOW_MEMORY, RESOURCE_LIMITS } from '../terrain/resources/memory.ts';
import { TERRAIN_SCENARIOS } from './terrainScenarios.ts';
import { terrainMetrics } from './terrainMetrics.ts';
declare const __TERRAIN_BUILD_ID__:string;
const el=(id:string)=>document.getElementById(id)!;
const state=()=>useBlocoStore.getState();terrainMetrics.enabled=true;
let scene=new BlocoCena(el('scene'));scene.redimensionar();
new ResizeObserver(()=>scene.redimensionar()).observe(el('scene'));
useBlocoStore.subscribe((s,p)=>{if(s.relevo!==p.relevo)scene.definirRelevo(s.relevo);if(!s.aberto)scene.definirRelevo(null);});
let report:Record<string,unknown>|null=null,busy=false,clicks=0,frames=0;
const frame=()=>{frames++;requestAnimationFrame(frame);};requestAnimationFrame(frame);
const pause=(ms:number)=>new Promise<void>(resolve=>setTimeout(resolve,ms));
const check=(condition:unknown,message:string)=>{if(!condition)throw new Error(message);};
setInterval(()=>{el('live').textContent=JSON.stringify({profile:LOW_MEMORY?'low':'default',cpu:cpuResources.snapshot(),gpu:scene.diagnostico().managedResources},null,2);},250);
el('interact').onclick=()=>{el('interact').textContent=`Testar interação: ${++clicks}`;};
el('export').onclick=()=>{if(!report)return;const u=URL.createObjectURL(new Blob([JSON.stringify(report,null,2)],{type:'application/json'}));const a=document.createElement('a');a.href=u;a.download='terrain-etapa3.json';a.click();URL.revokeObjectURL(u);};
async function load(index:number,quality:'medio'|'detalhe'='medio'){
  const s=TERRAIN_SCENARIOS[index];state().setQualidade(quality);state().abrir(s.lat,s.lng);await state().carregar();check(!state().erro,state().erro??'Erro');
  check(state().relevo?.tiles,'Nenhum tile respondeu');const r=state().relevo!;await scene.aguardarPronto();return r;
}
el('run').onclick=async()=>{
  if(busy)return;busy=true;(el('run') as HTMLButtonElement).disabled=true;
  const results:Record<string,unknown>[]=[],errors:string[]=[];const firstFrame=frames;
  report={startedAt:new Date().toISOString(),build:__TERRAIN_BUILD_ID__,profile:LOW_MEMORY?'low':'default',limits:RESOURCE_LIMITS,userAgent:navigator.userAgent};
  try{
    for(const [pass,index] of [0,0,1,2,3,4,5,0,1,2,3,4,5].entries()){
      el('status').textContent=`${pass+1}/13 · ${TERRAIN_SCENARIOS[index].label}`;
      const beforeCPU=cpuResources.snapshot().hits,beforeGPU=scene.diagnostico().managedResources!.hits;
      const r=await load(index,LOW_MEMORY?'detalhe':'medio');await pause(40);
      const cpu=cpuResources.snapshot(),gpu=scene.diagnostico().managedResources!;
      check(cpu.bytes.used<=cpu.bytes.limit&&gpu.bytes.used<=gpu.bytes.limit,'Orçamento excedido');
      check(cpu.metadata.used<=cpu.metadata.limit&&gpu.metadata.used<=gpu.metadata.limit,'Metadados excedidos');
      check(gpu.peakFrameBytes<=RESOURCE_LIMITS.uploadBytes&&gpu.peakFrameUnits<=RESOURCE_LIMITS.uploadUnits,'Upload excedeu teto');
      check(gpu.uploading===0&&gpu.bytes.reserved===0,'GPU ainda não pronta');
      if(pass===1)check(cpu.hits>beforeCPU&&gpu.hits>beforeGPU,'Revisita não reutilizou CPU e GPU');
      if(LOW_MEMORY)check(r.actualQuality==='leve'&&r.requestedQuality==='detalhe','Qualidade não se adaptou ao orçamento');
      if(LOW_MEMORY)check(terrainMetrics.snapshot().loads.every(l=>l.targetQualityMs===null),'Qualidade reduzida foi contabilizada como detalhe atingido');
      results.push({pass,scenario:TERRAIN_SCENARIOS[index].id,actualQuality:r.actualQuality,requestedQuality:r.requestedQuality,tiles:r.tiles,cpu,gpu});
    }
    check(scene.diagnostico().managedResources!.reuses>0,'Percurso não exercitou reutilização de VBOs');
    // Novo exagero força dados diferentes; encerra durante upload real, após envio parcial.
    scene.definirExagero(17);let observed=false;
    for(let i=0;i<500;i++){await pause(10);const g=scene.diagnostico().managedResources!;if(g.uploading){observed=true;break;}}
    check(observed,'Upload cancelável não foi observado');state().fechar();await scene.aguardarPronto();await pause(20);
    const cancelled=scene.diagnostico().managedResources!;check(cancelled.uploading===0&&cancelled.bytes.reserved===0,'Cancelamento reteve upload');
    report.cancelledUpload=cancelled;
    state().setLadoKm(61);scene.dispose();cpuResources.clear();scene.descartarRecursosOciosos();
    const cleanedGPU=scene.diagnostico().managedResources!,cleanedCPU=cpuResources.snapshot();
    check(cleanedGPU.bytes.used===0&&cleanedGPU.metadata.used===0&&cleanedCPU.bytes.used===0&&cleanedCPU.metadata.used===0,'Limpeza deixou recursos sem proprietário');
    const pipeline=terrainPipeline().snapshot();check(pipeline.tiles.reservedBytes===0&&pipeline.stages.reservedBytes===0,'Reservas do pipeline não liberadas');
    report.cleanup={cpu:cleanedCPU,gpu:cleanedGPU,pipeline};report.passed=true;
    // Reconstrói a vista para inspeção humana depois de comprovar liberação completa.
    scene=new BlocoCena(el('scene'));scene.redimensionar();state().setLadoKm(60);await load(1,LOW_MEMORY?'detalhe':'medio');
    el('status').textContent=LOW_MEMORY?'Aprovado. Detalhe solicitado; qualidade leve entregue pelo limite de memória.':'Aprovado. Cache, pool, upload e descarte verificados.';
  }catch(error){report.passed=false;errors.push(String(error));el('status').textContent=`Falha: ${error}`;}
  finally{
    Object.assign(report,{results,errors,frames:frames-firstFrame,clicks,finishedAt:new Date().toISOString(),metrics:terrainMetrics.snapshot(),scope:'Teste funcional de recursos geridos do bloco; não mede RAM/VRAM total do navegador.'});
    try{const response=await fetch('/__terrain-resources/report',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(report)});if(!response.ok)throw new Error(`HTTP ${response.status}`);report.saved=await response.json();}catch(error){report.saveError=String(error);}
    el('result').textContent=JSON.stringify(report,null,2);busy=false;(el('run') as HTMLButtonElement).disabled=false;
  }
};
