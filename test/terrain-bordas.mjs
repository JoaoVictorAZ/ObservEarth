// test/terrain-bordas.mjs
// -----------------------------------------------------------------------------
//   node --experimental-strip-types test/terrain-bordas.mjs
//
// E5.1 — "zero frestas nos casos de referência de níveis adjacentes; bordas com
// mesma altitude dentro da tolerância declarada da fonte/quantização".
//
// A fresta é o buraco que aparece onde dois tiles em níveis diferentes se
// encontram: o fino desenha o relevo com o dobro das amostras do grosso, as
// duas superfícies discordam ao longo da borda comum, e dá para ver o fundo do
// mundo pelo vão. A saia é uma cortina vertical pendurada em cada borda para
// tapar isso.
//
// O teste central NÃO é estrutural. Verificar que a cortina existe é fácil e
// não prova nada: uma cortina curta demais é uma cortina que não tapa. O que
// vale é MEDIR a discordância real entre pai e filho sobre um terreno com
// várias frequências e conferir que a saia de quem está mais alto cobre o vão
// em todos os casos.
//
// A escolha de quem cobre importa e não é simétrica: se o tile A está mais alto
// que o B naquele ponto, o vão vai de hB até hA, e quem tem que alcançá-lo é a
// cortina de A. A de B pendura abaixo de hB e não ajuda em nada.
// -----------------------------------------------------------------------------

import assert from "node:assert/strict";
import { buildTileMesh, SAIA_PISO_M, SAIA_FATOR } from "../src/terrain/pipeline/tileMesh.ts";
import { makePayload } from "../src/terrain/sources/implicit.ts";
import { SyntheticSource } from "../src/terrain/sources/synthetic.ts";
import { WORLD_METERS } from "../src/terrain/core/spatial.ts";

let n = 0;
const ok = (nome, fn) => { fn(); n++; console.log(`  ok  ${nome}`); };

const S = 128;

/**
 * Campo de referência com SETE OITAVAS, de 2.000 km a 600 m.
 *
 * Um seno só seria um teste fácil: superfície suave discorda pouco entre
 * níveis, e qualquer saia passaria. O conteúdo de alta frequência é exatamente
 * o que o tile grosso não consegue representar, e portanto é o que gera fresta.
 */
function relevo(X, Y) {
  let v = 0;
  for (const [L, A] of [[2.0e6, 900], [5.0e5, 420], [1.2e5, 260], [3.0e4, 150], [8.0e3, 80], [2.0e3, 40], [6.0e2, 18]]) {
    v += A * Math.sin(2 * Math.PI * X / L + L) * Math.cos(2 * Math.PI * Y / (L * 0.83) + 1.7);
  }
  return v;
}

const MUNDO = { space: "EPSG:3857+height", min: [-WORLD_METERS, -WORLD_METERS, -32768], max: [WORLD_METERS, WORLD_METERS, 32768] };

function carga(z, x, y, campo = relevo, mascara = null) {
  const span = WORLD_METERS / 2 ** z;
  const west = (x / 2 ** z - 0.5) * WORLD_METERS, north = (0.5 - y / 2 ** z) * WORLD_METERS;
  const hs = new Float32Array(S * S), v = new Uint8Array(S * S).fill(1);
  for (let r = 0; r < S; r++) for (let c = 0; c < S; c++) {
    hs[r * S + c] = campo(west + span * (c + 0.5) / S, north - span * (r + 0.5) / S);
    if (mascara) v[r * S + c] = mascara(c / (S - 1), r / (S - 1)) ? 1 : 0;
  }
  return makePayload(`${z}/${x}/${y}`, S, hs, v);
}
const malha = (z, x, y, amostras = 33, campo, mascara, regiao = MUNDO) =>
  buildTileMesh({ payload: carga(z, x, y, campo, mascara), coord: { z, x, y }, region: regiao, origin: [0, 0, 0], samples: amostras });

console.log("\na cortina existe, e é a continuação da superfície");

