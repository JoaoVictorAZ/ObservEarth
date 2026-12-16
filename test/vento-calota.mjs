// test/vento-calota.mjs
// -----------------------------------------------------------------------------
//   node --experimental-strip-types test/vento-calota.mjs
//
// O DEFEITO DA CAPTURA DE 23/09/2026: metade do planeta sem vento.
//
// A janela de simulação recortava a área visível para devolver resolução no
// zoom próximo — e funcionou para isso. Mas a globo-escala ela deixava metade
// do planeta fora, e girando o globo a metade vazia acompanhava.
//
// Duas falhas empilhadas, e os testes aqui são separados porque os consertos
// são diferentes:
//
//   1. o critério de troca era "o centro andou 35% da janela", herdado do mapa
//      plano. Numa esfera dá para girar 59° antes de ele disparar, e tudo que
//      sai da janela é descartado pelo fragmento;
//   2. a globo-escala a janela não ganhava resolução nenhuma — o rastro do
//      mundo inteiro já entrega mais texels do que a tela tem pixels sobre o
//      disco. Preço sem benefício.
//
// O teste central é o (1) e é uma propriedade, não um limiar: SE existe janela,
// ela contém a calota visível. Vento fora da janela é vento que some, e essa é
// a única regra que não tem como falhar em silêncio.
// -----------------------------------------------------------------------------

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { calotaVisivel } from "../src/calota.ts";
import {
  janelaDeSimulacao, contemCalota, magnificacaoDoRastro, pixelsDoPlaneta,
  ehMundo, MUNDO_INTEIRO, FOLGA_MINIMA, folgaDisponivel,
} from "../src/globo/janelaVento.ts";

let n = 0;
const ok = (nome, fn) => { fn(); n++; console.log(`  ok  ${nome}`); };

const FOV = 50, ASPECTO = 16 / 10, ALTURA_PX = 900, DPR = 2, TRAIL = 4096;

const vistaEm = (lat, lng, altitude) => calotaVisivel(lat, lng, altitude, FOV, ASPECTO);
const quadro = (vista, altitude, trailW = TRAIL) => ({
  larguraGraus: vista.larguraGraus, altitude, fovGraus: FOV,
  alturaPx: ALTURA_PX, dpr: DPR, trailW,
});
const decidir = (lat, lng, altitude, atual = MUNDO_INTEIRO, trailW = TRAIL) => {
  const v = vistaEm(lat, lng, altitude);
  return { vista: v, janela: janelaDeSimulacao(v, quadro(v, altitude, trailW), atual) };
};

console.log("\na globo-escala o recorte não ganha nada, e por isso não existe");

ok("o planeta não ocupa a tela inteira quando visto de longe", () => {
  // O erro da primeira versão foi comparar os texels com a largura do CANVAS,
  // como se o planeta o preenchesse. A 2 raios ele ocupa bem menos, e a conta
  // dava magnificação onde não havia.
  const longe = pixelsDoPlaneta(quadro(vistaEm(0, 0, 2), 2));
  const perto = pixelsDoPlaneta(quadro(vistaEm(0, 0, 0.35), 0.35));
  assert.ok(longe < perto, `de longe o disco deu ${longe} px e de perto ${perto}`);
  assert.ok(perto >= ALTURA_PX * DPR - 1, "de perto o planeta devia transbordar o canvas");
});

ok("a 2 raios o rastro do mundo inteiro NÃO está esticado", () => {
  const m = magnificacaoDoRastro(quadro(vistaEm(-10, -45, 2), 2));
  console.log(`      a 2 raios: cada texel cobre ${m.toFixed(2)} pixel`);
  assert.ok(m <= 1,
    `magnificação ${m.toFixed(2)} — recortar ali não acrescentaria nada que o olho veja`);
});

ok("a globo-escala a janela é o mundo inteiro", () => {
  const { janela } = decidir(-10, -45, 2);
  assert.ok(ehMundo(janela), `janela ${JSON.stringify(janela)} em vez do mundo`);
});

