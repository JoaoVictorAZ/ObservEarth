// test/bloco-rampa.mjs
// -----------------------------------------------------------------------------
//   node --experimental-strip-types test/bloco-rampa.mjs
//
// A rampa do bloco passou a se esticar para a faixa do recorte. É uma troca:
// ganha-se contraste onde o dado está e perde-se comparabilidade entre blocos.
//
// A parte que NÃO pode ser negociada nessa troca é a linha d'água. Esticar as
// duas metades juntas moveria o zero para o meio da faixa, e um bloco sem
// nenhuma terra exposta ganharia verde de planície no ponto mais raso —
// inventando uma costa que não existe. Estes testes existem para isso.
// -----------------------------------------------------------------------------

import assert from "node:assert/strict";
// De `estilo.ts`, e não de `cena.ts`: a rampa é aritmética pura e não precisa
// arrastar Three.js, WebGL e o módulo de cena inteiro para um teste de cor.
// Enquanto morava lá, uma parameter property no construtor da cena derrubava
// este arquivo — um teste de paleta falhando por causa da assinatura de um
// construtor que ele nunca chama.
import { rampaDoRecorte, calcularEstilo } from "../src/bloco/estilo.ts";
import { corDaRampa } from "../src/malha/rampa.ts";

let n = 0;
const ok = (nome, fn) => { fn(); n++; console.log(`  ok  ${nome}`); };

/**
 * "Isto tem cara de água?" — e o limiar NÃO é zero.
 *
 * A primeira versão usava `b > g`, e isso reprovava a parada mais alta da
 * rampa de terra: **neve, [246,248,250]**, que tem dois pontos a mais de azul
 * que de verde. O teste acusava o topo de uma montanha de 2.995 m de parecer
 * oceano.
 *
 * Os dois conjuntos se separam com folga, só que deslocados do zero:
 *
 *     água   [8,20,48] +28 · [16,46,92] +46 · [30,84,140] +56
 *            [70,132,180] +48 · [140,190,214] +24     → mínimo +24
 *     terra  [92,138,84] −54 · [186,176,98] −78 · [140,106,84] −22
 *            [186,178,172] −6 · [246,248,250] +2      → máximo +2
 *
 * O limiar de 12 fica no meio da lacuna. Ele é uma heurística DO TESTE para
 * ler a rampa, e não uma regra do produto — por isso mora aqui e não no código.
 */
const pareceAgua = ([, g, b]) => b - g > 12;

console.log("\na rampa cobre a faixa do recorte");

ok("as paradas começam no mínimo e terminam no máximo", () => {
  const p = rampaDoRecorte(-4695, 165);
  assert.ok(Math.abs(p[0][0] - (-4695)) < 1e-6, `começa em ${p[0][0]}`);
  assert.ok(Math.abs(p[p.length - 1][0] - 165) < 1e-6, `termina em ${p[p.length - 1][0]}`);
});

ok("as paradas ficam em ordem crescente", () => {
  for (const [lo, hi] of [[-4695, 165], [-80, 1200], [-11000, -3000], [5, 2995]]) {
    const p = rampaDoRecorte(lo, hi);
    for (let i = 1; i < p.length; i++) {
      assert.ok(p[i][0] >= p[i - 1][0], `${lo}..${hi}: parada ${i} fora de ordem`);
    }
  }
});

console.log("\nas cores ficam ESPALHADAS, não concentradas perto do zero");

// A PRIMEIRA TENTATIVA ESTICOU AS POSICOES PROPORCIONALMENTE E NAO RESOLVEU.
//
// As paradas de MAR sao -8000, -3000, -600, -60, -1: concentradas perto do
// zero, que e' a distribuicao certa para um atlas. Reescalar mantem a
// concentracao -- num bloco de -4695 a 0 a parada de -3000 cai em -1761, e os
// dois azuis mais escuros continuam cobrindo 63% da faixa.
//
// Este teste mede o ESPACAMENTO: nenhum intervalo entre paradas consecutivas
// pode engolir a faixa.
ok("nenhum intervalo entre paradas passa de 40% da faixa", () => {
  for (const [lo, hi] of [[-4695, 165], [-5200, -4000], [-80, 1200], [0, 2995]]) {
    const p = rampaDoRecorte(lo, hi);
    const faixa = p[p.length - 1][0] - p[0][0];
    for (let i = 1; i < p.length; i++) {
      const passo = (p[i][0] - p[i - 1][0]) / faixa;
      assert.ok(passo <= 0.40 + 1e-9,
                `${lo}..${hi}: o intervalo ${i} ocupa ${(passo * 100).toFixed(0)}% da faixa`);
    }
  }
});

console.log("\no contraste volta — que é o motivo de tudo isto");

