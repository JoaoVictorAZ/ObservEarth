// test/terrain-agulhas.mjs
// -----------------------------------------------------------------------------
//   node --experimental-strip-types test/terrain-agulhas.mjs
//
// AS AGULHAS DO DEM SAEM, O RELEVO FICA.
//
// Os números de referência vêm de tools/dem-agulhas.mjs no recorte de São
// Paulo: uma coluna de 7 pixels até +2018 m em z12, poços a -1616 m em terra.
// Um filtro de agulha tem dois modos de falhar, e os dois estão aqui: deixar
// passar a haste grossa, ou aparar pico e encosta de verdade.
// -----------------------------------------------------------------------------

import assert from "node:assert/strict";
import { removerAgulhas, pixelMercatorM, latDoCentroDoTile, FOLGA_M, LIMITE_INCLINACAO } from "../src/terrain/core/agulhas.ts";
import { semAgulhas } from "../src/bloco/relevoCalculo.ts";
import { TerrariumSource } from "../src/terrain/sources/terrarium.ts";

let n = 0;
const ok = async (nome, fn) => { await fn(); n++; console.log(`  ok  ${nome}`); };
const L = 64, P = 35; // tile pequeno, pixel de z12 em São Paulo

/** Encosta suave e ruidosa: relevo de verdade, em metros. */
function encosta() {
  const a = new Float32Array(L * L);
  for (let j = 0; j < L; j++) for (let i = 0; i < L; i++) a[j * L + i] = 700 + 4 * i + 8 * Math.sin(i * 1.7 + j * 2.3);
  return a;
}

console.log("\nagulhas do DEM");

await ok("A HASTE GROSSA SAI: coluna de 7 pixels a +2000 m, como a do tile 1522/2325", () => {
  const a = encosta(), antes = Float32Array.from(a);
  for (let j = 20; j < 27; j++) a[j * L + 30] += 2000;
  const r = removerAgulhas(a, L, L, P);
  assert.equal(r.corrigidos, 7);
  for (let j = 20; j < 27; j++) assert.ok(Math.abs(a[j * L + 30] - antes[j * L + 30]) < 30, `linha ${j} ficou em ${a[j * L + 30]}`);
});

await ok("o poço sai também: -1600 m em terra firme", () => {
  const a = encosta(); a[40 * L + 40] -= 1600;
  assert.equal(removerAgulhas(a, L, L, P).corrigidos, 1);
  assert.ok(a[40 * L + 40] > 600);
});

await ok("RELEVO REAL FICA: encosta a 45° e cone a 45° não perdem um pixel", () => {
  const rampa = new Float32Array(L * L), cone = new Float32Array(L * L);
  for (let j = 0; j < L; j++) for (let i = 0; i < L; i++) {
    rampa[j * L + i] = i * P; // inclinação 1 (45°) em x
    cone[j * L + i] = 1500 - Math.hypot(i - 32, j - 32) * P;
  }
  const r0 = Float32Array.from(rampa), c0 = Float32Array.from(cone);
  assert.equal(removerAgulhas(rampa, L, L, P).corrigidos, 0);
  assert.equal(removerAgulhas(cone, L, L, P).corrigidos, 0);
  assert.deepEqual(rampa, r0); assert.deepEqual(cone, c0);
});

await ok("degrau de falésia: os dois lados ficam, nenhum vira rampa", () => {
  const a = new Float32Array(L * L);
  for (let j = 0; j < L; j++) for (let i = 0; i < L; i++) a[j * L + i] = i < 32 ? 0 : 600;
  assert.equal(removerAgulhas(a, L, L, P).corrigidos, 0);
});

await ok("o limiar escala com o pixel: o mesmo desvio é agulha em z12 e relevo em z9", () => {
  const z12 = pixelMercatorM(12, -23.87), z9 = pixelMercatorM(9, -23.87);
  assert.ok(Math.abs(z12 - 35) < 1 && Math.abs(z9 - 280) < 2, `${z12} ${z9}`);
  const mk = () => { const a = encosta(); a[32 * L + 32] += 300; return a; };
  assert.equal(removerAgulhas(mk(), L, L, z12).corrigidos, 1);
  assert.equal(removerAgulhas(mk(), L, L, z9).corrigidos, 0);
  assert.equal(FOLGA_M + LIMITE_INCLINACAO * 35, 92.5);
});

await ok("pixel sem dado não é julgado nem entra na mediana", () => {
  const a = encosta(), v = new Uint8Array(L * L).fill(1);
  a[10 * L + 10] = -32768; v[10 * L + 10] = 0; // buraco de cobertura
  assert.equal(removerAgulhas(a, L, L, P, v).corrigidos, 0);
  assert.equal(a[10 * L + 10], -32768);
});

await ok("latitude do centro do tile: equador e São Paulo", () => {
  assert.ok(Math.abs(latDoCentroDoTile(1, 0) - 66.51) < 0.01);
  assert.ok(Math.abs(latDoCentroDoTile(12, 2325) + 23.685) < 0.001); // borda norte do recorte padrão
});

console.log("\nos dois motores aplicam o filtro");

/** Tile Terrarium RGBA a partir de metros. */
function rgba(alt) {
  const d = new Uint8ClampedArray(alt.length * 4);
  alt.forEach((h, k) => { const v = h + 32768; d[k * 4] = Math.floor(v / 256); d[k * 4 + 1] = Math.floor(v) % 256; d[k * 4 + 2] = Math.round((v % 1) * 256); d[k * 4 + 3] = 255; });
  return d;
}

await ok("GRADE: semAgulhas remove a haste antes da amostragem", () => {
  const a = encosta(); a[30 * L + 30] += 2000;
  const t = semAgulhas({ tile: { z: 12, x: 1522, y: 2325 }, dados: rgba(a), largura: L });
  assert.ok(Math.abs(t.valores[30 * L + 30] - (a[30 * L + 30] - 2000)) < 30);
});

await ok("TILES: TerrariumSource entrega o tile já sem a haste", async () => {
  const a = new Float32Array(256 * 256);
  for (let k = 0; k < a.length; k++) a[k] = 700 + (k % 256) * 2;
  a[100 * 256 + 100] += 2000;
  const d = rgba(a);
  const fonte = new TerrariumSource({ io: {
    acquire: async () => ({ status: 200, bytes: new Uint8Array(10) }),
    decode: async () => ({ width: 256, height: 256, rgba: d }),
  } });
  const r = await fonte.read({ z: 12, x: 1522, y: 2325 }, new AbortController().signal);
  assert.equal(r.kind, "data");
  assert.ok(r.payload.maxHeight < 1300, `máximo ${r.payload.maxHeight}: a haste passou`);
});

console.log(`\n  ${n} verificações das agulhas do DEM\n`);