ok("cada lado ganha n vértices de saia, pendurados na profundidade declarada", () => {
  const N = 9, m = malha(7, 40, 45, N);
  // n² do terreno + quatro lados × (uma tira de base + uma tira de topo de
  // parede). A tira de topo é o que deixa a decisão "isto é parede" válida no
  // quadrilátero inteiro — ver a nota em `tileMesh.ts`.
  assert.equal(m.terrain.vertices, N * N + 8 * N, "contagem de vértices fora do previsto");
  assert.ok(m.skirt.profundidadeM > 0);
  // O lado norte é a primeira tira depois do terreno.
  for (let k = 0; k < N; k++) {
    const cima = k, baixo = N * N + k;
    assert.equal(m.terrain.saia[baixo], 1, "a base do lado interno devia ser saia de LOD");
    assert.ok(Math.abs(m.terrain.posicao[baixo * 3] - m.terrain.posicao[cima * 3]) < 1e-6, "a cortina saiu do lugar em x");
    assert.ok(Math.abs(m.terrain.posicao[baixo * 3 + 1] - m.terrain.posicao[cima * 3 + 1]) < 1e-6, "a cortina saiu do lugar em y");
    const queda = m.terrain.posicao[cima * 3 + 2] - m.terrain.posicao[baixo * 3 + 2];
    assert.ok(Math.abs(queda - m.skirt.profundidadeM) < 1e-3, `caiu ${queda}, esperado ${m.skirt.profundidadeM}`);
  }
});

ok("a cortina copia altitude e normal do vértice de cima", () => {
  const N = 9, m = malha(7, 40, 45, N);
  for (let k = 0; k < N; k++) {
    const cima = k, baixo = N * N + k;
    // Altitude própria pintaria um degrau de hipsometria na borda de cada tile.
    assert.equal(m.terrain.altitude[baixo], m.terrain.altitude[cima], "a cortina ganhou cor própria");
    for (let c = 0; c < 3; c++) {
      assert.equal(m.normals[baixo * 3 + c], m.normals[cima * 3 + c], "a cortina ganhou sombreado próprio");
    }
  }
});

ok("as faces da cortina não entram no cálculo das normais do terreno", () => {
  // Terreno perfeitamente plano: toda normal do terreno tem que ser (0,0,1).
  // Se as faces verticais da saia fossem somadas, a borda inteira sairia
  // inclinada e o tile ganharia um anel escuro justamente onde a saia existe
  // para não se ver nada.
  const N = 9, m = malha(7, 40, 45, N, () => 500);
  for (let i = 0; i < N * N; i++) {
    assert.ok(Math.abs(m.normals[i * 3 + 2] - 1) < 1e-9,
      `normal do terreno inclinada no vértice ${i}: z=${m.normals[i * 3 + 2]}`);
  }
});

ok("terreno plano ainda recebe a saia mínima", () => {
  const m = malha(7, 40, 45, 9, () => 500);
  assert.equal(m.skirt.profundidadeM, SAIA_PISO_M,
    "sem piso, um tile plano ficaria sem cortina — e a fresta por meio pixel continuaria aberta");
});

console.log("\na saia de LOD não é a parede do bloco");

ok("lado que coincide com a borda do recorte não emite cortina", () => {
  const N = 9;
  const span = WORLD_METERS / 2 ** 7;
  const west = (40 / 2 ** 7 - 0.5) * WORLD_METERS, north = (0.5 - 45 / 2 ** 7) * WORLD_METERS;
  // Recorte que termina exatamente na borda oeste e sul do tile: dois lados
  // viram borda externa, dois continuam com vizinho.
  const regiao = { space: "EPSG:3857+height", min: [west, north - span, -32768], max: [west + span * 4, north + span * 4, 32768] };
  const preso = malha(7, 40, 45, N, undefined, null, regiao);
  const solto = malha(7, 40, 45, N);
  assert.equal(solto.skirt.triangulos, 4 * (N - 1) * 2, "tile interno devia ter cortina nos quatro lados");
  assert.equal(solto.wall.triangulos, 0, "tile interno não tem borda de recorte e não pode ter parede");
  assert.equal(preso.skirt.triangulos, 2 * (N - 1) * 2, "os dois lados na borda do recorte ainda emitem cortina");
  assert.equal(preso.skirt.vertices, 2 * N, "a contagem de vértices de saia não acompanhou os lados emitidos");
  // E o que era cortina virou PAREDE nos outros dois, na mesma quantidade.
  assert.equal(preso.wall.triangulos, 2 * (N - 1) * 2, "os lados de borda deviam ter virado parede");
  assert.ok([...preso.terrain.saia].some(v => v === 3), "faltou a base marcada como parede");
  assert.ok(![...solto.terrain.saia].some(v => v === 3), "tile interno ganhou base de parede");
  // Mas o BUFFER continua do mesmo tamanho: é o que deixa o pool da GPU
  // reaproveitar VBO entre tiles de borda e de interior.
  assert.equal(preso.terrain.vertices, solto.terrain.vertices, "o buffer mudou de tamanho entre borda e interior");
});

