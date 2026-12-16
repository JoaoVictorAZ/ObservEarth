// test/fundo-do-mar.mjs
// -----------------------------------------------------------------------------
// O MAR EM ZERO GANHA O FUNDO DO ANCESTRAL -- e nada mais muda. (15/10/2026)
// -----------------------------------------------------------------------------
// O provedor de relevo devolve, do nível 11 em diante, tiles de mar constantes
// em zero (medido no cache: 49 de 1.575, todos ao sul do Rio). O recorte 3D
// vive do 11 ao 13 e mostrava o mar como um plano no nível da água. Ver
// server/fundoDoMar.js. Este teste fixa a regra estreita do preenchimento:
// só o zero, só onde o ancestral diz mar, e com o valor dele.
// -----------------------------------------------------------------------------

import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { fundoDoAncestral, contarZeros, LIMIAR_DO_MAR_M } from "../server/fundoDoMar.js";
import { encodePNG, decodePNG } from "../server/png.js";

let n = 0, mal = 0;
const ok = async (nome, fn) => {
  try { await fn(); n++; console.log("  ok  " + nome); }
  catch (e) { mal++; console.log("  X   " + nome + " :: " + e.message); }
};

const S = 256;
function tile(fn) {
  const rgba = new Uint8Array(S * S * 4);
  for (let r = 0; r < S; r++) for (let c = 0; c < S; c++) {
    const v = Math.max(0, Math.min(65535.996, fn(c, r) + 32768));
    const i = (r * S + c) * 4, inteiro = Math.floor(v);
    rgba[i] = inteiro >> 8; rgba[i + 1] = inteiro & 255; rgba[i + 2] = Math.floor((v - inteiro) * 256) & 255; rgba[i + 3] = 255;
  }
  return Buffer.from(encodePNG(rgba, S, S));
}
const alturas = (png) => {
  const { rgba } = decodePNG(png);
  const a = new Float32Array(S * S);
  for (let i = 0; i < a.length; i++) a[i] = rgba[i * 4] * 256 + rgba[i * 4 + 1] + rgba[i * 4 + 2] / 256 - 32768;
  return a;
};

// Ancestral no nível 10: rampa de -50 m (oeste) a -150 m (leste), com uma
// ilha de terra (+40 m) que cobre o quadrante noroeste com folga -- a
// bilinear da borda do quadrante ainda lê terra.
const ANC = { z: 10, x: 386, y: 580 };
const anc = tile((c, r) => (c < 80 && r < 80 ? 40 : -50 - 100 * (c / (S - 1))));
const lerDe = (mapa) => async (z, y, x) => {
  const p = mapa[`${z}/${y}/${x}`];
  if (!p) throw new Error(`ausente ${z}/${y}/${x}`);
  return p;
};
const ler = lerDe({ [`${ANC.z}/${ANC.y}/${ANC.x}`]: anc });

console.log("\no tile de mar em zero");

await ok("um tile inteiro em zero no nível 12 recebe o fundo do nível 10", async () => {
  // O tile 12 (x=1546, y=2322) é o quarto (2,2) do ancestral 10/386/580.
  const z = 12, x = ANC.x * 4 + 2, y = ANC.y * 4 + 2;
  const r = await fundoDoAncestral(tile(() => 0), z, y, x, ler);
  assert.ok(r, "nada foi trocado");
  assert.equal(r.trocados, S * S);
  assert.deepEqual(r.niveis, [10]);
  const a = alturas(r.png);
  // O pixel c do filho fica em u = (2 + (c+0.5)/256)/4 * 256 - 0.5 do ancestral.
  for (const c of [0, 100, 255]) {
    const u = ((2 + (c + 0.5) / S) / 4) * S - 0.5;
    const esperado = -50 - 100 * (u / (S - 1));
    assert.ok(Math.abs(a[128 * S + c] - esperado) < 0.05, `coluna ${c}: ${a[128 * S + c]} contra ${esperado}`);
  }
});

await ok("a franja de -0,04 m em volta do zero conta como zero", async () => {
  const z = 12, x = ANC.x * 4 + 3, y = ANC.y * 4 + 3;
  const r = await fundoDoAncestral(tile((c) => (c % 2 ? -0.04 : 0)), z, y, x, ler);
  assert.ok(r && r.trocados === S * S, `trocou ${r?.trocados}`);
});

console.log("\no que NÃO muda");

