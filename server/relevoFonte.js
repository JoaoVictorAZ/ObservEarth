// server/relevoFonte.js
// -----------------------------------------------------------------------------
// DE ONDE VEM A ALTITUDE. (14/10/2026)
// -----------------------------------------------------------------------------
// O projeto lê relevo de UMA fonte desde o começo: os tiles Terrarium do AWS
// Open Data, que são SRTM a ~30 m empacotados em PNG. O §3.1 do
// docs/PLANO-OSM.md apontou o Copernicus DEM GLO-30 como degrau seguinte e
// deixou escrito, com todas as letras, que ninguém tinha requisitado o
// endereço. Hoje foi requisitado, e as três fontes foram MEDIDAS uma contra a
// outra antes de qualquer linha desta rota existir.
//
// -----------------------------------------------------------------------------
// O QUE A MEDIÇÃO DISSE — e ela desmente a expectativa
// -----------------------------------------------------------------------------
// 1. CONTRA A ALTITUDE PUBLICADA DAS ESTAÇÕES DO INMET (59 estações nos 14
//    graus quadrados de maior densidade, medida de 14/10/2026):
//
//        Copernicus GLO-30   viés +2,1 m   MAE 8,1 m   p90 13,6 m
//        Terrarium (SRTM)    viés +4,1 m   MAE 7,5 m   p90 13,0 m
//
//    O Copernicus fica mais perto em 46% das estações. Ou seja: em altitude de
//    ponto os dois EMPATAM. Trocar a fonte por causa de exatidão vertical
//    seria trocar por nada, e é importante que isso esteja escrito aqui.
//
// 2. EM DETALHE FINO, na mesma grade de 1 segundo de arco, o Copernicus leva:
//    |laplaciano| médio 1,48x o do Terrarium na escarpa da Serra do Mar, 1,21x
//    na Mantiqueira, 1,34x na Chapada Diamantina — com a MESMA forma geral
//    (mesmo mínimo, máximo e desvio padrão) e sem pagar em agulha (o filtro do
//    projeto corrigiu 0 pixels no Copernicus contra 1 de 92 m no Terrarium).
//    Isso importa porque o sombreado do mapa é uma DERIVADA da altitude, e
//    derivada amplifica exatamente a faixa em que o Copernicus ganha.
//
// 3. O FABDEM é outra coisa, e é o maior achado. Ele é o Copernicus com
//    floresta e construção REMOVIDAS. Sobre floresta fechada perto de Manaus,
//    medido em janela de 8 km:
//
//        rugosidade (desvio padrão)   Copernicus 7,5 m   FABDEM 2,9 m
//        várzea/rio                   Copernicus 9,7 m   FABDEM 5,8 m
//
//    Ou seja: 61% do que o relevo da Amazônia mostra hoje como textura do
//    terreno É COPA DE ÁRVORE. O pedido foi "relevos com mais proximidade ao
//    que realmente existe"; em floresta, o que existe é o chão, e é o FABDEM
//    que o mostra.
//
// -----------------------------------------------------------------------------
// POR QUE O PADRÃO CONTINUA SENDO O TERRARIUM
// -----------------------------------------------------------------------------
// Custo de primeira vista. O Copernicus vem por faixa de HTTP e custa ~2,5 MB
// por janela de 9 km (contra 40,7 MB do arquivo inteiro), o que é aceitável. O
// FABDEM mora dentro de um zip de 2,1 GB e o membro de 1 grau tem que vir
// inteiro: 18,3 MB e ~31 s na primeira vez naquele grau. Pôr isso no caminho
// da primeira pintura trocaria "relevo um pouco melhor" por "o mapa demora
// meio minuto", e essa não é uma troca que se faz por padrão.
//
// `OBS_DEM=copernicus` ou `OBS_DEM=fabdem` liga cada um. Os dois caem de volta
// no Terrarium tile a tile quando o grau não existe — oceano, e no caso do
// GLO-30 "Public" alguns graus ainda não liberados.
// -----------------------------------------------------------------------------

import { abrirCogRemoto } from "./cog.js";
import { membroDeZipRemoto } from "./zipRemoto.js";
import { GeoTiff } from "./geotiff.js";
import { encodePNG } from "./png.js";
import { tileEmDisco } from "./tilesEmDisco.js";

/** terrarium | copernicus | fabdem */
export const DEM = String(process.env.OBS_DEM || "terrarium").toLowerCase();

export const COPERNICUS_BASE = "https://copernicus-dem-30m.s3.amazonaws.com";
export const FABDEM_BASE = "https://data.bris.ac.uk/datasets/s5hqmjcdj8yo2ibzi9b4ew3sn";