ok("buraco no DEM não ganha cortina pendurada", () => {
  const N = 9;
  // Metade leste sem dado.
  const m = malha(7, 40, 45, N, undefined, (u) => u < 0.5);
  const esperadoSeCheio = 4 * (N - 1) * 2;
  assert.ok(m.skirt.triangulos < esperadoSeCheio,
    "emitiu cortina sobre ausência de dado — uma parede flutuando sobre buraco");
  assert.ok(m.skirt.triangulos > 0, "não sobrou cortina nenhuma no lado que tem dado");
});

ok("a esfera contém a saia sem afundar o centro", () => {
  // Duas exigências, e a primeira versão atendia só uma. `TiledScene` aponta a
  // câmera pelo `center.z` da esfera ao chegar o primeiro tile; centrá-la no
  // conjunto com a cortina baixaria o alvo meia amplitude, vezes o exagero.
  const N = 17, m = malha(7, 41, 45, N);
  const [cx, cy, cz] = m.terrainSphere.center;
  let min = Infinity, max = -Infinity;
  for (let i = 0; i < N * N; i++) { const z = m.terrain.posicao[i * 3 + 2]; min = Math.min(min, z); max = Math.max(max, z); }
  assert.ok(Math.abs(cz - (min + max) / 2) < 1e-3,
    `o centro afundou: ${cz} contra ${(min + max) / 2} do terreno`);
  for (let i = 0; i < m.terrain.vertices; i++) {
    const d = Math.hypot(m.terrain.posicao[i * 3] - cx, m.terrain.posicao[i * 3 + 1] - cy, m.terrain.posicao[i * 3 + 2] - cz);
    assert.ok(d <= m.terrainSphere.radius + 1e-6,
      `vértice ${i} a ${d} m, fora da esfera de ${m.terrainSphere.radius} m`);
  }
});

console.log("\nzero frestas entre níveis adjacentes (a medição)");

/** Altura da malha ao longo de uma borda vertical, interpolada em y. */
function perfil(m, N, leste) {
  const pts = [];
  for (let r = 0; r < N; r++) {
    const i = leste ? r * N + (N - 1) : r * N;
    pts.push([m.terrain.posicao[i * 3 + 1], m.terrain.posicao[i * 3 + 2]]);
  }
  return pts.sort((a, b) => a[0] - b[0]);
}
function emY(pts, y) {
  if (y <= pts[0][0]) return pts[0][1];
  if (y >= pts[pts.length - 1][0]) return pts[pts.length - 1][1];
  for (let i = 1; i < pts.length; i++) {
    if (y <= pts[i][0]) { const [y0, h0] = pts[i - 1], [y1, h1] = pts[i]; return h0 + (h1 - h0) * (y - y0) / (y1 - y0); }
  }
  return pts[pts.length - 1][1];
}
const bordaX = (z, x) => ((x + 1) / 2 ** z - 0.5) * WORLD_METERS;

