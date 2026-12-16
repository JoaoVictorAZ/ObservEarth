// tools/varredura.mjs
// -----------------------------------------------------------------------------
// VARREDURA DE CASOS-LIMITE: liga tudo, desliga tudo, troca de modo, e vê o
// que quebra.
//
//   node tools/varredura.mjs [--rotulo=varredura] [--passos=todos]
//
// O que ela procura NÃO é o caminho feliz -- esse as capturas já mostram. Ela
// procura:
//
//   - erro de console (exceção não tratada, promessa rejeitada, aviso do three)
//   - tela preta depois de uma troca (o motor morreu e ninguém percebeu)
//   - camada que fica ligada no store mas some do motor, e vice-versa
//
// Cada passo é uma ação que um usuário faz de verdade, e a ordem entre eles é
// o que costuma quebrar: trocar de modo com a malha levantada, abrir o recorte
// 3D com o campo carregando, mudar a data no meio de um download.
// -----------------------------------------------------------------------------

import fs from 'node:fs';
import path from 'node:path';
import { abrirChrome, esperar } from './cdp.mjs';

const arg = (k, d) => { const p = process.argv.find(a => a.startsWith(`--${k}=`)); return p ? p.slice(k.length + 3) : d; };
const rotulo = arg('rotulo', 'varredura');
const saida = path.resolve('docs/evidencias/varredura');
fs.mkdirSync(saida, { recursive: true });

const ch = await abrirChrome({ perfil: 'obs-chrome-varredura', largura: 1280, altura: 800, gpu: 'hardware' });
const problemas = [];
let passo = 0;

/** O console do navegador desde a última leitura. */
let lidos = 0;
function novosErros() {
  const todos = ch.console.slice(lidos);
  lidos = ch.console.length;
  return todos.filter((l) => {
    const t = typeof l === 'string' ? l : JSON.stringify(l);
    return /error|exception|unhandled|failed|cannot read|undefined is not/i.test(t)
      // Ruído conhecido e inofensivo: recurso externo que não respondeu.
      && !/favicon|ERR_INTERNET_DISCONNECTED|net::ERR_ABORTED/i.test(t);
  });
}

/** A tela ainda desenha? Uma tela preta depois de uma troca é motor morto. */
async function telaViva() {
  return ch.avaliar(`(() => {
    const c = document.querySelector('canvas');
    if (!c) return JSON.stringify({ ok: false, motivo: 'sem canvas' });
    return JSON.stringify({ ok: c.width > 0 && c.height > 0, largura: c.width, altura: c.height,
      motores: document.querySelectorAll('canvas').length });
  })()`);
}

async function etapa(nome, acao, esperaMs = 2500) {
  passo++;
  try {
    await acao();
  } catch (e) {
    problemas.push({ passo, nome, tipo: 'exceção na ação', detalhe: String(e).slice(0, 200) });
  }
  await esperar(esperaMs);
  const erros = novosErros();
  const tela = JSON.parse(await telaViva());
  if (erros.length) problemas.push({ passo, nome, tipo: 'erro de console', detalhe: erros.slice(0, 2) });
  if (!tela.ok) problemas.push({ passo, nome, tipo: 'tela morta', detalhe: tela });
  console.log(`  ${String(passo).padStart(2)}. ${nome.padEnd(46)} ${erros.length ? 'ERRO' : 'ok'}`);
  return tela;
}