const rotLat = (v) => (v < 0 ? "S" : "N") + String(Math.abs(v)).padStart(2, "0");
const rotLng = (v) => (v < 0 ? "W" : "E") + String(Math.abs(v)).padStart(3, "0");

/** O grau quadrado que contém o ponto, pelo canto SUDOESTE. */
export const grauDe = (lat, lng) => [Math.floor(lat), Math.floor(lng)];

export function urlCopernicus(latSO, lngSO) {
  const n = `Copernicus_DSM_COG_10_${rotLat(latSO)}_00_${rotLng(lngSO)}_00_DEM`;
  return `${COPERNICUS_BASE}/${n}/${n}.tif`;
}

/**
 * O zip de 10° do FABDEM e o membro de 1° dentro dele.
 *
 * O canto NORDESTE do zip usa `N00` quando a latitude é zero, e não `S00` —
 * descoberto por tentativa em 14/10/2026, depois de um 404 em `S10W070-S00W060`
 * que deveria existir. A regra é a do rótulo, não a do sinal.
 */
export function zipFabdem(latSO, lngSO) {
  const la = Math.floor(latSO / 10) * 10, lo = Math.floor(lngSO / 10) * 10;
  return `${FABDEM_BASE}/${rotLat(la)}${rotLng(lo)}-${rotLat(la + 10)}${rotLng(lo + 10)}_FABDEM_V1-2.zip`;
}
export const membroFabdem = (latSO, lngSO) => `${rotLat(latSO)}${rotLng(lngSO)}_FABDEM_V1-2.tif`;

// -----------------------------------------------------------------------------
// OS GRAUS ABERTOS
// -----------------------------------------------------------------------------
// Um grau quadrado serve ~1.700 tiles de terreno do nível 13. Mantê-lo aberto
// é o que torna a faixa de HTTP barata: o segundo tile da mesma região não
// toca a rede. O teto de 8 é memória, não política — cada leitor guarda até 48
// blocos decodificados, e um bloco do Copernicus tem 4 MB em Float32.
const TETO_ABERTOS = 8;
const abertos = new Map();      // chave -> { leitor | null }

async function abrirGrau(latSO, lngSO, opc) {
  const chave = `${DEM}:${latSO}:${lngSO}`;
  if (abertos.has(chave)) {
    const v = abertos.get(chave);
    abertos.delete(chave); abertos.set(chave, v);   // LRU
    return v;
  }
  let leitor = null;
  try {
    if (DEM === "copernicus") {
      leitor = await abrirCogRemoto(urlCopernicus(latSO, lngSO), opc);
    } else if (DEM === "fabdem") {
      const caminho = await membroDeZipRemoto(zipFabdem(latSO, lngSO), membroFabdem(latSO, lngSO), opc);
      leitor = new GeoTiff(caminho);
    }
  } catch {
    // Grau que não existe é resposta, e não erro: oceano aberto, e os graus
    // que o GLO-30 "Public" ainda não liberou. Guardar o `null` evita bater na
    // rede de novo a cada tile da mesma região vazia.
    leitor = null;
  }
  abertos.set(chave, leitor);
  if (abertos.size > TETO_ABERTOS) {
    const velho = abertos.keys().next().value;
    abertos.get(velho)?.fechar?.();
    abertos.delete(velho);
  }
  return leitor;
}

// -----------------------------------------------------------------------------
// REAMOSTRAGEM PARA O TILE MERCATOR
// -----------------------------------------------------------------------------

const LAT_MERC = 85.0511287798066;
const latDeY = (yn) => Math.atan(Math.sinh(Math.PI * (1 - 2 * yn))) * 180 / Math.PI;

/** Caixa [oeste, sul, leste, norte] do tile Mercator (z, x, y). */
export function caixaMercator(z, x, y) {
  const n = 2 ** z;
  return [x / n * 360 - 180, latDeY((y + 1) / n), (x + 1) / n * 360 - 180, latDeY(y / n)];
}

/** Bilinear numa janela já lida, com NaN contaminando (é dado faltando). */
function amostrar(w, largura, altura, px, py) {
  const x0 = Math.floor(px), y0 = Math.floor(py);
  if (x0 < 0 || y0 < 0 || x0 + 1 >= largura || y0 + 1 >= altura) return NaN;
  const fx = px - x0, fy = py - y0;
  const a = w[y0 * largura + x0], b = w[y0 * largura + x0 + 1];
  const c = w[(y0 + 1) * largura + x0], d = w[(y0 + 1) * largura + x0 + 1];
  if (!Number.isFinite(a) || !Number.isFinite(b) || !Number.isFinite(c) || !Number.isFinite(d)) return NaN;
  return (a * (1 - fx) + b * fx) * (1 - fy) + (c * (1 - fx) + d * fx) * fy;
}

