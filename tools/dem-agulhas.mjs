// tools/dem-agulhas.mjs
// -----------------------------------------------------------------------------
//   node tools/dem-agulhas.mjs [latSul lngOeste latNorte lngLeste] [--z 12]
//
// MEDE AS AGULHAS DO DEM ANTES DE QUALQUER FILTRO.
//
// As capturas do recorte padrão mostram hastes finas subindo centenas de
// metros, nos DOIS motores (grade e tiles) -- então o defeito está no dado, não
// na malha. Antes de filtrar, este instrumento conta: quantos pixels destoam
// da mediana dos 8 vizinhos, por quanto, e se vêm isolados (agulha) ou em
// grupo (relevo de verdade: crista, pico, borda de falésia).
//
// Lê do backend local (/api/terrain/z/y/x, porta 3001), que guarda em disco.
// -----------------------------------------------------------------------------

import zlib from "node:zlib";

const args = process.argv.slice(2);
const zi = args.indexOf("--z");
const Z = zi >= 0 ? Number(args[zi + 1]) : 12;
const nums = args.filter((a, i) => i !== zi && i !== zi + 1).map(Number);
const [latS, lngO, latN, lngL] = nums.length === 4 ? nums : [-24.14, -46.71, -23.60, -46.13];
const BASE = process.env.OBS_API ?? "http://127.0.0.1:3001";

/** PNG RGB/RGBA 8 bits, sem entrelaçamento -- o que o Terrarium serve. */
export function decodificarPng(buf) {
  let p = 8, w = 0, h = 0, tipo = 0; const idat = [];
  while (p < buf.length) {
    const len = buf.readUInt32BE(p), t = buf.toString("latin1", p + 4, p + 8);
    const d = buf.subarray(p + 8, p + 8 + len);
    if (t === "IHDR") { w = d.readUInt32BE(0); h = d.readUInt32BE(4); tipo = d[9]; if (d[8] !== 8 || d[12] !== 0) throw new Error("PNG fora do esperado"); }
    else if (t === "IDAT") idat.push(d);
    p += 12 + len;
  }
  const bpp = tipo === 6 ? 4 : tipo === 2 ? 3 : 0; if (!bpp) throw new Error(`tipo de cor ${tipo}`);
  const raw = zlib.inflateSync(Buffer.concat(idat)), linha = w * bpp, out = new Uint8Array(w * h * bpp);
  for (let y = 0; y < h; y++) {
    const f = raw[y * (linha + 1)], src = y * (linha + 1) + 1, dst = y * linha;
    for (let i = 0; i < linha; i++) {
      const x = raw[src + i], a = i >= bpp ? out[dst + i - bpp] : 0, b = y ? out[dst - linha + i] : 0, c = i >= bpp && y ? out[dst - linha + i - bpp] : 0;
      let v;
      if (f === 0) v = x; else if (f === 1) v = x + a; else if (f === 2) v = x + b; else if (f === 3) v = x + ((a + b) >> 1);
      else { const pp = a + b - c, pa = Math.abs(pp - a), pb = Math.abs(pp - b), pc = Math.abs(pp - c); v = x + (pa <= pb && pa <= pc ? a : pb <= pc ? b : c); }
      out[dst + i] = v & 255;
    }
  }
  const alt = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) alt[i] = out[i * bpp] * 256 + out[i * bpp + 1] + out[i * bpp + 2] / 256 - 32768;
  return { w, h, alt };
}

// Importado por tools/dem-agulhas-regra.mjs só pelo decodificador: a medição
// abaixo roda apenas quando este arquivo é o chamado.
if (import.meta.url.endsWith("/" + process.argv[1].replace(/\\/g, "/").split("/").pop())) await medir();
async function medir() {
const tx = (lng) => Math.floor((lng + 180) / 360 * 2 ** Z);
const ty = (lat) => { const r = lat * Math.PI / 180; return Math.floor((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2 * 2 ** Z); };

const desvios = []; const limiares = [50, 100, 200, 400];
const contagem = Object.fromEntries(limiares.map((l) => [l, { total: 0, isolados: 0 }]));
let pixels = 0, tiles = 0; const piores = [];
for (let x = tx(lngO); x <= tx(lngL); x++) for (let y = ty(latN); y <= ty(latS); y++) {
  const r = await fetch(`${BASE}/api/terrain/${Z}/${y}/${x}`);
  if (!r.ok) { console.log(`  tile ${Z}/${x}/${y}: HTTP ${r.status}`); continue; }
  const { w, h, alt } = decodificarPng(Buffer.from(await r.arrayBuffer())); tiles++;
  const res = new Float32Array(w * h); // desvio assinado da mediana dos 8 vizinhos
  for (let j = 1; j < h - 1; j++) for (let i = 1; i < w - 1; i++) {
    const v = []; for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) if (di || dj) v.push(alt[(j + dj) * w + i + di]);
    v.sort((a, b) => a - b); res[j * w + i] = alt[j * w + i] - (v[3] + v[4]) / 2; pixels++;
  }
  for (let j = 1; j < h - 1; j++) for (let i = 1; i < w - 1; i++) {
    const d = res[j * w + i], a = Math.abs(d); desvios.push(a);
    for (const l of limiares) if (a > l) {
      contagem[l].total++;
      // isolado: nenhum vizinho desvia no mesmo sentido por mais de metade
      let viz = 0; for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) if ((di || dj) && Math.sign(res[(j + dj) * w + i + di]) === Math.sign(d) && Math.abs(res[(j + dj) * w + i + di]) > l / 2) viz++;
      if (viz <= 1) contagem[l].isolados++;
    }
    if (a > 100) piores.push({ d: Math.round(d), h: Math.round(alt[j * w + i]), tile: `${x}/${y}`, i, j });
  }
}
desvios.sort((a, b) => a - b);
const q = (p) => desvios[Math.min(desvios.length - 1, Math.floor(p * desvios.length))].toFixed(1);
console.log(`\nz${Z}, ${tiles} tiles, ${pixels} pixels internos`);
console.log(`|desvio da mediana 3x3|: p50 ${q(0.5)} m · p99 ${q(0.99)} m · p99,9 ${q(0.999)} m · p99,99 ${q(0.9999)} m · máx ${desvios.at(-1).toFixed(0)} m`);
for (const l of limiares) console.log(`  > ${String(l).padStart(3)} m: ${String(contagem[l].total).padStart(5)} pixels, ${contagem[l].isolados} isolados (≤1 vizinho no mesmo sentido)`);
piores.sort((a, b) => Math.abs(b.d) - Math.abs(a.d));
console.log("piores:", piores.slice(0, 8).map((p) => `${p.d > 0 ? "+" : ""}${p.d} m (h ${p.h}) @${p.tile}:${p.i},${p.j}`).join(" | "));
}
