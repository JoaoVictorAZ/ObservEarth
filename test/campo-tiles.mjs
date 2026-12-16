// test/campo-tiles.mjs
// -----------------------------------------------------------------------------
// O CAMPO EM TILES: o mesmo dado, pintado na resolução da tela. (15/10/2026)
// -----------------------------------------------------------------------------
// Ver server/campoTiles.js. O que este arquivo fixa: a interpolação não inventa
// extremo nem pinta onde o dado falta; a borda de classe cai onde o valor
// interpolado cruza o limiar, e não no degrau de 0,25 grau da grade; e o tile
// tem a orientação e a convenção de pixel dos tiles de base.
// -----------------------------------------------------------------------------

import assert from "node:assert/strict";
import { amostrar, renderizarTileDoCampo, caixaDoTileDoCampo, tileDoCampoValido, NIVEL_MAX_CAMPO } from "../server/campoTiles.js";
import { FIELDS, pintarValor } from "../server/fields.js";
import { decodePNG } from "../server/png.js";

let n = 0, mal = 0;
const ok = (nome, fn) => {
  try { fn(); n++; console.log("  ok  " + nome); }
  catch (e) { mal++; console.log("  X   " + nome + " :: " + e.message); }
};

// Grade no formato do GFS: coluna 0 em -180, linha 0 em +90, passo 360/ni.
function grade(ni, nj, fn) {
  const passo = 360 / ni, values = new Float32Array(ni * nj);
  for (let j = 0; j < nj; j++) for (let i = 0; i < ni; i++) values[j * ni + i] = fn(-180 + i * passo, 90 - j * passo);
  return { values, ni, nj };
}

console.log("\na interpolação");

ok("nos pontos da grade devolve o valor medido", () => {
  const g = grade(1440, 721, (lng, lat) => lng * 0.1 + lat);
  for (const [lng, lat] of [[-43.25, -22.75], [0, 0], [179.75, 45.5]]) {
    const v = amostrar(g.values, g.ni, g.nj, lng, lat);
    assert.ok(Math.abs(v - (lng * 0.1 + lat)) < 1e-4, `${lng},${lat}: ${v}`);
  }
});

ok("entre os pontos nunca sai do intervalo dos quatro vizinhos (sem extremo inventado)", () => {
  // degrau de 0 a 100: a Catmull-Rom pura passaria de 100 e de 0 perto dele
  const g = grade(1440, 721, (lng) => (lng >= 10 ? 100 : 0));
  for (let lng = 9.4; lng < 10.6; lng += 0.013) {
    const v = amostrar(g.values, g.ni, g.nj, lng, 5.1);
    assert.ok(v >= 0 && v <= 100, `lng ${lng.toFixed(3)}: ${v}`);
  }
});

ok("a longitude dá a volta: 180 e -180 são o mesmo lugar", () => {
  const g = grade(1440, 721, (lng, lat) => Math.sin((lng * Math.PI) / 180) + lat * 0.01);
  const a = amostrar(g.values, g.ni, g.nj, 179.9, 10), b = amostrar(g.values, g.ni, g.nj, -180.1, 10);
  assert.ok(Math.abs(a - b) < 1e-6, `${a} vs ${b}`);
});

ok("dado faltando não é pintado: NaN em volta devolve NaN", () => {
  const g = grade(1440, 721, (lng) => (lng > 50 && lng < 51 ? NaN : 20));
  assert.ok(Number.isNaN(amostrar(g.values, g.ni, g.nj, 50.5, 0)));
  // na borda do buraco, o valor que existe -- e não uma mistura com NaN
  const v = amostrar(g.values, g.ni, g.nj, 49.9, 0);
  assert.ok(Number.isFinite(v) && Math.abs(v - 20) < 1e-6, `borda: ${v}`);
});

console.log("\no tile");