// MEDIDO EM 16/09/2026: bloco de 500 km em 13,6°S / 175,7°L, altitudes de
// -4.695 a 165 m. Com a rampa absoluta, o fundo inteiro caia entre duas
// paradas quase identicas e aparecia como mancha azul uniforme.
const dist = (a, b) => Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]) + Math.abs(a[2] - b[2]);

ok("num bloco oceânico, fundo e meia-água ficam distinguíveis", () => {
  const p = rampaDoRecorte(-4695, 165);
  const fundo = corDaRampa(p, -4600);
  const meio = corDaRampa(p, -2300);
  const raso = corDaRampa(p, -100);

  assert.ok(dist(fundo, meio) > 40, `fundo e meio quase iguais: ${dist(fundo, meio)}`);
  assert.ok(dist(meio, raso) > 40, `meio e raso quase iguais: ${dist(meio, raso)}`);
});

// O caso que motivou tudo: um bloco INTEIRAMENTE em planicie abissal. Com a
// rampa absoluta ele cai entre duas paradas quase identicas e sai preto.
// A NEVE É O CASO QUE QUEBROU A PRIMEIRA VERSÃO DESTE ARQUIVO, e por isso
// virou teste próprio: a parada mais alta da rampa de terra tem dois pontos a
// mais de azul que de verde, e um discriminador ingênuo a chamava de oceano.
ok("o topo nevado de uma montanha não é confundido com água", () => {
  const p = rampaDoRecorte(120, 2995);
  const topo = corDaRampa(p, 2995);
  assert.ok(!pareceAgua(topo), `o cume saiu como água: ${topo}`);
  assert.ok(topo[0] > 200 && topo[1] > 200 && topo[2] > 200,
            `o cume devia ser claro, deu ${topo}`);
});

ok("um bloco todo em planície abissal usa a paleta inteira", () => {
  const p = rampaDoRecorte(-5200, -4000);
  const baixo = corDaRampa(p, -5150);
  const alto = corDaRampa(p, -4050);
  assert.ok(dist(baixo, alto) > 150,
            `de -5150 a -4050 mudou só ${dist(baixo, alto)} — continua uma mancha só`);
});

console.log("\na linha d'água não se move");

ok("num bloco todo submerso, NENHUMA profundidade fica verde", () => {
  const p = rampaDoRecorte(-4695, -120);
  for (const z of [-4695, -4000, -2000, -500, -121]) {
    const c = corDaRampa(p, z);
    assert.ok(pareceAgua(c), `${z} m saiu com cara de terra: ${c}`);
  }
});

ok("num bloco todo emerso, NENHUMA altitude fica azul de profundidade", () => {
  const p = rampaDoRecorte(120, 2995);
  for (const z of [120, 800, 1600, 2995]) {
    const c = corDaRampa(p, z);
    assert.ok(!pareceAgua(c), `${z} m saiu com cara de água: ${c}`);
  }
});

ok("num bloco costeiro, o zero continua sendo a virada", () => {
  const p = rampaDoRecorte(-60, 900);
  assert.ok(pareceAgua(corDaRampa(p, -1)), "−1 m devia ser água");
  assert.ok(!pareceAgua(corDaRampa(p, 1)), "+1 m devia ser terra");
});

console.log("\na costa: acima e abaixo do zero, medíveis");

// O caso que o recorte costeiro existe para responder: onde esta' o mar, e
// quanto sobe ou desce em relacao a ele. Os dois lados precisam de contraste
// PROPRIO -- esticar a faixa inteira de uma vez daria a metade submersa duas
// cores e a emersa dez, ou o contrario, conforme a proporcao do recorte.
ok("num bloco costeiro, os dois lados ganham contraste próprio", () => {
  const p = rampaDoRecorte(-60, 900);

  // submerso: -60 a -1 precisa variar
  const fundo = corDaRampa(p, -55);
  const beira = corDaRampa(p, -5);
  assert.ok(dist(fundo, beira) > 60,
            `a faixa submersa de 60 m variou só ${dist(fundo, beira)}`);

  // emerso: 0 a 900 precisa variar
  const praia = corDaRampa(p, 20);
  const alto = corDaRampa(p, 860);
  assert.ok(dist(praia, alto) > 100,
            `a faixa emersa de 900 m variou só ${dist(praia, alto)}`);
});

ok("a proporção do recorte não rouba cor de um dos lados", () => {
  // Bloco com 5 m de mar e 2000 m de serra: a faixa submersa e' 0,25% da
  // amplitude e mesmo assim tem que ser legivel como agua.
  const p = rampaDoRecorte(-5, 2000);
  assert.ok(pareceAgua(corDaRampa(p, -4)), "os 5 m de mar sumiram");
  assert.ok(!pareceAgua(corDaRampa(p, 4)), "a terra logo acima virou água");
});

console.log("\ncasos degenerados não derrubam nada");

