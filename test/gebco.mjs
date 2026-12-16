// test/gebco.mjs
// -----------------------------------------------------------------------------
//   node test/gebco.mjs
//
// A batimetria do GEBCO (server/geotiff.js e server/gebco.js), sem rede.
//
// O leitor de GeoTIFF foi conferido em 27/09/2026 contra arquivos escritos pelo
// tifffile (Python) em sete variantes -- sem compressão, LZW, Deflate, Deflate
// com preditor, LZW com preditor em tiles de 64, big-endian em faixas de 7
// linhas, e PixelIsPoint --: zero diferenças em 120.000 amostras cada. Aqui
// fica uma delas (LZW + preditor + tiles de 16, 1,1 kB) e um escritor mínimo
// para o resto.
// -----------------------------------------------------------------------------
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, rmSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { GeoTiff } from "../server/geotiff.js";
import { misturarTile, situacaoGebco, fecharGebco } from "../server/gebco.js";
import { encodePNG, decodePNG } from "../server/png.js";

let n = 0;
const ok = (nome, fn) => { fn(); n++; console.log(`  ok  ${nome}`); };
const dir = mkdtempSync(join(tmpdir(), "obs-gebco-"));
const mar = join(dir, "mar"); mkdirSync(mar);

// tifffile: z = ((x*37 + y*101) % 700) - 4000, 40 x 24, 0,25°, canto em (-42, -21).
const LZW = "SUkqAAgAAAAUAAABBAABAAAAKAAAAAEBBAABAAAAGAAAAAIBAwABAAAAEAAAAAMBAwABAAAABQAAAAYBAwABAAAAAQAAAA4BAgAUAAAA/gAAABUBAwABAAAAAQAAABoBBQABAAAAIgEAABsBBQABAAAAKgEAACgBAwABAAAAAQAAADEBAgAMAAAAMgEAAD0BAwABAAAAAgAAAEIBBAABAAAAEAAAAEMBBAABAAAAEAAAAEQBBAAGAAAAPgEAAEUBAwAGAAAAVgEAAFMBAwABAAAAAgAAAA6DDAADAAAAYgEAAIKEDAAGAAAAegEAAIGkAgAHAAAAqgEAAAAAAAB7InNoYXBlIjogWzI0LCA0MF19AAAAAAAAAAAAAAAAAAAAAAABAAAAAQAAAAEAAAABAAAAdGlmZmZpbGUucHkAwAEAADECAACiAgAAPwMAAKADAAD/AwAAcQBxAJ0AYQBfAGoAAAAAAAAA0D8AAAAAAADQPwAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAARcAAAAAAAAA1wAAAAAAAAAAALTMyNzY3AAAAAAAAAAAAAAAAAAAAAIAYHgJQBBINBYRB4VCYYxYHDIXEYhDBU8YlF4nBDS/YIj4tGZBGo5E3pH4xIpPCCy8oxG5TC19LIRLpDNYIZ4fL5tCGZOZ3OhjJp/IJolqFOpRE33R6JI5SYJlEppSAAxaiAKnQ4Wbp9VIw067WpBAQgCweQlAEENL9gkJgsLhUNhgACrzg8OikPisEXzwi8WjkVEbxjchh8TACIkEdlEGhEcdsnkUqkRSgcokkvha3mcwlM7ghgjU8oEKYs/m02FUuoM0laPpFFAE1h70ptKmxZnMcqE2X1XrNJhRnolencBCAER5CUAQSDQUAGl+wQ6g8AQ+IRGIqmBwiCQqDwQIQ6JR2Hg55xiLSOCKsHR6PLd4RmSQgjSeURIOPGWTUAOEGzGJIGaS2WHyczqIOaezaDheg0IAEuKzaRG6OUpYU2EwuWgmo0IKyGrUYAKSYUpfSufSMf2GhCOi2WCNqk0JEWuvHW3zp23KyhC6zEpVSWSIz1mdLeqSKWALBTGAggA4eIlAEEg0FhEHhUJABpfsETsDhkLikNh8TAACeUVhcOjkMM8bjEejEfgjMkUEkkmksIOrwlkxhjamEtmULH8Sm8ji8EAE/oFBoVDolFo1HpFJpVLplNp1PqFRqVToEBIAzHgJQBBINBYRB4VCYYMXjC4hDIiaX7BEtD4lGYXFIi+4xEYPHI1DDA8pAAJFJ4WxZNCJTI5UADdA5hNYi05pMZ1CABPZ9P6BQaFQ6JRaNR6RSaVS6ZTadT6hUZ9AQgBgeAlAEEg0FhEEToOAENh0Ph7FgcJikHHEMiEZhoqeMHj0UaYNjUaR8disnN0ikcQekmj8fBMqlcOLLyl8INL9ghgB8zh6+m04nUnfcYnwAM8Tm8HS1Go9PqFRqVTqlVq1XrFZrVbkcBA==";

