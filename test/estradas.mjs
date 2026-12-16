// test/estradas.mjs
// -----------------------------------------------------------------------------
//   node test/estradas.mjs
//
// As estradas do OpenStreetMap (server/estradas.js e server/mvt.js), sem rede:
// um codificador MVT mínimo aqui dentro monta tiles "transportation" e um
// fetch falso serve o índice e os tiles do OpenFreeMap.
//
// O leitor MVT foi conferido contra o de referência (@mapbox/vector-tile) em
// tiles reais -- ver o cabeçalho de server/mvt.js. Aqui fica o que protege
// contra regressão sem depender daqueles pacotes.
// -----------------------------------------------------------------------------
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const raiz = mkdtempSync(join(tmpdir(), "obs-estradas-"));
process.env.OBS_TILES_DIR = raiz;   // ANTES do import: RAIZ_TILES é lido na carga
const { lerMVT, lerGeometria } = await import("../server/mvt.js");
const est = await import("../server/estradas.js");
const { desempacotarFronteiras } = await import("../server/fronteiras.js");

let n = 0;
const ok = async (nome, fn) => { await fn(); n++; console.log(`  ok  ${nome}`); };

// ---- codificador protobuf/MVT mínimo -----------------------------------------
const varint = (v) => { const o = []; v = BigInt.asUintN(64, BigInt(v)); do { let b = Number(v & 0x7fn); v >>= 7n; if (v) b |= 0x80; o.push(b); } while (v); return o; };
const campo = (num, tipo) => varint(num * 8 + tipo);
const len = (num, bytes) => [...campo(num, 2), ...varint(bytes.length), ...bytes];
const str = (num, s) => len(num, [...Buffer.from(s, "utf8")]);
const zz = (v) => (v << 1) ^ (v >> 31);
const packed = (num, arr) => len(num, arr.flatMap(varint));
function linha(pts) {
  const g = [1 | (1 << 3), zz(pts[0][0]), zz(pts[0][1]), 2 | ((pts.length - 1) << 3)];
  for (let i = 1; i < pts.length; i++) g.push(zz(pts[i][0] - pts[i - 1][0]), zz(pts[i][1] - pts[i - 1][1]));
  return g;
}
/** feições: [{ classe, pts }]; valores extras testam int64 negativo. */
function tileMVT(feicoes, { nome = "transportation", extent = 4096 } = {}) {
  const classes = [...new Set(feicoes.map((f) => f.classe))];
  const valores = [...classes.map((c) => str(1, c)), [...campo(4, 0), ...varint(-50)]];
  const camada = [
    ...str(1, nome), ...campo(15, 0), ...varint(2),
    ...feicoes.flatMap((f) => len(2, [...packed(2, [0, classes.indexOf(f.classe), 1, classes.length]), ...campo(3, 0), ...varint(2), ...packed(4, linha(f.pts))])),
    ...str(3, "class"), ...str(3, "ele"),
    ...valores.flatMap((v) => len(4, v)),
    ...campo(5, 0), ...varint(extent),
  ];
  return Buffer.from([...len(3, [...str(1, "water"), ...campo(5, 0), ...varint(4096)]), ...len(3, camada)]);
}

console.log("\nleitor MVT");
await ok("camada, atributos (inclusive int64 negativo) e geometria de linha", () => {
  const b = tileMVT([{ classe: "primary", pts: [[0, 0], [100, 50], [200, 50]] }]);
  const [c] = lerMVT(b, ["transportation"]);
  assert.equal(c.nome, "transportation");
  assert.equal(c.feicoes.length, 1);
  assert.deepEqual(c.feicoes[0].props, { class: "primary", ele: -50 });
  assert.deepEqual(lerGeometria(c.feicoes[0].geometria), [[[0, 0], [100, 50], [200, 50]]]);
});
await ok("camadas fora do filtro são puladas", () => {
  const b = tileMVT([{ classe: "minor", pts: [[0, 0], [1, 1]] }]);
  assert.deepEqual(lerMVT(b, ["transportation"]).map((c) => c.nome), ["transportation"]);
  assert.equal(lerMVT(b).length, 2);
});