ok("faixa invertida ou nula cai para a rampa absoluta", () => {
  for (const [lo, hi] of [[100, 100], [500, -500], [NaN, 10], [0, NaN]]) {
    const p = rampaDoRecorte(lo, hi);
    assert.ok(Array.isArray(p) && p.length >= 2, `${lo}..${hi} devolveu ${p?.length}`);
  }
});

ok("mesmo na faixa degenerada a virada no zero sobrevive", () => {
  const p = rampaDoRecorte(NaN, NaN);
  assert.ok(pareceAgua(corDaRampa(p, -1)));
  assert.ok(!pareceAgua(corDaRampa(p, 1)));
});

console.log("\nE5.3 — o estilo é aritmética, e não geometria");

const RIO = { minimo: -3114, maximo: 2224, p2: -1820, p98: 1180 };
const PADRAO = { percentis: true, adaptativa: true, faixas: true, multiploCurvas: 1 };

ok("o estilo depende só das quatro estatísticas e das quatro opções", () => {
  const a = calcularEstilo(RIO, PADRAO);
  const b = calcularEstilo({ ...RIO }, { ...PADRAO });
  assert.deepEqual(a.rampa, b.rampa);
  assert.equal(a.lo, b.lo);
  assert.equal(a.hi, b.hi);
  assert.equal(a.estratoM, b.estratoM);
  assert.equal(a.passoFaixaM, b.passoFaixaM);
});

ok("os percentis encolhem a faixa de cor para onde o terreno vive", () => {
  const com = calcularEstilo(RIO, PADRAO);
  const sem = calcularEstilo(RIO, { ...PADRAO, percentis: false });
  assert.equal(com.lo, RIO.p2);
  assert.equal(com.hi, RIO.p98);
  assert.equal(sem.lo, RIO.minimo);
  assert.equal(sem.hi, RIO.maximo);
  assert.ok(com.hi - com.lo < sem.hi - sem.lo, "a faixa devia encolher");
});

ok("a equidistância sai da faixa de cor, não da amplitude total", () => {
  // O DEFEITO QUE FAZIA AS CURVAS SUMIREM: 5.338 m de amplitude caem na regra
  // dos 1.000 m, e a terra emersa do Rio, de 0 a 800, ficava com UMA curva.
  const com = calcularEstilo(RIO, PADRAO);
  const sem = calcularEstilo(RIO, { ...PADRAO, percentis: false });
  assert.ok(com.estratoM < sem.estratoM,
            `percentis deviam afinar a equidistância: ${com.estratoM} vs ${sem.estratoM}`);
  const curvas = (RIO.p98 - RIO.p2) / com.estratoM;
  assert.ok(curvas >= 8, `só ${curvas.toFixed(1)} curvas na faixa do terreno`);
});

ok("o multiplicador afina e engrossa em torno do automático", () => {
  const base = calcularEstilo(RIO, PADRAO).estratoM;
  assert.ok(calcularEstilo(RIO, { ...PADRAO, multiploCurvas: 0.5 }).estratoM < base);
  assert.ok(calcularEstilo(RIO, { ...PADRAO, multiploCurvas: 2 }).estratoM > base);
});

ok("as faixas de cor ficam entre 8 e 24 em qualquer recorte", () => {
  for (const st of [
    RIO,
    { minimo: -5200, maximo: -4000, p2: -5100, p98: -4100 },
    { minimo: 618, maximo: 6074, p2: 1200, p98: 5600 },
    { minimo: -5, maximo: 30, p2: -3, p98: 25 },
  ]) {
    const e = calcularEstilo(st, PADRAO);
    const n = (e.hi - e.lo) / e.passoFaixaM;
    assert.ok(n >= 8 - 1e-9 && n <= 24 + 1e-9,
              `${st.p2}..${st.p98} deu ${n.toFixed(1)} faixas`);
  }
});

ok("desligar as faixas devolve rampa contínua, sem mudar a equidistância", () => {
  const com = calcularEstilo(RIO, PADRAO);
  const sem = calcularEstilo(RIO, { ...PADRAO, faixas: false });
  assert.equal(sem.passoFaixaM, 0);
  assert.equal(sem.estratoM, com.estratoM, "a curva não depende da faixa de cor");
});

ok("estatística degenerada não produz passo zero nem infinito", () => {
  for (const st of [
    { minimo: null, maximo: null, p2: null, p98: null },
    { minimo: 100, maximo: 100, p2: 100, p98: 100 },
    { minimo: NaN, maximo: NaN, p2: NaN, p98: NaN },
  ]) {
    const e = calcularEstilo(st, PADRAO);
    assert.ok(Number.isFinite(e.estratoM) && e.estratoM > 0, `estrato ${e.estratoM}`);
    assert.ok(Number.isFinite(e.passoFaixaM), `passo ${e.passoFaixaM}`);
    assert.ok(e.rampa.length >= 2);
  }
});

console.log(`\n  ${n} verificacoes\n`);
