// test/terrain-placa.mjs
// -----------------------------------------------------------------------------
//   node --experimental-strip-types test/terrain-placa.mjs
//
// A folha da placa no subsolo do recorte (geometriaDaPlaca em
// src/terrain/adapters/camadaSismos.ts): mesma escala e mesmo zero dos
// hipocentros, presa à borda do recorte, triângulos só onde há placa.
// -----------------------------------------------------------------------------
import assert from "node:assert/strict";
import { geometriaDaPlaca } from "../src/terrain/adapters/camadaSismos.ts";
import { mercator } from "../src/bloco/sismos.ts";

let n = 0;
const ok = (nome, fn) => { fn(); n++; console.log(`  ok  ${nome}`); };
console.log("\nfolha da placa");

// 3 x 3 células de 0,05°, com um buraco no canto sudeste.
const placa = { regiao: "sam", nome: "América do Sul", versao: "t", oeste: -70.05, norte: -19.95, passo: 0.05, nx: 3, ny: 3,
  prof: [10, 20, 30, 15, 25, 35, 20, 30, null], profMinKm: 10, profMaxKm: 35, celulas: 8 };
const [x0, y0] = mercator(-70.0, -20.05), [x1, y1] = mercator(-69.95, -20.0);
const regiao = { min: [x0, y0], max: [x1, y1] };
const origem = [(x0 + x1) / 2, (y0 + y1) / 2, 0];
const escalaZ = 1000 * 1.06;

ok("z é a profundidade real vezes a escala dos hipocentros, para baixo", () => {
  const g = geometriaDaPlaca([placa], origem, regiao, escalaZ);
  assert.equal(g.pos.length / 3, 8, "8 células com valor, 8 vértices");
  const zs = []; for (let k = 2; k < g.pos.length; k += 3) zs.push(g.pos[k]);
  assert.deepEqual(zs, [10, 20, 30, 15, 25, 35, 20, 30].map((v) => -v * escalaZ));
});
ok("a margem é presa à borda do recorte: nenhum vértice fora da caixa", () => {
  const g = geometriaDaPlaca([placa], origem, regiao, escalaZ);
  for (let k = 0; k < g.pos.length; k += 3) {
    const x = g.pos[k] + origem[0], y = g.pos[k + 1] + origem[1];
    assert.ok(x >= x0 - 1e-6 && x <= x1 + 1e-6 && y >= y0 - 1e-6 && y <= y1 + 1e-6);
  }
});
ok("triângulos: quatro cantos dão dois, três cantos dão um, o buraco não é tapado", () => {
  const g = geometriaDaPlaca([placa], origem, regiao, escalaZ);
  // 4 quadrados: três completos (6 triângulos) e um com canto faltando (1).
  assert.equal(g.idx.length / 3, 7);
});
ok("a profundidade máxima conta só o que está DENTRO do recorte", () => {
  // A célula do noroeste (−70,05; −19,95) é margem, fora da caixa: 99 km ali
  // não pode aprofundar a moldura do subsolo. A borda da caixa conta (35).
  const comMargemFunda = { ...placa, prof: [99, ...placa.prof.slice(1)] };
  const g = geometriaDaPlaca([comMargemFunda], origem, regiao, escalaZ);
  assert.equal(g.maxKm, 35);
});
console.log(`\n  ${n} verificações da folha da placa\n`);
