// server/estradas.js
// -----------------------------------------------------------------------------
// AS ESTRADAS DO OPENSTREETMAP, NA GRADE DO PROJETO. (27/09/2026)
// -----------------------------------------------------------------------------
// O pedido: "dar um pouco mais de zoom e ver de perto estradas". A imagem de
// base é o Sentinel-2 a ~10 m por pixel: uma estrada de 6 a 10 m ocupa um
// pixel ou menos, e aproximar mais só aumenta o pixel. Estrada nítida em
// qualquer zoom é LINHA, não foto -- e a fonte aberta de linha é o OSM.
//
// A fonte é o OpenFreeMap (tiles vetoriais OpenMapTiles, sem chave). Os tiles
// dele são Web Mercator; a grade do projeto é WGS84 (nível 0 = dois tiles de
// 180°), a mesma das fronteiras. Esta rota converte: para cada tile WGS84 ela
// junta os tiles Mercator que o cobrem, lê a camada `transportation`, corta na
// caixa e devolve no MESMO formato binário das fronteiras (server/fronteiras.js)
// -- o cliente desenha com a mesma pirâmide, sem motor novo.
//
// O NÍVEL MERCATOR SAI DA LARGURA. Um tile WGS84 de nível Z tem 360/2^(Z+1)
// graus de largura; o Mercator de nível m tem 360/2^m. Com m = Z+1 os dois têm
// a mesma largura, e a altura Mercator (que encolhe com a latitude) só muda
// quantos tiles entram na coluna: 1 no equador, 2 a 60°.
//
// Cota (CLAUDE.md): cada tile Mercator é baixado UMA vez por versão do planeta
// e fica em data/tiles/ofm; o tile pronto também. O medidor é "openfreemap".
// -----------------------------------------------------------------------------