ok("a borda de classe cai onde o valor cruza o limiar, e não no degrau da grade", () => {
  // Chuva crescendo com a longitude: 1 mm exatamente em lng = 0,61 -- no meio
  // de uma célula de 0,25 grau (0,50 a 0,75). O PNG global poria a borda num
  // dos cantos da célula; o tile tem que pô-la em 0,61.
  const spec = FIELDS.precip;
  // Linear de propósito: numa rampa linear a Catmull-Rom é exata, e o cruzamento
  // do limiar tem um lugar só. (Abaixo do piso o pixel é transparente.)
  const g = grade(1440, 721, (lng) => (lng - 0.61) * 4 + 1);
  // nível 8: tile de 0,703 grau; x tal que o tile cubra lng 0 a 0,70
  const z = 8, lado = 180 / 2 ** z, x = Math.floor(180 / lado), y = Math.floor(90 / lado) - 1;
  const { oeste } = caixaDoTileDoCampo(z, y, x);
  const { rgba } = decodePNG(renderizarTileDoCampo(spec, g, z, y, x).png);
  const linha = 128;
  const cor = (i) => rgba.slice((linha * 256 + i) * 4, (linha * 256 + i) * 4 + 4).join(",");
  let borda = -1;
  for (let i = 1; i < 256; i++) if (cor(i) !== cor(i - 1)) { const lng = oeste + (i / 256) * lado; if (Math.abs(lng - 0.61) < 0.05) borda = lng; }
  assert.ok(borda > 0, "a borda de 1 mm não apareceu perto de 0,61");
  assert.ok(Math.abs(borda - 0.61) < 2 * lado / 256, `borda em ${borda.toFixed(4)}, esperada 0,61`);
});

ok("cada pixel tem a cor que pintarValor dá ao valor interpolado", () => {
  const spec = FIELDS.temp2m;
  const g = grade(1440, 721, (lng, lat) => 25 - Math.abs(lat) * 0.5 + Math.sin(lng / 10) * 3);
  const { rgba } = decodePNG(renderizarTileDoCampo(spec, g, 4, 6, 10).png);
  const { oeste, norte, lado } = caixaDoTileDoCampo(4, 6, 10);
  const esperado = new Uint8Array(4);
  for (const [i, j] of [[0, 0], [17, 200], [255, 255], [128, 64]]) {
    const v = amostrar(g.values, g.ni, g.nj, oeste + ((i + 0.5) / 256) * lado, norte - ((j + 0.5) / 256) * lado);
    pintarValor(spec, v, esperado, 0);
    assert.deepEqual([...rgba.slice((j * 256 + i) * 4, (j * 256 + i) * 4 + 4)], [...esperado], `pixel ${i},${j}`);
  }
});

ok("o norte sai no topo", () => {
  const spec = FIELDS.temp2m;
  const g = grade(1440, 721, (lng, lat) => lat);   // a temperatura É a latitude
  const z = 2, y = 1, x = 3;
  const { rgba } = decodePNG(renderizarTileDoCampo(spec, g, z, y, x).png);
  const { norte, lado } = caixaDoTileDoCampo(z, y, x);
  const esperado = new Uint8Array(4);
  for (const j of [0, 255]) {
    pintarValor(spec, norte - ((j + 0.5) / 256) * lado, esperado, 0);
    assert.deepEqual([...rgba.slice((j * 256 + 128) * 4, (j * 256 + 128) * 4 + 4)], [...esperado], `linha ${j}`);
  }
});

ok("a grade de tiles é a do projeto, e o teto é o declarado", () => {
  assert.ok(tileDoCampoValido(0, 0, 1) && !tileDoCampoValido(0, 1, 0) && !tileDoCampoValido(0, 0, 2));
  assert.ok(tileDoCampoValido(NIVEL_MAX_CAMPO, 0, 0) && !tileDoCampoValido(NIVEL_MAX_CAMPO + 1, 0, 0));
  const c = caixaDoTileDoCampo(1, 0, 3);
  assert.deepEqual([c.oeste, c.norte, c.lado], [90, 90, 90]);
});

const { FONTE_CAMPO, lerUrlDeCampo, urlDoTileDeCampo } = await import("../src/campoTiles.ts");
ok("contrato: FONTE_CAMPO é a do servidor, e a URL de tile é a da rota", () => {
  assert.equal(FONTE_CAMPO.nivelMax, NIVEL_MAX_CAMPO);
  assert.equal(FONTE_CAMPO.tilePx, 256);
  const c = lerUrlDeCampo("/api/fields/precip?date=2026-10-15&hour=3");
  assert.deepEqual(c, { campo: "precip", date: "2026-10-15", hour: "3" });
  assert.equal(urlDoTileDeCampo(c, { z: 9, y: 200, x: 300 }), "/api/fields/precip/tile/9/200/300?date=2026-10-15&hour=3");
  assert.equal(lerUrlDeCampo("MODIS_Terra_CorrectedReflectance_TrueColor"), null);
  assert.equal(lerUrlDeCampo("/api/fields/precip.png"), null);
});

console.log(mal ? `\n  ${mal} FALHA(S)\n` : `\n  ${n} verificacoes\n`);
process.exit(mal ? 1 : 0);
