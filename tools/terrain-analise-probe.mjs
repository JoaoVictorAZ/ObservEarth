// tools/terrain-analise-probe.mjs
// -----------------------------------------------------------------------------
// Evidência de navegador da E7.4/E7.5, gravada em docs/evidencias/etapa7/.
//
//   pré-requisitos: backend em :3001 (PRECOMPUTE=off) e Vite em :5173
//   node tools/terrain-analise-probe.mjs [--lat=-23.87 --lng=-46.42 --lado=40]
//
// Duas passadas, no mesmo Chrome headless:
//
//   CENA    terrain-analise-probe.html -- a cena por tiles sozinha. Prova que
//           o GLSL compila, que trocar de camada não cria malha nem pede tile,
//           e que mover o sol não refaz gradiente.
//   PAINEL  a aplicação de verdade com ?terrainPath=tiled -- o painel abre pelo
//           store, a camada é trocada CLICANDO no botão, e o texto da legenda e
//           da declaração é lido da tela. É a E7.5 como o usuário a vê.
// -----------------------------------------------------------------------------

import fs from 'node:fs';
import path from 'node:path';
import { abrirChrome, esperar } from './cdp.mjs';

const arg = (k, d) => process.argv.find(a => a.startsWith(`--${k}=`))?.split('=')[1] ?? d;
const lat = arg('lat', '-23.87'), lng = arg('lng', '-46.42'), lado = arg('lado', '40');
const BASE = 'http://127.0.0.1:5173';
const saida = path.resolve('docs/evidencias/etapa7');
fs.mkdirSync(saida, { recursive: true });

const relatorio = { iniciadoEm: new Date().toISOString(), recorte: { lat: +lat, lng: +lng, ladoKm: +lado },
  cena: { passos: [], capturas: {} }, painel: { capturas: {} } };
const ch = await abrirChrome({ perfil: 'obs-chrome-e7' });
relatorio.navegador = ch.exe;
const cap = (nome, clip) => ch.captura(path.join(saida, `${nome}.png`), clip);

async function sondaCena() {
  const r = relatorio.cena;
  await ch.ir(`${BASE}/terrain-analise-probe.html?lat=${lat}&lng=${lng}&lado=${lado}`);
  for (let i = 0; i < 150; i++) { if (await ch.avaliar('typeof window.__sonda !== "undefined"').catch(() => false)) break; await esperar(200); }
  const passo = (nome, valor) => { r.passos.push({ nome, ...valor }); console.log('cena', nome, JSON.stringify(valor).slice(0, 300)); };

  r.webgl = await ch.avaliar(`(() => { const gl = document.querySelector('canvas')?.getContext('webgl2');
    return gl ? { renderer: gl.getParameter(gl.RENDERER), versao: gl.getParameter(gl.VERSION) } : null; })()`);
  passo('assentar', await ch.avaliar('__sonda.assentar()'));
  r.capturas.elevacao = await cap('elevacao');

  const antes = await ch.avaliar('__sonda.contadores()');
  passo('declividade:pedido', await ch.avaliar('__sonda.camada("declividade")'));
  passo('declividade:analise', await ch.avaliar('__sonda.analisePronta()'));
  const aposAnalise = await ch.avaliar('__sonda.contadores()');
  await esperar(1500); r.capturas.declividade = await cap('declividade');
  passo('orientacao', await ch.avaliar('__sonda.camada("orientacao")'));
  await esperar(1000); r.capturas.orientacao = await cap('orientacao');
  passo('sombreamento', await ch.avaliar('__sonda.camada("sombreamento")'));
  await esperar(1000); r.capturas.sombreamento = await cap('sombreamento-noroeste');

  const antesDoSol = await ch.avaliar('__sonda.contadores()');
  passo('sol:leste', await ch.avaliar('__sonda.sol(90)'));
  passo('sol:analise', await ch.avaliar('__sonda.analisePronta()'));
  await esperar(1500); r.capturas.sombreamentoLeste = await cap('sombreamento-leste');
  const depoisDoSol = await ch.avaliar('__sonda.contadores()');
  passo('elevacao', await ch.avaliar('__sonda.camada("elevacao")'));
  await esperar(800);
  const depois = await ch.avaliar('__sonda.contadores()');

  r.snapshot = await ch.avaliar('__sonda.snapshot()');
  r.errosDaPagina = await ch.avaliar('__sonda.erros');
  r.verificacoes = {
    semErroDeShader: !r.errosDaPagina.concat(ch.console).some(m => /shader|WebGLProgram|GLSL|compile/i.test(m)),
    analisePronta: r.snapshot.analise.estado === 'pronta',
    malhasCriadasAoTrocarCamadas: depois.malhasCriadas - antes.malhasCriadas,
    // Separados de propósito: a PRIMEIRA camada de análise dispara as leituras
    // de DEM da própria análise (interiores + halo, no nível do plano). Depois
    // dela, trocar de camada -- e mover o sol -- não pode pedir tile nenhum.
    leiturasDeDemDaPropriaAnalise: aposAnalise.pedidosDeTile - antes.pedidosDeTile,
    pedidosDeTileAoTrocarCamadasDepoisDaAnalise: depois.pedidosDeTile - aposAnalise.pedidosDeTile,
    gradientesRecalculadosAoMoverOSol: depoisDoSol.analise.calculosDeGradiente - antesDoSol.analise.calculosDeGradiente,
    sombrasRecalculadasAoMoverOSol: depoisDoSol.analise.calculosDeSombra - antesDoSol.analise.calculosDeSombra,
  };
  console.log('cena: verificações', r.verificacoes);
}

