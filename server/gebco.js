// server/gebco.js
// -----------------------------------------------------------------------------
// A BATIMETRIA DO GEBCO NO LUGAR DA DO ETOPO1. (27/09/2026)
// -----------------------------------------------------------------------------
// O relevo do projeto vem dos tiles Terrarium (AWS/Mapzen). Em terra eles são
// SRTM (~30 m); no mar são ETOPO1 -- 1 minuto de arco (~1,85 km), que no zoom
// do recorte aparece esticado em degraus. O GEBCO_2026 tem 15 segundos de arco
// (~460 m) e incorpora os levantamentos multifeixe do Seabed 2030: montes
// submarinos, cânions e dorsais que o ETOPO1 não resolve.
//
// A REGRA DA MISTURA, pixel a pixel no tile Terrarium:
//
//   GEBCO < 0  e  Terrarium ≤ 1 m   → GEBCO      (mar; inclui o mar costeiro
//                                                  que o Terrarium traz a 0 m)
//   qualquer outro caso             → Terrarium  (terra: o SRTM é mais fino
//                                                  que os 460 m do GEBCO)
//
// Os arquivos são GeoTIFF do próprio GEBCO -- os tiles de 90°x90° do pacote
// global, ou recortes do aplicativo de download --, colocados em data/gebco/
// pela pessoa (o site não serve a grade por tile, e o pacote global tem 4 GB).
// Qualquer .tif ali é lido por janela, sem carregar (server/geotiff.js). Um
// arquivo com "tid" no nome é a grade de TIPO DE FONTE, e não entra na mistura.
//
// Citação pedida pelo GEBCO: GEBCO Bathymetric Compilation Group 2026 (2026).
// The GEBCO_2026 Grid - a continuous terrain model for oceans and land at
// 15 arc-second intervals. doi:10.5285/4f68d5c7-45eb-f999-e063-7086abc036fa
// -----------------------------------------------------------------------------