ok("girar o globo a globo-escala NÃO troca a janela", () => {
  // O sintoma da captura: a metade vazia acompanhava o giro. Com o mundo
  // inteiro não há o que acompanhar, e não há apagamento de rastro nenhum.
  let atual = MUNDO_INTEIRO, trocas = 0;
  for (let lng = -180; lng < 180; lng += 5) {
    const r = decidir(-10, lng, 2, atual);
    if (r.janela !== atual) { trocas++; atual = r.janela; }
  }
  assert.equal(trocas, 0, `${trocas} trocas de janela numa volta completa — cada uma apaga o rastro`);
});

console.log("\nno zoom próximo o recorte volta, porque aí ele vale");

ok("a 0,35 raio o rastro está esticado e a janela aparece", () => {
  // É a altitude da captura do retângulo azul, o defeito que a janela nasceu
  // para consertar. Ela tem que continuar recortando aqui.
  const q = quadro(vistaEm(-23, -46, 0.35), 0.35);
  const m = magnificacaoDoRastro(q);
  const { janela } = decidir(-23, -46, 0.35);
  console.log(`      a 0,35 raio: o mundo estica ${m.toFixed(1)}x`
    + ` · folga ${folgaDisponivel(q).toFixed(2)} · janela ${(janela.w * 360).toFixed(0)}°`);
  assert.ok(m > 1, `magnificação ${m.toFixed(2)} não justificaria o recorte`);
  assert.ok(!ehMundo(janela), "o zoom próximo perdeu o recorte, e com ele a resolução");
});

ok("a folga é paga pelos texels que sobram depois de cobrir a tela", () => {
  // `folga = trailW / pixelsDoPlaneta` é o que deixa exatamente um texel por
  // pixel dentro da janela. Tudo acima disso seria nitidez que a tela não
  // mostra, paga em limpezas de rastro.
  const q = quadro(vistaEm(-23, -46, 0.2), 0.2);
  const { vista, janela } = decidir(-23, -46, 0.2);
  assert.ok(contemCalota(janela, vista), "a janela nasceu já sem conter a vista");
  const folgaReal = (janela.w * 360) / vista.larguraGraus;
  assert.ok(Math.abs(folgaReal - folgaDisponivel(q)) < 0.02,
    `folga ${folgaReal.toFixed(2)} em vez de ${folgaDisponivel(q).toFixed(2)}`);
  // O esticamento DENTRO da janela é um texel por pixel, por construção.
  const estica = magnificacaoDoRastro(q) * janela.w;
  assert.ok(Math.abs(estica - 1) < 0.02,
    `dentro da janela cada texel cobre ${estica.toFixed(2)} pixel, e devia cobrir 1`);
});

ok("sem float de 32 bits não há janela nenhuma", () => {
  // A janela multiplica o passo da partícula pela própria largura. Em
  // half-float isso cai abaixo do menor valor representável e o campo CONGELA:
  // o que fica na tela é o reticulado das partículas paradas, que foi o
  // segundo sintoma relatado em 23/09. Melhor um campo que se move e borra que
  // um campo nítido e imóvel.
  const v = vistaEm(-23, -46, 0.2);
  const comFloat = janelaDeSimulacao(v, quadro(v, 0.2), MUNDO_INTEIRO);
  const sem = janelaDeSimulacao(v, { ...quadro(v, 0.2), posicaoEmFloat: false }, MUNDO_INTEIRO);
  assert.ok(!ehMundo(comFloat), "o caso de controle devia ter janela");
  assert.ok(ehMundo(sem), "em half-float a janela congelaria o campo");
});

console.log("\na regra que não pode falhar: janela contém calota");