console.log("\ngrade e classes");
await ok("tile WGS84 do projeto: caixa certa, e fora da grade é recusado", () => {
  assert.deepEqual(est.caixaDoTile(0, 0, 1), [-90, 0, 90, 180]);
  const [s, o, no, l] = est.caixaDoTile(13, 3000, 5000);
  assert.ok(Math.abs((no - s) - 180 / 2 ** 13) < 1e-12 && Math.abs((l - o) - 180 / 2 ** 13) < 1e-12);
  assert.equal(est.caixaDoTile(14, 0, 0), null);
  assert.equal(est.caixaDoTile(3, 8, 0), null);
});
await ok("tiles Mercator da caixa: 1 no equador, mais em latitude alta", () => {
  const eq = est.tilesMercatorDaCaixa(est.caixaDoTile(10, 511, 1024), 11);
  const alto = est.tilesMercatorDaCaixa(est.caixaDoTile(10, 170, 1024), 11);   // ~60°N
  assert.ok(eq.length >= 1 && eq.length <= 2, `equador: ${eq.length}`);
  assert.ok(alto.length >= eq.length, `60°N: ${alto.length}`);
});
await ok("classes: *_construction cai na base; balsa fica de fora", () => {
  assert.equal(est.classeDaVia("motorway_construction"), est.CLASSES_DE_VIA.motorway);
  assert.equal(est.classeDaVia("ferry"), null);
  assert.ok(Object.values(est.CLASSES_DE_VIA).every((c) => c >= 10), "colide com costa/país/estado");
});
await ok("a versão sai do endereço do índice e não carrega caractere de caminho", () => {
  assert.equal(est.versaoDoModelo("https://tiles.openfreemap.org/planet/20260913_164504_pt/{z}/{x}/{y}.pbf"), "20260913_164504_pt");
  assert.equal(est.versaoDoModelo("https://x/planet/../../etc/{z}/{x}/{y}.pbf").includes("/"), false);
});

console.log("\nrota de ponta a ponta, com fetch falso");
await ok("monta o tile, grava em disco, e o segundo pedido não vai à rede", async () => {
  // Tile WGS84 nível 9 sobre Cabo Frio; a estrada cruza o tile Mercator todo.
  const z = 9, y = Math.floor((90 - -22.82) / (180 / 2 ** z)), x = Math.floor((-42.16 + 180) / (180 / 2 ** z));
  const pedidos = [];
  const fetchFalso = async (url) => {
    pedidos.push(String(url));
    if (String(url) === est.INDICE_OFM) return new Response(JSON.stringify({ tiles: ["https://tiles.openfreemap.org/planet/v1_teste/{z}/{x}/{y}.pbf"] }));
    return new Response(tileMVT([
      { classe: "motorway", pts: [[0, 2048], [4096, 2048]] },
      { classe: "ferry", pts: [[0, 0], [4096, 4096]] },
    ]));
  };
  const medir = (fn) => fn();
  const buf = await est.construirTileDeEstradas(fetchFalso, medir, z, y, x);
  const { linhas, meta } = desempacotarFronteiras(buf);
  assert.ok(linhas.length >= 1, "nenhuma estrada");
  assert.ok(linhas.every((l) => l.classe === est.CLASSES_DE_VIA.motorway), "a balsa passou");
  const [s, o, no, l] = est.caixaDoTile(z, y, x);
  const m = (l - o) * 0.01;
  for (const li of linhas) for (const [px, py] of li.pontos) assert.ok(px >= o - m && px <= l + m && py >= s - m && py <= no + m, "ponto fora do tile");
  assert.equal(meta.versao, "v1_teste");
  assert.ok(existsSync(join(raiz, "estradas-v1", "v1_teste", String(z), String(y), `${x}.bin`)), "não gravou em disco");
  const antes = pedidos.length;
  await est.construirTileDeEstradas(fetchFalso, medir, z, y, x);
  assert.equal(pedidos.length, antes, "o segundo pedido foi à rede");
});

rmSync(raiz, { recursive: true, force: true });
console.log(`\n  ${n} verificações das estradas\n`);