/**
 * As altitudes de um tile Mercator, ou `null` se a fonte não cobre.
 *
 * `null` e não "zeros": zero é o nível do mar, e um tile de zeros no meio da
 * serra seria uma afirmação falsa. Quem chama cai de volta no Terrarium.
 */
export async function alturasDoTileMercator(z, y, x, px = 256, opc = {}) {
  if (DEM === "terrarium") return null;
  const [oeste, sul, leste, norte] = caixaMercator(z, x, y);
  if (norte > LAT_MERC || sul < -LAT_MERC) return null;

  // Os graus que o tile toca — até quatro, quando ele cai numa quina.
  const graus = new Map();
  for (const la of [sul, norte]) for (const lo of [oeste, leste - 1e-9]) {
    const [a, b] = grauDe(la, lo);
    graus.set(`${a}:${b}`, [a, b]);
  }

  const leituras = [];
  for (const [latSO, lngSO] of graus.values()) {
    const g = await abrirGrau(latSO, lngSO, opc);
    if (!g) continue;
    // Uma leitura por grau, com uma folga de 2 pixels para a bilinear da borda.
    let [ax, ay] = g.pixelDe(Math.max(oeste, lngSO), Math.min(norte, latSO + 1));
    let [bx, by] = g.pixelDe(Math.min(leste, lngSO + 1), Math.max(sul, latSO));
    const x0 = Math.max(0, Math.floor(ax) - 2), y0 = Math.max(0, Math.floor(ay) - 2);
    const w = Math.min(g.largura - x0, Math.ceil(bx - ax) + 5);
    const h = Math.min(g.altura - y0, Math.ceil(by - ay) + 5);
    if (!(w > 1 && h > 1)) continue;
    await g.prepararJanela?.(x0, y0, w, h);
    leituras.push({ g, x0, y0, w, h, dados: g.janela(x0, y0, w, h) });
  }
  if (!leituras.length) return null;

  const fora = new Float32Array(px * px);
  const n = 2 ** z;
  let faltando = 0;
  for (let j = 0; j < px; j++) {
    const lat = latDeY((y + (j + 0.5) / px) / n);
    for (let i = 0; i < px; i++) {
      const lng = (x + (i + 0.5) / px) / n * 360 - 180;
      let v = NaN;
      for (const L of leituras) {
        const [fx, fy] = L.g.pixelDe(lng, lat);
        v = amostrar(L.dados, L.w, L.h, fx - L.x0, fy - L.y0);
        if (Number.isFinite(v)) break;
      }
      if (!Number.isFinite(v)) faltando++;
      fora[j * px + i] = v;
    }
  }
  // Buraco parcial é pior que buraco nenhum: um tile meio preenchido faz um
  // degrau na costura com o vizinho. Acima de 1% o tile inteiro volta para o
  // Terrarium, que tem a batimetria do GEBCO misturada.
  if (faltando > px * px * 0.01) return null;
  return fora;
}

/**
 * O tile pronto, no formato Terrarium (o MESMO que o cliente já lê).
 *
 * Escolha deliberada: nenhum byte do navegador muda. `alturaTerrarium` em
 * src/tiles.ts, `TerrariumSource` e o mapa de normais continuam idênticos — o
 * que muda é a qualidade do número dentro do PNG. Um formato novo exigiria
 * mexer no cliente, no worker e no shader para ganhar precisão que a camada
 * nem usa: o Terrarium guarda 1/256 m, e o DEM tem erro de metros.
 */
export async function tileDeRelevo(z, y, x, opc = {}) {
  if (DEM === "terrarium") return null;
  return tileEmDisco(`${DEM}-v1/${z}/${x}/${y}.png`, async () => {
    const h = await alturasDoTileMercator(z, y, x, 256, opc);
    if (!h) throw new Error("sem cobertura");
    const rgba = Buffer.alloc(256 * 256 * 4);
    for (let i = 0; i < h.length; i++) {
      const v = Math.max(0, Math.min(65535.99, h[i] + 32768));
      const inteiro = Math.floor(v);
      rgba[i * 4] = inteiro >> 8;
      rgba[i * 4 + 1] = inteiro & 255;
      rgba[i * 4 + 2] = Math.floor((v - inteiro) * 256) & 255;
      rgba[i * 4 + 3] = 255;
    }
    return encodePNG(rgba, 256, 256);
  }).catch((e) => {
    if (/sem cobertura|tile vazio/.test(String(e?.message))) return null;
    throw e;
  });
}

/** Só para a sonda e o teste: esquece os graus abertos. */
export function esquecerGraus() {
  for (const g of abertos.values()) g?.fechar?.();
  abertos.clear();
}