import { existsSync, readdirSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { createHash } from "node:crypto";
import { GeoTiff } from "./geotiff.js";
import { decodePNG, encodePNG } from "./png.js";

export const DIR_GEBCO = () => resolve(process.env.OBS_GEBCO_DIR || join("data", "gebco"));
export const CITACAO_GEBCO = "GEBCO Bathymetric Compilation Group 2026 (2026). The GEBCO_2026 Grid - a continuous terrain model for oceans and land at 15 arc-second intervals. doi:10.5285/4f68d5c7-45eb-f999-e063-7086abc036fa";

let estado = null;   // { assinatura, elevacao: GeoTiff[], tid: GeoTiff[], em }

/**
 * Os GeoTIFFs presentes, abertos. Revisto a cada 30 s: arquivo novo na pasta
 * entra sem reiniciar o servidor, e a assinatura muda -- o que troca o
 * diretório do cache dos tiles misturados.
 */
export function arquivosGebco(dir = DIR_GEBCO()) {
  if (estado && estado.dir === dir && Date.now() - estado.em < 30000) return estado;
  const nomes = existsSync(dir) ? readdirSync(dir).filter((n) => /\.tiff?$/i.test(n)).sort() : [];
  const assinatura = createHash("sha1").update(nomes.map((n) => `${n}:${statSync(join(dir, n)).size}`).join("|")).digest("hex").slice(0, 12);
  if (estado && estado.dir === dir && estado.assinatura === assinatura) { estado.em = Date.now(); return estado; }
  for (const g of [...(estado?.elevacao ?? []), ...(estado?.tid ?? [])]) g.fechar();
  const elevacao = [], tid = [], erros = [];
  for (const n of nomes) {
    try { (/tid/i.test(n) ? tid : elevacao).push(new GeoTiff(join(dir, n))); }
    catch (e) { erros.push(`${n}: ${e.message}`); }
  }
  estado = { dir, assinatura, elevacao, tid, erros, em: Date.now() };
  return estado;
}

/** Fecha os arquivos abertos (teste; no Windows um arquivo aberto não sai da pasta). */
export function fecharGebco() {
  for (const g of [...(estado?.elevacao ?? []), ...(estado?.tid ?? [])]) g.fechar();
  estado = null;
}

/** Amostra bilinear de um conjunto de GeoTIFFs em (lon, lat); NaN fora. */
function amostrador(arquivos, oeste, sul, leste, norte) {
  // Uma janela por arquivo, lida uma vez para o tile inteiro.
  const janelas = [];
  for (const g of arquivos) {
    const [go, gs, gl, gn] = g.caixa;
    if (leste < go || oeste > gl || norte < gs || sul > gn) continue;
    const x0 = Math.max(0, Math.floor((oeste - g.oeste) / g.dx - 0.5) - 1);
    const x1 = Math.min(g.largura - 1, Math.ceil((leste - g.oeste) / g.dx - 0.5) + 1);
    const y0 = Math.max(0, Math.floor((g.norte - norte) / g.dy - 0.5) - 1);
    const y1 = Math.min(g.altura - 1, Math.ceil((g.norte - sul) / g.dy - 0.5) + 1);
    if (x1 < x0 || y1 < y0) continue;
    const w = x1 - x0 + 1, h = y1 - y0 + 1;
    janelas.push({ g, x0, y0, w, h, v: g.janela(x0, y0, w, h) });
  }
  return (lon, lat) => {
    for (const j of janelas) {
      // Centro da célula (i, j) em lon = oeste + (i + 0,5)·dx.
      const fx = (lon - j.g.oeste) / j.g.dx - 0.5 - j.x0, fy = (j.g.norte - lat) / j.g.dy - 0.5 - j.y0;
      if (fx < 0 || fy < 0 || fx > j.w - 1 || fy > j.h - 1) continue;
      const i = Math.min(j.w - 2, Math.floor(fx)), k = Math.min(j.h - 2, Math.floor(fy));
      const tx = fx - i, ty = fy - k;
      const a = j.v[k * j.w + i], b = j.v[k * j.w + i + 1], c = j.v[(k + 1) * j.w + i], d = j.v[(k + 1) * j.w + i + 1];
      if (![a, b, c, d].every(Number.isFinite)) {
        // Borda de dado: o vizinho mais próximo, em vez de inventar a média.
        const v = j.v[Math.round(fy) * j.w + Math.round(fx)];
        if (Number.isFinite(v)) return v;
        continue;
      }
      return (a * (1 - tx) + b * tx) * (1 - ty) + (c * (1 - tx) + d * tx) * ty;
    }
    return NaN;
  };
}

const altTerrarium = (r, g, b) => r * 256 + g + b / 256 - 32768;

/**
 * O tile Terrarium (PNG) com o mar trocado pelo GEBCO. Devolve `null` quando
 * nenhum arquivo cobre o tile ou quando nenhum pixel mudou -- quem chama
 * serve o original.
 *
 * Tile Mercator z/x/y, 256 px; o pixel (c, r) é amostrado no CENTRO.
 */
export function misturarTile(pngTerrarium, z, x, y, dir = DIR_GEBCO()) {
  const { elevacao } = arquivosGebco(dir);
  if (!elevacao.length) return null;
  const n = 2 ** z;
  const lonDe = (px) => (px / n) * 360 - 180;
  const latDe = (py) => Math.atan(Math.sinh(Math.PI * (1 - 2 * py / n))) * 180 / Math.PI;
  const oeste = lonDe(x), leste = lonDe(x + 1), norte = latDe(y), sul = latDe(y + 1);
  const amostra = amostrador(elevacao, oeste, sul, leste, norte);
  const { width: W, height: H, rgba } = decodePNG(pngTerrarium);
  let trocados = 0;
  for (let r = 0; r < H; r++) {
    const lat = latDe(y + (r + 0.5) / H);
    for (let c = 0; c < W; c++) {
      const i = (r * W + c) * 4;
      const e = altTerrarium(rgba[i], rgba[i + 1], rgba[i + 2]);
      if (e > 1) continue;
      const g = amostra(lonDe(x + (c + 0.5) / W), lat);
      if (!(g < 0)) continue;
      const v = Math.max(0, Math.min(65535.996, g + 32768));
      rgba[i] = Math.floor(v / 256); rgba[i + 1] = Math.floor(v) % 256; rgba[i + 2] = Math.floor((v % 1) * 256);
      trocados++;
    }
  }
  return trocados ? { png: encodePNG(rgba, W, H, { text: { fonte: "Terrarium + GEBCO_2026 (mar)" } }), trocados } : null;
}

/** Resumo para o painel e para /api/gebco. */
export function situacaoGebco(dir = DIR_GEBCO()) {
  const e = arquivosGebco(dir);
  const caixa = (g) => g.caixa.map((v) => Math.round(v * 1000) / 1000);
  return {
    assinatura: e.assinatura,
    elevacao: e.elevacao.map((g) => ({ arquivo: g.caminho.split(/[\\/]/).pop(), caixa: caixa(g), passoGraus: g.dx })),
    tid: e.tid.map((g) => ({ arquivo: g.caminho.split(/[\\/]/).pop(), caixa: caixa(g) })),
    erros: e.erros, citacao: CITACAO_GEBCO,
  };
}
