// test/terrain-cobertura.mjs
// -----------------------------------------------------------------------------
//   node --experimental-strip-types test/terrain-cobertura.mjs
//
// A PRIMEIRA COBERTURA DO CAMINHO POR TILES VOLTA A SER MEDIDA. (E8.2)
//
// O defeito: "cobertura completa" era `index.count === (n−1)²·6`, escrita na E4.
// A E5.1 pôs saia e parede NO MESMO índice, e a conta nunca mais bateu -- todo
// tile tem saia ou parede nas quatro bordas. `firstCoverageMs` ficou nulo por
// duas etapas sem ninguém ver, porque nada o conferia. Apareceu na E8.2, quando
// o laboratório passou a esperar por ele e a passagem falhou em 120 s com o
// terreno perfeitamente desenhado na tela.
// -----------------------------------------------------------------------------

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { buildTileMesh } from "../src/terrain/pipeline/tileMesh.ts";
import { SyntheticSource } from "../src/terrain/sources/synthetic.ts";
import { triangulosDoTerreno } from "../src/terrain/resources/gpu.ts";

let n = 0;
const okA = async (nome, fn) => { await fn(); n++; console.log(`  ok  ${nome}`); };

const fonte = new SyntheticSource({ maxLevel: 4, tileSize: 16, amplitude: 1200 });
const AMOSTRAS = 9;

/** Malha de um filho, num recorte do tamanho do PAI: duas bordas de recorte, duas internas. */
async function malha(noDataEvery = 0) {
  const s = noDataEvery ? new SyntheticSource({ maxLevel: 4, tileSize: 16, amplitude: 1200, noDataEvery }) : fonte;
  const pai = { z: 2, x: 1, y: 1 }, filho = { z: 3, x: 2, y: 2 };
  const r = await s.read(filho, new AbortController().signal);
  return buildTileMesh({ payload: r.payload, coord: filho, region: s.describe(pai).bounds,
    origin: [0, 0, 0], samples: AMOSTRAS });
}

console.log("\ncobertura completa conta o TERRENO, não o índice inteiro");

await okA("tile sem buraco: o terreno tem exatamente (n−1)²·2 triângulos", async () => {
  const m = await malha();
  assert.ok(m.skirt?.triangulos > 0, "o caso não exercita a saia");
  assert.ok(m.wall?.triangulos > 0, "o caso não exercita a parede");
  assert.equal(triangulosDoTerreno(m), (AMOSTRAS - 1) ** 2 * 2);
});

await okA("E O CRITÉRIO ANTIGO NUNCA PASSAVA: o índice inteiro é maior que (n−1)²·6", async () => {
  // Não é teste de regressão do critério velho -- é o registro de por que ele
  // estava morto: com saia e parede no mesmo índice, a igualdade é impossível.
  const m = await malha();
  assert.ok(m.terrain.indice.length > (AMOSTRAS - 1) ** 2 * 6,
    "o índice só tem terreno; a premissa do defeito mudou");
});

await okA("tile com buraco de dado NÃO conta como cobertura completa", async () => {
  const m = await malha(7);
  assert.ok(triangulosDoTerreno(m) < (AMOSTRAS - 1) ** 2 * 2, "buraco contado como terreno completo");
});

await okA("a cena usa o terreno, e não o índice, para marcar a primeira cobertura", async () => {
  const cena = readFileSync(new URL("../src/terrain/adapters/tiledScene.ts", import.meta.url), "utf8");
  const linha = cena.split("\n").find(l => l.includes("this.firstCoverageMs??="));
  assert.ok(linha, "a marcação da primeira cobertura sumiu");
  assert.match(linha, /triangulosTerreno===\(this\.backend\.samples-1\)\*\*2\*2/);
  assert.ok(!/index\?\.count/.test(linha), "voltou a comparar o índice inteiro");
});

console.log("\na densidade da malha acompanha o tile, não um número fixo");

await okA("129 vértices por lado num tile de 256 px monta a malha completa (passo 2)", async () => {
  // O defeito: o teto era 65 fixo, e a malha densa do recorte padrão era
  // recusada em silêncio -- o recorte ficava em "montando o terreno" para sempre.
  const f = new SyntheticSource({ maxLevel: 4, tileSize: 256, amplitude: 800 });
  const pai = { z: 2, x: 1, y: 1 }, filho = { z: 3, x: 2, y: 2 };
  const r = await f.read(filho, new AbortController().signal);
  const m = buildTileMesh({ payload: r.payload, coord: filho, region: f.describe(pai).bounds, origin: [0, 0, 0], samples: 129 });
  assert.equal(triangulosDoTerreno(m), 128 * 128 * 2);
});

await okA("mais vértices que pixels + 1 continua recusado, com a razão na mensagem", async () => {
  const r = await fonte.read({ z: 3, x: 2, y: 2 }, new AbortController().signal);
  assert.throws(() => buildTileMesh({ payload: r.payload, coord: { z: 3, x: 2, y: 2 },
    region: fonte.describe({ z: 2, x: 1, y: 1 }).bounds, origin: [0, 0, 0], samples: 18 }), /18 vértices por lado num tile de 16 px/);
});

console.log(`\n  ${n} verificações da primeira cobertura\n`);