await ok("onde o ancestral é terra, o zero fica (praia não vira mar)", async () => {
  // Quarto (0,0) do ancestral: a ilha de +40 m cobre o quarto inteiro.
  const z = 12, x = ANC.x * 4, y = ANC.y * 4;
  const r = await fundoDoAncestral(tile(() => 0), z, y, x, ler);
  assert.ok(r === null, `o zero sobre terra virou mar em ${r?.trocados} pixels`);
});

await ok("terra e fundo medido no próprio tile não são tocados", async () => {
  const z = 12, x = ANC.x * 4 + 2, y = ANC.y * 4 + 2;
  // metade de cima: terra a 12 m; metade de baixo: fundo medido a -30 m; uma
  // faixa no meio em zero.
  const orig = tile((c, r) => (r < 100 ? 12 : r < 140 ? 0 : -30));
  const r = await fundoDoAncestral(orig, z, y, x, ler);
  assert.ok(r, "a faixa em zero não foi preenchida");
  const a = alturas(r.png), b = alturas(orig);
  for (let p = 0; p < S * S; p++) {
    const linha = Math.floor(p / S);
    if (linha < 100 || linha >= 140) assert.equal(a[p], b[p], `pixel ${p} mudou`);
    else assert.ok(a[p] < LIMIAR_DO_MAR_M, `pixel ${p} ficou em ${a[p]}`);
  }
});

await ok("nível 10 ou abaixo não é tocado: lá o provedor tem fundo", async () => {
  assert.ok((await fundoDoAncestral(tile(() => 0), 10, ANC.y, ANC.x, ler)) === null);
});

await ok("menos de 1% em zero não paga a leitura do ancestral", async () => {
  let leu = 0;
  const contar = async (...a) => { leu++; return ler(...a); };
  const r = await fundoDoAncestral(tile((c, r) => (r === 0 && c < 100 ? 0 : -20)), 12, ANC.y * 4, ANC.x * 4 + 1, contar);
  assert.ok(r === null, "trocou"); assert.equal(leu, 0);
});

await ok("ancestral ausente: desce para o próximo nível, e sem nenhum devolve null", async () => {
  const z = 12, x = ANC.x * 4 + 2, y = ANC.y * 4 + 2;
  // só o nível 8 existe: rampa constante de -400 m
  const n8 = tile(() => -400);
  const r = await fundoDoAncestral(tile(() => 0), z, y, x, lerDe({ [`8/${y >> 4}/${x >> 4}`]: n8 }));
  assert.ok(r && r.niveis[0] === 8, "não desceu para o 8");
  assert.ok(Math.abs(alturas(r.png)[0] + 400) < 0.01);
  assert.ok((await fundoDoAncestral(tile(() => 0), z, y, x, lerDe({}))) === null, "sem ancestral nenhum, trocou");
});

await ok("contarZeros conta o zero e a franja, e só eles", () => {
  const { rgba } = decodePNG(tile((c) => (c < 10 ? 0 : c < 20 ? -0.03 : c < 30 ? 0.2 : -5)));
  assert.equal(contarZeros(rgba), 20 * S);
});

// -----------------------------------------------------------------------------
// O DADO REAL, quando o cache do projeto está presente (não entra no git).
// -----------------------------------------------------------------------------
const D = fileURLToPath(new URL("../data/tiles/terrarium", import.meta.url));
const real = [[13, 3112, 4640], [10, 388, 580]].map(([z, x, y]) => `${D}/${z}/${x}/${y}.png`);
if (real.every(existsSync)) {
  console.log("\no tile medido ao sul do Rio (cache local)");
  await ok("13/3112/4640, inteiro em zero, sai com o fundo do nível 10 (-73 a -87 m)", async () => {
    const lerReal = async (z, y, x) => readFileSync(`${D}/${z}/${x}/${y}.png`);
    const png = readFileSync(real[0]);
    assert.equal(contarZeros(decodePNG(png).rgba), S * S, "o tile do cache não é mais o tile zerado");
    const r = await fundoDoAncestral(png, 13, 4640, 3112, lerReal);
    const a = alturas(r.png);
    let mn = Infinity, mx = -Infinity;
    for (const v of a) { if (v < mn) mn = v; if (v > mx) mx = v; }
    assert.ok(mn > -95 && mx < -65, `fundo ${mn.toFixed(1)}..${mx.toFixed(1)} m`);
  });
} else {
  console.log("\n  (cache local ausente: o caso real ao sul do Rio fica de fora)");
}

console.log(mal ? `\n  ${mal} FALHA(S)\n` : `\n  ${n} verificacoes\n`);
process.exit(mal ? 1 : 0);