ok("em toda a faixa de altitudes, a janela em vigor contém a vista", () => {
  // A propriedade, varrida. Um percurso completo de zoom e giro, mantendo a
  // janela entre os passos como o motor faz.
  let atual = MUNDO_INTEIRO, trocas = 0, passos = 0;
  for (const altitude of [2, 1.2, 0.8, 0.5, 0.35, 0.2, 0.1, 0.05, 0.02]) {
    for (let lng = -180; lng < 180; lng += 11) {
      for (const lat of [-60, -23, 0, 35, 70]) {
        const r = decidir(lat, lng, altitude, atual);
        if (r.janela !== atual) { trocas++; atual = r.janela; }
        passos++;
        assert.ok(contemCalota(atual, r.vista),
          `a ${altitude} raio, lat ${lat} lng ${lng}: a janela ${JSON.stringify(atual)} `
          + `não contém a calota ${r.vista.lngOeste.toFixed(0)}..${r.vista.lngLeste.toFixed(0)}`);
      }
    }
  }
  console.log(`      ${passos} posições de câmera · ${trocas} trocas de janela`);
});

ok("a volta do mundo não é uma fresta", () => {
  // Uma calota centrada em 180° tem oeste em +107° e leste em -107°, que em UV
  // é "de 0,80 até 0,20 passando por 1". Sem a volta, qualquer teste de
  // contenção rejeita — e a janela trocaria a cada quadro sobre o Pacífico,
  // que é justamente onde vivem os tufões.
  let atual = MUNDO_INTEIRO, trocas = 0;
  for (const lng of [170, 175, 178, 180, -178, -175, -170]) {
    const r = decidir(0, lng, 0.2, atual);
    if (r.janela !== atual) { trocas++; atual = r.janela; }
    assert.ok(contemCalota(atual, r.vista), `antimeridiano em ${lng}° ficou fora da janela`);
  }
  assert.ok(trocas <= 2, `${trocas} trocas atravessando o antimeridiano; a volta do mundo não foi tratada`);
});

console.log("\ngirar no zoom próximo: troca quando precisa, e a troca não pisca");

ok("o intervalo entre trocas é o que a folga comprou", () => {
  // Com folga F a calota anda (F−1)/2 larguras de vista antes de encostar na
  // borda. Não é estimativa: é a geometria da janela, e conferir isso é o que
  // impede a folga de virar um número que ninguém sabe de onde veio.
  let atual = MUNDO_INTEIRO, trocas = 0;
  for (let lng = -180; lng < 180; lng += 1) {     // giro de 1° por quadro
    const r = decidir(0, lng, 0.2, atual);
    if (r.janela !== atual) { trocas++; atual = r.janela; }
  }
  const vista = vistaEm(0, 0, 0.2);
  const folga = folgaDisponivel(quadro(vista, 0.2));
  const previsto = ((folga - 1) / 2) * vista.larguraGraus;
  const medido = 360 / Math.max(1, trocas);
  console.log(`      volta a 0,2 raio: uma troca a cada ${medido.toFixed(0)}°`
    + ` numa vista de ${vista.larguraGraus.toFixed(0)}° · previsto ${previsto.toFixed(0)}°`);
  assert.ok(Math.abs(medido - previsto) < vista.larguraGraus * 0.25,
    `medido ${medido.toFixed(1)}° contra ${previsto.toFixed(1)}° da geometria da folga`);
});