ok("a saia de quem está mais alto cobre o vão em todos os pares pai/filho", () => {
  let casos = 0, estouros = 0, piorRazao = 0, piorFresta = 0, piorEm = "";
  for (const N of [9, 17, 33, 65]) {
    for (let k = 0; k < 12; k++) {
      const z = 6 + (k % 5), lado = 2 ** z;
      // `x` ÍMPAR de propósito: só então o vizinho a leste em nível z−1 começa
      // exatamente na borda leste deste tile. Com x par, o tile grosso engloba
      // este em vez de fazer fronteira com ele, e não há borda comum para medir.
      const x = 3 + 2 * ((k * 7) % Math.floor((lado - 8) / 2));
      const y = 3 + (k * 11) % (lado - 6);
      // O vizinho a leste, um nível mais GROSSO: cobre o dobro de chão.
      const zg = z - 1, xg = Math.floor((x + 1) / 2), yg = Math.floor(y / 2);
      if (Math.abs(bordaX(zg, xg - 1) - bordaX(z, x)) > 1) continue;   // não compartilham borda
      const fino = malha(z, x, y, N), grosso = malha(zg, xg, yg, N);
      const a = perfil(fino, N, true), b = perfil(grosso, N, false);
      const y0 = Math.max(a[0][0], b[0][0]), y1 = Math.min(a[a.length - 1][0], b[b.length - 1][0]);
      if (!(y1 > y0)) continue;
      casos++;
      for (let t = 0; t <= 200; t++) {
        const yy = y0 + (y1 - y0) * t / 200;
        const ha = emY(a, yy), hb = emY(b, yy), d = Math.abs(ha - hb);
        // A cortina de quem está MAIS ALTO é a única que pode tapar o vão.
        const cobertura = ha > hb ? fino.skirt.profundidadeM : grosso.skirt.profundidadeM;
        if (d > cobertura) estouros++;
        if (d / cobertura > piorRazao) { piorRazao = d / cobertura; piorFresta = d; piorEm = `z=${z} n=${N}`; }
      }
    }
  }
  assert.ok(casos >= 40, `poucos pares de referência: ${casos}`);
  assert.equal(estouros, 0, `${estouros} pontos com fresta aberta — a saia ficou curta`);
  console.log(`      ${casos} pares · pior fresta ${piorFresta.toFixed(1)} m` +
    ` = ${(piorRazao * 100).toFixed(1)}% da saia (${piorEm}) · fator ${SAIA_FATOR}`);
  assert.ok(piorRazao < 0.75, `margem apertada demais: ${piorRazao.toFixed(3)} da saia`);
});

console.log("\nmesmo nível: a borda discorda, e o quanto é medido");

// Dois tiles do MESMO nível também discordam: cada um amostra o próprio PNG, e
// os pixels de borda dos dois são chão diferente, meio pixel para cada lado. A
// tolerância "declarada da fonte" não cobre isso -- a quantização do Terrarium
// é de 1/256 m, três ordens de grandeza abaixo do que se mede aqui. É
// declividade real, não erro de codificação, e só um halo resolveria.
ok("a discordância entre vizinhos de mesmo nível é declividade, e a saia a cobre", () => {
  let pior = 0, piorRazao = 0, estouros = 0, casos = 0;
  const N = 33;
  for (let k = 0; k < 16; k++) {
    const z = 6 + (k % 5), lado = 2 ** z;
    const x = 3 + (k * 7) % (lado - 6), y = 3 + (k * 11) % (lado - 6);
    const a = malha(z, x, y, N), b = malha(z, x + 1, y, N);
    casos++;
    for (let r = 0; r < N; r++) {
      const ia = r * N + (N - 1), ib = r * N;
      const ha = a.terrain.posicao[ia * 3 + 2], hb = b.terrain.posicao[ib * 3 + 2];
      const d = Math.abs(ha - hb), cobertura = ha > hb ? a.skirt.profundidadeM : b.skirt.profundidadeM;
      if (d > cobertura) estouros++;
      if (d > pior) pior = d;
      piorRazao = Math.max(piorRazao, d / cobertura);
    }
  }
  assert.equal(estouros, 0, "a saia não cobriu nem o degrau de mesmo nível");
  assert.ok(pior > 0.00390625, "sem degrau nenhum: o campo de teste ficou liso demais para medir alguma coisa");
  console.log(`      ${casos} pares de mesmo nível · pior degrau ${pior.toFixed(1)} m` +
    ` = ${(piorRazao * 100).toFixed(1)}% da saia · quantização Terrarium: 0,0039 m`);
});

const okA = async (nome, fn) => { await fn(); n++; console.log(`  ok  ${nome}`); };

// -----------------------------------------------------------------------------
// A FRESTA DA PAREDE DO RECORTE. (23/09/2026)
//
// A saia de um tile desce a amplitude dele; a parede do recorte desce até o
// piso. Onde dois tiles vizinhos se encontram EM CIMA da borda do recorte, os
// topos das duas paredes não coincidem, e o vão entre elas ia do terreno até o
// piso -- muito além do alcance da saia. Na tela: uma fenda vertical
// atravessando a parede inteira (`docs/evidencias/bloco-padrao/lupa-fenda.png`).
// -----------------------------------------------------------------------------