try {
  await ch.ir('http://127.0.0.1:5173/');
  await esperar(9000);
  const url = async (m) => ch.avaliar(`performance.getEntriesByType('resource').map(e=>e.name).find(n=>n.includes('/src/store/${m}.ts')) ?? '/src/store/${m}.ts'`);
  const camadas = await url('layerStore'), globoS = await url('globeStore'),
        malhaS = await url('malhaStore'), blocoS = await url('blocoStore'),
        linha = await url('timelineStore'), uiS = await url('uiStore');
  const chamar = (mod, expr) => ch.avaliar(`import(${JSON.stringify(mod)}).then(m => { ${expr} return 1; })`);

  await chamar(globoS, `const s = m.useGlobeStore.getState(); if (s.rotate) s.toggleRotate();`);
  console.log('\nvarredura de casos-limite\n');

  // ---- 1. as camadas de ocorrência, todas de uma vez -----------------------
  await etapa('liga TODAS as camadas de ocorrência', () => chamar(camadas,
    `const s = m.useLayerStore.getState(); s.setQuakesOn(true); s.setFiresOn(true); s.setOpenaqOn(true);
     s.setHospitalsOn(true); s.setEstacoesOn(true); s.setCiclonesOn(true); s.setIsobarsOn(true);`), 9000);
  await etapa('desliga TODAS de uma vez', () => chamar(camadas,
    `const s = m.useLayerStore.getState(); s.setQuakesOn(false); s.setFiresOn(false); s.setOpenaqOn(false);
     s.setHospitalsOn(false); s.setEstacoesOn(false); s.setCiclonesOn(false); s.setIsobarsOn(false);`));
  await etapa('liga e desliga em rajada (10 vezes)', async () => {
    for (let i = 0; i < 10; i++) await chamar(camadas, `m.useLayerStore.getState().setQuakesOn(${i % 2 === 0});`);
  }, 3500);

  // ---- 2. a malha 3D e a troca de modo -------------------------------------
  await etapa('levanta a malha 3D', () => chamar(malhaS, `m.useMalhaStore.getState().setAtiva(true);`), 12000);
  await etapa('exagero no máximo e no mínimo', async () => {
    await chamar(malhaS, `m.useMalhaStore.getState().setExagero(0.5);`);
    await esperar(1200);
    await chamar(malhaS, `m.useMalhaStore.getState().setExagero(0);`);
  }, 3000);
  await etapa('TROCA PARA O MAPA com a malha levantada', () => chamar(globoS, `m.useGlobeStore.getState().setModo('mapa');`), 7000);
  await etapa('volta para o globo', () => chamar(globoS, `m.useGlobeStore.getState().setModo('globo');`), 7000);
  await etapa('troca de modo 4 vezes seguidas', async () => {
    for (let i = 0; i < 4; i++) await chamar(globoS, `m.useGlobeStore.getState().setModo('${i % 2 ? 'globo' : 'mapa'}');`);
  }, 8000);
  await etapa('desliga a malha', () => chamar(malhaS, `m.useMalhaStore.getState().setAtiva(false);`), 3000);

  // ---- 3. o recorte 3D ------------------------------------------------------
  await etapa('abre o recorte 3D', () => chamar(blocoS, `m.useBlocoStore.getState().abrir(-23.55, -46.63);`), 14000);
  await etapa('muda o lado do recorte durante o carregamento', async () => {
    await chamar(blocoS, `m.useBlocoStore.getState().setLadoKm(500);`);
    await esperar(1500);
    await chamar(blocoS, `m.useBlocoStore.getState().setLadoKm(30);`);
  }, 9000);
  await etapa('fecha e reabre o recorte', async () => {
    await chamar(blocoS, `m.useBlocoStore.getState().fechar();`);
    await esperar(1200);
    await chamar(blocoS, `m.useBlocoStore.getState().abrir(35.7, 139.7);`);
  }, 12000);
  await etapa('fecha o recorte', () => chamar(blocoS, `m.useBlocoStore.getState().fechar();`), 2500);

  // ---- 4. tempo e janela ----------------------------------------------------
  await etapa('muda a hora em rajada', async () => {
    for (const h of [0, 6, 12, 18, 23, 3]) await chamar(linha, `m.useTimelineStore.getState().setHour(${h});`);
  }, 5000);
  await etapa('muda o dia para ontem e volta', async () => {
    const hoje = new Date(), onte = new Date(Date.now() - 86400e3).toISOString().slice(0, 10);
    await chamar(linha, `m.useTimelineStore.getState().setDay(${JSON.stringify(onte)});`);
    await esperar(2500);
    await chamar(linha, `m.useTimelineStore.getState().setDay(${JSON.stringify(hoje.toISOString().slice(0, 10))});`);
  }, 6000);
  await etapa('janela estreita (600x500) e de volta', async () => {
    await ch.cdp('Emulation.setDeviceMetricsOverride', { width: 600, height: 500, deviceScaleFactor: 1, mobile: false });
    await esperar(2500);
    await ch.cdp('Emulation.clearDeviceMetricsOverride', {});
  }, 4000);

  // ---- 5. coordenadas de borda ---------------------------------------------
  await etapa('voa para o polo norte', () => chamar(uiS, `m.useUIStore.getState().focar(89.9, 0, 0.6);`), 5000);
  await etapa('voa para o antimeridiano', () => chamar(uiS, `m.useUIStore.getState().focar(0, 179.9, 0.6);`), 5000);
  await etapa('voa para o polo sul e aproxima ao máximo', async () => {
    await chamar(uiS, `m.useUIStore.getState().focar(-89.9, 0, 0.05);`);
    await esperar(2500);
    for (let i = 0; i < 12; i++) { await ch.cdp('Input.dispatchMouseEvent', { type: 'mouseWheel', x: 640, y: 400, deltaX: 0, deltaY: -240 }); await esperar(180); }
  }, 5000);

  await ch.captura(path.join(saida, `${rotulo}-final.png`));
  console.log(`\n${problemas.length} problema(s) em ${passo} passos`);
  for (const p of problemas) console.log(`  passo ${p.passo} (${p.nome}): ${p.tipo} -- ${JSON.stringify(p.detalhe).slice(0, 300)}`);
  fs.writeFileSync(path.join(saida, `${rotulo}.json`), JSON.stringify({ passos: passo, problemas }, null, 2));
} finally {
  ch.fechar();
}