ok("mudar de janela REPROJETA o rastro, e não o apaga", () => {
  // O segundo sintoma relatado em 23/09: arrastar o globo fazia aparecer e
  // sumir um reticulado. Era o rastro recém-apagado — sem traço acumulado, o
  // que sobra na tela são as partículas soltas, e elas só voltam a parecer
  // escoamento depois de dezenas de quadros.
  //
  // Verificação de fonte porque a alternativa exige WebGL. O que se afirma é
  // estrutural e é o que de fato importa: a transição de janela não chama o
  // apagamento.
  const gpu = readFileSync(new URL("../src/windGPU.ts", import.meta.url), "utf8");
  const trecho = gpu.slice(gpu.indexOf("setJanela("), gpu.indexOf("setJanela(") + 1200);
  assert.ok(/reprojetarRastro\(antiga, atual\)/.test(trecho),
    "setJanela deixou de reprojetar o rastro");
  const corpo = trecho.split("\n").filter(l => !l.trimStart().startsWith("//") && !l.trimStart().startsWith("*"));
  assert.ok(!corpo.some(l => /this\.limparRastro\(\)/.test(l)),
    "setJanela voltou a apagar o rastro — a tela pisca a cada giro");
  assert.ok(/uniform vec4 uDe;/.test(gpu) && /uniform vec4 uPara;/.test(gpu),
    "faltou o passe de reprojeção entre as duas janelas");
});

console.log("\no degrau de qualidade muda a conta, e não um número cravado");

ok("com rastro menor o recorte passa a valer mais cedo", () => {
  // O degrau "Desempenho" usa rastro de 2048; com metade dos texels, o mesmo
  // zoom estica o dobro. A decisão tem que acompanhar -- e acompanha porque é
  // uma conta com os números do quadro, e não uma altitude cravada.
  // A folga é `trailW / pixelsDoPlaneta`, então ela CAI pela metade quando o
  // degrau de qualidade corta o rastro pela metade — e abaixo do piso não há
  // silêncio que pague o recorte. Com 4096 texels a folga é 2,28 e a janela
  // existe; com 2048 é 1,14 e não existe. O degrau muda a decisão porque ela é
  // uma conta com os números do quadro, e não uma altitude cravada.
  const ALT = 1.0;
  const alto = decidir(0, 0, ALT, MUNDO_INTEIRO, 4096);
  const baixo = decidir(0, 0, ALT, MUNDO_INTEIRO, 2048);
  const fAlto = folgaDisponivel(quadro(alto.vista, ALT, 4096));
  const fBaixo = folgaDisponivel(quadro(baixo.vista, ALT, 2048));
  console.log(`      a ${ALT} raio: rastro 4096 compra folga ${fAlto.toFixed(2)},`
    + ` rastro 2048 compra ${fBaixo.toFixed(2)} — piso ${FOLGA_MINIMA}`);
  assert.ok(Math.abs(fAlto - 2 * fBaixo) < 1e-6,
    "metade dos texels tinha que dar metade da folga");
  assert.ok(!ehMundo(alto.janela), "com rastro grande havia folga de sobra para recortar");
  assert.ok(ehMundo(baixo.janela), "com rastro pequeno a janela piscaria mais do que ajuda");
});

console.log("\nno globo a janela está desligada, e isso é uma decisão");

ok("o globo pede o mundo inteiro em qualquer altitude", () => {
  // A janela funciona no mapa plano e produziu quatro regressões visuais na
  // esfera. Três têm conserto e estão consertadas; a quarta não foi
  // reproduzida. Até alguém conferir no navegador, o globo usa o
  // comportamento conhecido-bom. Ver JANELA_NO_GLOBO em src/globe.ts.
  for (const altitude of [2, 1, 0.5, 0.2, 0.05]) {
    const v = vistaEm(-23, -46, altitude);
    const j = janelaDeSimulacao(v, { ...quadro(v, altitude), permitirJanela: false }, MUNDO_INTEIRO);
    assert.ok(ehMundo(j), `a ${altitude} raio o globo recebeu janela em vez do mundo`);
  }
});

ok("e o globo de fato passa a recusa", () => {
  const globo = readFileSync(new URL("../src/globe.ts", import.meta.url), "utf8");
  assert.ok(/const JANELA_NO_GLOBO = false;/.test(globo),
    "a janela voltou a ficar ligada no globo sem verificação em navegador");
  assert.ok(/permitirJanela: JANELA_NO_GLOBO/.test(globo),
    "a decisão deixou de chegar ao cálculo da janela");
});

console.log(`\n  ${n} verificacoes da janela de vento\n`);