async function sondaPainel() {
  const r = relatorio.painel;
  await ch.ir(`${BASE}/?terrainPath=tiled`);
  await esperar(4000);
  // O MESMO módulo que a aplicação carregou: o Vite serve cada arquivo por uma
  // URL só, e o import dinâmico devolve a instância já viva.
  await ch.avaliar(`import('/src/store/blocoStore.ts').then(m => m.useBlocoStore.getState().abrir(${lat}, ${lng}))`);
  const painel = 'document.querySelector(\'section[aria-label="Recorte 3D por tiles"]\')';
  let aberto = false;
  for (let i = 0; i < 100 && !aberto; i++) { aberto = await ch.avaliar(`!!${painel}`); if (!aberto) await esperar(200); }
  if (!aberto) throw new Error('O painel por tiles não abriu.');
  await esperar(8000);

  const clicar = (texto) => ch.avaliar(`(() => { const b = [...${painel}.querySelectorAll('button')].find(b => b.textContent.trim() === ${JSON.stringify(texto)});
    if (!b) return false; b.click(); return true; })()`);
  const texto = () => ch.avaliar(`${painel}.innerText`);
  const caixa = async () => ch.avaliar(`(() => { const r = ${painel}.getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: Math.min(r.height, 790) }; })()`);

  r.clicouDeclividade = await clicar('Declividade');
  let t = '';
  for (let i = 0; i < 900; i++) {
    t = await texto();
    if (/Horn \(1981\)/.test(t) && !/Calculando/.test(t) && /No recorte:/.test(t)) break;
    if (/Análise indisponível/.test(t)) break;
    await esperar(200);
  }
  await esperar(1500);
  r.textoDeclividade = t;
  r.capturas.declividade = await cap('painel-declividade', await caixa());

  r.clicouOrientacao = await clicar('Orientação');
  await esperar(1500);
  r.textoOrientacao = await texto();
  r.capturas.orientacao = await cap('painel-orientacao', await caixa());

  r.verificacoes = {
    legendaComClassesEmbrapa: ['Plano', 'Suave ondulado', 'Ondulado', 'Forte ondulado', 'Montanhoso', 'Escarpado']
      .every(c => r.textoDeclividade.includes(c)),
    declaraAlgoritmoENivel: /Horn \(1981\) · nível \d+/.test(r.textoDeclividade),
    declaraResumo: /No recorte: declividade média/.test(r.textoDeclividade),
    declaraQueONivelNaoSegueOZoom: /não acompanha o zoom/.test(r.textoDeclividade),
    declaraSemResultado: /sem resultado/.test(r.textoDeclividade),
    orientacaoDeclaraRumoNaoSignificativo: /rumo não significativo/.test(r.textoOrientacao),
  };
  console.log('painel: verificações', r.verificacoes);
}

let falhou = false;
try {
  if (!process.argv.includes('--so-painel')) await sondaCena();
  if (!process.argv.includes('--so-cena')) await sondaPainel();
} catch (e) {
  falhou = true;
  relatorio.falha = String(e?.stack ?? e);
  console.error(relatorio.falha);
} finally {
  relatorio.console = ch.console;
  const arq = path.join(saida, `sonda-${relatorio.iniciadoEm.replace(/[^0-9]/g, '').slice(0, 14)}.json`);
  fs.writeFileSync(arq, JSON.stringify(relatorio, null, 2) + '\n');
  console.log('relatório:', path.relative(process.cwd(), arq));
  ch.fechar();
  process.exit(falhou ? 1 : 0);
}