import { gunzipSync } from "node:zlib";
import { tileEmDisco, RAIZ_TILES } from "./tilesEmDisco.js";
import { lerMVT, lerGeometria, LINHA } from "./mvt.js";
import { simplificar, recortar, empacotarFronteiras } from "./fronteiras.js";
import { existsSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { join, dirname } from "node:path";

export const INDICE_OFM = "https://tiles.openfreemap.org/planet";

/** Até onde a grade do projeto pede estradas. 13 ≈ 2,4 km de tile. */
export const NIVEL_MAX_ESTRADAS = 13;
/** Abaixo disto não há estrada a mostrar que a fronteira já não mostre. */
export const NIVEL_MIN_ESTRADAS = 5;
/** O OpenFreeMap vai até o 14; acima, é o 14 cortado. */
const MERCATOR_MAX = 14;

/**
 * As classes do OpenMapTiles, em código de uma linha no binário. Começam em
 * 10 para não colidir com costa/país/estado (0, 1, 2) no mesmo formato.
 * `*_construction` cai na classe base; ferry, aerialway e afins ficam de fora.
 */
export const CLASSES_DE_VIA = {
  motorway: 10, trunk: 11, primary: 12, secondary: 13, tertiary: 14,
  minor: 15, service: 16, track: 17, rail: 18, transit: 18, path: 19,
};

export function classeDaVia(cls) {
  if (typeof cls !== "string") return null;
  const base = cls.replace(/_construction$/, "");
  return CLASSES_DE_VIA[base] ?? null;
}

/** Caixa [sul, oeste, norte, leste] de um tile WGS84 do projeto até o nível 13. */
export function caixaDoTile(z, y, x) {
  const nz = Number(z), ny = Number(y), nx = Number(x);
  if (![nz, ny, nx].every(Number.isInteger)) return null;
  if (nz < 0 || nz > NIVEL_MAX_ESTRADAS) return null;
  if (ny < 0 || ny >= 2 ** nz || nx < 0 || nx >= 2 ** (nz + 1)) return null;
  const lado = 180 / 2 ** nz;
  const norte = 90 - ny * lado;
  const oeste = nx * lado - 180;
  return [norte - lado, oeste, norte, oeste + lado];
}

const LAT_MERC = 85.0511287798066;
const yMerc = (lat, n) => {
  const l = Math.max(-LAT_MERC, Math.min(LAT_MERC, lat)) * Math.PI / 180;
  return (1 - Math.log(Math.tan(l) + 1 / Math.cos(l)) / Math.PI) / 2 * n;
};
const latDeY = (y, n) => Math.atan(Math.sinh(Math.PI * (1 - 2 * y / n))) * 180 / Math.PI;

/** Os tiles Mercator de nível m que cobrem a caixa. */
export function tilesMercatorDaCaixa([sul, oeste, norte, leste], m) {
  const n = 2 ** m, fora = [];
  if (sul >= LAT_MERC || norte <= -LAT_MERC) return fora;
  const x0 = Math.floor((oeste + 180) / 360 * n), x1 = Math.ceil((leste + 180) / 360 * n) - 1;
  const y0 = Math.floor(yMerc(norte, n)), y1 = Math.min(n - 1, Math.ceil(yMerc(sul, n)) - 1);
  for (let y = Math.max(0, y0); y <= y1; y++) for (let x = x0; x <= x1; x++) fora.push({ z: m, x: ((x % n) + n) % n, y });
  return fora;
}

/** Linhas de estrada de um tile Mercator, já em lng/lat. */
export function linhasDoTileMercator(pbf, t) {
  const n = 2 ** t.z, camadas = lerMVT(pbf, ["transportation"]);
  const linhas = [];
  for (const c of camadas) {
    for (const f of c.feicoes) {
      if (f.tipo !== LINHA) continue;
      const classe = classeDaVia(f.props.class);
      if (classe == null) continue;
      for (const parte of lerGeometria(f.geometria)) {
        if (parte.length < 2) continue;
        const pontos = parte.map(([gx, gy]) => [
          (t.x + gx / c.extent) / n * 360 - 180,
          latDeY(t.y + gy / c.extent, n),
        ]);
        let o = Infinity, l = -Infinity, s = Infinity, no = -Infinity;
        for (const [px, py] of pontos) { if (px < o) o = px; if (px > l) l = px; if (py < s) s = py; if (py > no) no = py; }
        linhas.push({ classe, pontos, bbox: [o, s, l, no] });
      }
    }
  }
  return linhas;
}

// -----------------------------------------------------------------------------
// O ÍNDICE DO PLANETA
// -----------------------------------------------------------------------------
// O endereço dos tiles traz a VERSÃO do planeta (ex.: 20260913_164504_pt) e
// muda a cada rodada do OpenFreeMap. Fixá-lo no código quebraria em semanas;
// lê-se do índice uma vez por dia, com o último conhecido em disco para o
// servidor subir sem rede.
let indice = null;   // { modelo, versao, em }
const ARQ_INDICE = () => join(RAIZ_TILES, "ofm", "indice.json");

export function versaoDoModelo(modelo) {
  const m = /\/planet\/([^/]+)\/\{z\}/.exec(modelo);
  return m ? m[1].replace(/[^A-Za-z0-9_.-]/g, "") : "desconhecida";
}

async function lerIndice(fetchImpl, medir) {
  if (indice && Date.now() - indice.em < 24 * 3600e3) return indice;
  try {
    const r = await medir(() => fetchImpl(INDICE_OFM, { signal: AbortSignal.timeout(15000) }));
    if (!r.ok) throw new Error(`índice OpenFreeMap HTTP ${r.status}`);
    const j = await r.json();
    const modelo = j?.tiles?.[0];
    if (typeof modelo !== "string" || !modelo.startsWith("https://")) throw new Error("índice OpenFreeMap sem endereço de tile");
    indice = { modelo, versao: versaoDoModelo(modelo), em: Date.now() };
    try { mkdirSync(dirname(ARQ_INDICE()), { recursive: true }); writeFileSync(ARQ_INDICE(), JSON.stringify(indice)); } catch { /* segue */ }
    return indice;
  } catch (e) {
    if (indice) return indice;
    if (existsSync(ARQ_INDICE())) { indice = JSON.parse(readFileSync(ARQ_INDICE(), "utf8")); return indice; }
    throw e;
  }
}

async function pbfDoTile(fetchImpl, medir, idx, t) {
  const url = idx.modelo.replace("{z}", t.z).replace("{x}", t.x).replace("{y}", t.y);
  try {
    return await tileEmDisco(`ofm/${idx.versao}/${t.z}/${t.x}/${t.y}.pbf`, async () => {
      const r = await medir(() => fetchImpl(url, { signal: AbortSignal.timeout(20000) }));
      // Oceano aberto: o servidor responde vazio. Não é erro.
      if (r.status === 204 || r.status === 404) throw new Error("vazio");
      if (!r.ok) throw new Error(`OpenFreeMap HTTP ${r.status}`);
      let buf = Buffer.from(await r.arrayBuffer());
      // Alguns servidores mandam o .pbf gzipado SEM Content-Encoding; o fetch
      // então não descomprime. A assinatura do gzip é 1f 8b.
      if (buf.length > 2 && buf[0] === 0x1f && buf[1] === 0x8b) buf = gunzipSync(buf);
      return buf;
    });
  } catch (e) {
    if (String(e?.message) === "vazio" || String(e?.message) === "tile vazio") return null;
    throw e;
  }
}

/**
 * O tile pronto, no formato das fronteiras. `medir` embrulha cada pedido de
 * rede no medidor de cota (budget.js).
 */
export async function construirTileDeEstradas(fetchImpl, medir, z, y, x) {
  const caixa = caixaDoTile(z, y, x);
  if (!caixa) throw Object.assign(new Error("tile fora da grade"), { status: 400 });
  const idx = await lerIndice(fetchImpl, medir);
  return tileEmDisco(`estradas-v1/${idx.versao}/${z}/${y}/${x}.bin`, async () => {
    const [sul, oeste, norte, leste] = caixa;
    const m = Math.max(0, Math.min(MERCATOR_MAX, Number(z) + 1));
    let todas = [];
    for (const t of tilesMercatorDaCaixa(caixa, m)) {
      const pbf = await pbfDoTile(fetchImpl, medir, idx, t);
      if (pbf) todas = todas.concat(linhasDoTileMercator(pbf, t));
    }
    // Meio pixel de tile de 512 px: o traço não perde forma, e o tile não
    // carrega vértice que a tela não mostra.
    const tol = 360 / (2 ** (Number(z) + 1) * 512) * 0.5;
    const margem = (leste - oeste) * 0.002;
    const cortadas = recortar(todas, [oeste, sul, leste, norte], margem)
      .map((l) => ({ classe: l.classe, pontos: simplificar(l.pontos, tol) }))
      .filter((l) => l.pontos.length >= 2);
    let pontos = 0;
    for (const l of cortadas) pontos += l.pontos.length;
    return empacotarFronteiras(cortadas, {
      z: Number(z), linhas: cortadas.length, pontos, mercator: m,
      versao: idx.versao, fonte: "OpenStreetMap via OpenFreeMap (OpenMapTiles)",
    });
  });
}

// -----------------------------------------------------------------------------
// O MESMO CANO SERVE À CAMADA DE ÁREA. (14/10/2026)
// -----------------------------------------------------------------------------
// `server/areas.js` lê park, landuse, landcover e water dos MESMOS tiles
// Mercator que as estradas. Exportar o índice do planeta e o leitor de tile em
// vez de duplicá-los tem uma consequência que importa: o arquivo em disco é um
// só, então ligar as duas camadas não dobra o tráfego nem a cota.
export { lerIndice as lerIndiceOFM, pbfDoTile as pbfDoTileOFM };