const PAREDE_BASE = 3, PAREDE_TOPO = 2, SAIA_BASE = 1;

/** Quantos vértices de cada papel a malha tem. 0 = terreno, 1 = saia, 2/3 = parede. */
function papeis(m) {
  const conta = { terreno: 0, saiaBase: 0, paredeTopo: 0, paredeBase: 0 };
  for (const v of m.terrain.saia) {
    if (v === 0) conta.terreno++;
    else if (v === SAIA_BASE) conta.saiaBase++;
    else if (v === PAREDE_TOPO) conta.paredeTopo++;
    else if (v === PAREDE_BASE) conta.paredeBase++;
  }
  return conta;
}

/** Malha de um tile dentro de um recorte, com controle de quais lados são borda. */
async function malhaEm(coord, regiaoDe) {
  const fonte = new SyntheticSource({ maxLevel: 5, tileSize: 32, amplitude: 900 });
  const r = await fonte.read(coord, new AbortController().signal);
  return buildTileMesh({ payload: r.payload, coord, region: fonte.describe(regiaoDe).bounds,
    origin: [0, 0, 0], samples: 9 });
}

await okA("TILE DE BORDA: as cortinas internas de oeste e sul descem até o piso", async () => {
  // O tile (3,2,2) dentro do recorte do pai (2,1,1): o norte e o oeste dele
  // caem na borda do recorte; o sul e o leste são internos.
  const m = await malhaEm({ z: 3, x: 2, y: 2 }, { z: 2, x: 1, y: 1 });
  const c = papeis(m);
  // Dois lados de borda (parede de verdade) + o sul interno, que agora também
  // vai ao piso. Sobra o leste como saia curta.
  assert.equal(c.paredeBase, 9 * 3, `base de parede em ${c.paredeBase} vértices`);
  assert.equal(c.saiaBase, 9, "o leste deveria continuar saia curta");
  assert.ok(m.wall.triangulos > 0 && m.skirt.triangulos > 0);
});

await okA("A CORTINA EXISTE UMA VEZ POR JUNÇÃO: o leste nunca emite", async () => {
  // Se os dois lados de uma junção emitissem, haveria duas superfícies no
  // mesmo plano disputando profundidade -- pisca-pisca no lugar da fresta.
  const a = await malhaEm({ z: 3, x: 2, y: 2 }, { z: 2, x: 1, y: 1 });   // borda norte+oeste
  const b = await malhaEm({ z: 3, x: 3, y: 3 }, { z: 2, x: 1, y: 1 });   // borda sul+leste
  // No tile do canto sudeste, o oeste e o sul: o sul é borda (parede) e o
  // oeste é interno e vira cortina até o piso. O leste é borda.
  assert.equal(papeis(b).saiaBase, 9, "sobra exatamente um lado de saia curta (o norte)");
  assert.equal(papeis(a).saiaBase, 9);
});

await okA("TILE DO MIOLO não ganha cortina nenhuma até o piso", async () => {
  // Dentro do recorte a saia basta: ela cobre a discordância entre vizinhos,
  // que é de metros, e não a parede inteira. Cortina até o piso ali seria
  // geometria escondida sem função.
  const m = await malhaEm({ z: 4, x: 5, y: 5 }, { z: 2, x: 1, y: 1 });
  const c = papeis(m);
  assert.equal(c.paredeBase, 0, "tile do miolo emitiu parede");
  assert.equal(c.saiaBase, 9 * 4, "os quatro lados deveriam ser saia curta");
  assert.equal(m.wall.triangulos, 0);
});

await okA("a cortina de borda é marcada como PAREDE nos dois vértices do quadrilátero", async () => {
  // O topo precisa ser a CÓPIA marcada (2), e não o vértice de terreno (0):
  // com 0 no topo e 3 na base, a marca interpola e a metade de cima da parede
  // sairia pintada de hipsometria em vez de estrato.
  const m = await malhaEm({ z: 3, x: 2, y: 2 }, { z: 2, x: 1, y: 1 });
  const c = papeis(m);
  assert.equal(c.paredeTopo, c.paredeBase + c.saiaBase,
    "cada lado tem uma tira de topo; a de baixo é que muda de papel");
});

console.log(`\n  ${n} verificacoes de borda\n`);