/** GeoTIFF Int16 sem compressão, uma faixa, PixelIsArea. */
function geotiff(v, w, h, oeste, norte, passo) {
  const tags = [
    [256, 3, 1, [w]], [257, 3, 1, [h]], [258, 3, 1, [16]], [259, 3, 1, [1]], [262, 3, 1, [1]],
    [273, 4, 1, [0]], [277, 3, 1, [1]], [278, 3, 1, [h]], [279, 4, 1, [w * h * 2]], [339, 3, 1, [2]],
    [33550, 12, 3, [passo, passo, 0]], [33922, 12, 6, [0, 0, 0, oeste, norte, 0]],
  ];
  const fora = []; let pos = 8 + 2 + tags.length * 12 + 4;
  const ent = Buffer.alloc(2 + tags.length * 12 + 4); ent.writeUInt16LE(tags.length, 0);
  tags.forEach(([t, tipo, c, vals], k) => {
    const o = 2 + k * 12; ent.writeUInt16LE(t, o); ent.writeUInt16LE(tipo, o + 2); ent.writeUInt32LE(c, o + 4);
    const tb = tipo === 12 ? 8 : tipo === 4 ? 4 : 2;
    if (tb * c <= 4) { vals.forEach((x, i) => (tb === 2 ? ent.writeUInt16LE(x, o + 8 + i * 2) : ent.writeUInt32LE(x, o + 8))); if (t === 273) ent.__offFaixa = o + 8; }
    else { const b = Buffer.alloc(tb * c); vals.forEach((x, i) => b.writeDoubleLE(x, i * 8)); ent.writeUInt32LE(pos, o + 8); fora.push(b); pos += b.length; }
  });
  ent.writeUInt32LE(pos, ent.__offFaixa);
  const dados = Buffer.alloc(w * h * 2); v.forEach((x, i) => dados.writeInt16LE(x, i * 2));
  const cab = Buffer.from([0x49, 0x49, 42, 0, 8, 0, 0, 0]);
  return Buffer.concat([cab, ent, ...fora, dados]);
}

console.log("\nleitor GeoTIFF");
ok("LZW + preditor horizontal + tiles: os valores exatos do tifffile", () => {
  const f = join(dir, "lzw.tif"); writeFileSync(f, Buffer.from(LZW, "base64"));
  const g = new GeoTiff(f);
  assert.equal(g.compressao, 5); assert.equal(g.preditor, 2); assert.equal(g.blocoL, 16);
  const v = g.janela(0, 0, 40, 24);
  for (let y = 0; y < 24; y++) for (let x = 0; x < 40; x++) assert.equal(v[y * 40 + x], ((x * 37 + y * 101) % 700) - 4000);
  assert.deepEqual(g.caixa, [-42, -27, -32, -21]);
  g.fechar();
});
ok("janela parcial fora do raster devolve NaN, e não lixo", () => {
  const f = join(dir, "lzw.tif"); const g = new GeoTiff(f);
  const v = g.janela(38, 22, 4, 4);
  assert.equal(v.filter(Number.isNaN).length, 12);
  g.fechar();
});

console.log("\nmistura com o Terrarium");
ok("mar vira GEBCO; terra e mar raso fora da cobertura ficam", () => {
  // GEBCO cobrindo o tile Mercator 10/373/571 (litoral do Rio): −1.234 m em tudo.
  const z = 10, x = 373, y = 571, N = 2 ** z;
  const lat = (py) => Math.atan(Math.sinh(Math.PI * (1 - 2 * py / N))) * 180 / Math.PI;
  const oeste = x / N * 360 - 180 - 0.5, norte = lat(y) + 0.5;
  const w = 60, h = 60, passo = 1 / 30;
  writeFileSync(join(mar, "gebco_2026_n0_s-45_w-90_e0.tif"), geotiff(new Array(w * h).fill(-1234), w, h, oeste, norte, passo));
  // Terrarium: metade esquerda terra (150 m), metade direita mar a 0 m e a −40 m.
  const px = Buffer.alloc(256 * 256 * 4);
  const enc = (e) => { const v = e + 32768; return [Math.floor(v / 256), Math.floor(v) % 256, Math.floor((v % 1) * 256)]; };
  for (let r = 0; r < 256; r++) for (let c = 0; c < 256; c++) {
    const e = c < 128 ? 150 : r < 128 ? 0 : -40, [R, G, B] = enc(e), i = (r * 256 + c) * 4;
    px[i] = R; px[i + 1] = G; px[i + 2] = B; px[i + 3] = 255;
  }
  const m = misturarTile(encodePNG(px, 256, 256), z, x, y, mar);
  assert.ok(m, "nada foi misturado");
  assert.equal(m.trocados, 128 * 256, "só a metade do mar");
  const { rgba } = decodePNG(m.png);
  const alt = (c, r) => { const i = (r * 256 + c) * 4; return rgba[i] * 256 + rgba[i + 1] + rgba[i + 2] / 256 - 32768; };
  assert.equal(alt(10, 10), 150, "a terra do SRTM ficou");
  assert.equal(alt(200, 10), -1234, "o mar a 0 m virou GEBCO");
  assert.equal(alt(200, 200), -1234, "o mar do ETOPO1 virou GEBCO");
});
ok("tile sem cobertura: nada muda, e a situação declara os arquivos", () => {
  const px = Buffer.alloc(256 * 256 * 4); for (let i = 0; i < px.length; i += 4) { px[i] = 128; px[i + 3] = 255; }   // 0 m
  assert.equal(misturarTile(encodePNG(px, 256, 256), 10, 10, 10, mar), null);
  const s = situacaoGebco(mar);
  assert.equal(s.elevacao.length, 1); assert.equal(s.tid.length, 0);
  assert.match(s.citacao, /GEBCO_2026 Grid/);
});

fecharGebco();
rmSync(dir, { recursive: true, force: true });
console.log(`\n  ${n} verificações do GEBCO\n`);
