// tools/dem-agulhas-regra.mjs
//   node --experimental-strip-types tools/dem-agulhas-regra.mjs
// Aplica removerAgulhas aos tiles do recorte padrao em z9..z12 e mede: quantos
// pixels mudam, o maximo/minimo da caixa antes e depois, e o desvio residual.
import { decodificarPng } from "./dem-agulhas.mjs";
import { removerAgulhas, pixelMercatorM } from "../src/terrain/core/agulhas.ts";
const [latS, lngO, latN, lngL] = [-24.14, -46.71, -23.60, -46.13];
const BASE = process.env.OBS_API ?? "http://127.0.0.1:3001";
for (const Z of [9, 10, 11, 12]) {
  const tx = (lng) => Math.floor((lng + 180) / 360 * 2 ** Z);
  const ty = (lat) => { const r = lat * Math.PI / 180; return Math.floor((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2 * 2 ** Z); };
  let px = 0, corr = 0, maxA = -1e9, minA = 1e9, maxD = -1e9, minD = 1e9, pior = 0;
  for (let x = tx(lngO); x <= tx(lngL); x++) for (let y = ty(latN); y <= ty(latS); y++) {
    const { w, h, alt } = decodificarPng(Buffer.from(await (await fetch(`${BASE}/api/terrain/${Z}/${y}/${x}`)).arrayBuffer()));
    for (const v of alt) { maxA = Math.max(maxA, v); minA = Math.min(minA, v); }
    const r = removerAgulhas(alt, w, h, pixelMercatorM(Z, -23.87)); const r2 = removerAgulhas(alt, w, h, pixelMercatorM(Z, -23.87)); r.corrigidos += r2.corrigidos;
    for (const v of alt) { maxD = Math.max(maxD, v); minD = Math.min(minD, v); }
    px += w * h; corr += r.corrigidos; pior = Math.max(pior, r.maiorDesvioM);
  }
  console.log(`z${Z} pixel ${pixelMercatorM(Z, -23.87).toFixed(0)} m, limiar ${(40 + Number(process.env.OBS_INCL ?? 1.5) * pixelMercatorM(Z, -23.87)).toFixed(0)} m: ${corr} de ${px} pixels (${(corr / px * 100).toFixed(3)}%), maior desvio ${pior.toFixed(0)} m | faixa ${minA.toFixed(0)}..${maxA.toFixed(0)} -> ${minD.toFixed(0)}..${maxD.toFixed(0)} m`);
}
