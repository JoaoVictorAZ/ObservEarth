// server/relevoTiles.js
// -----------------------------------------------------------------------------
// O RELEVO DO MAPA DE BASE: um mapa de normais por tile, do dado de altitude.
// -----------------------------------------------------------------------------
// O globo sombreava o relevo a partir de UMA textura de topografia com 2.048 px
// -- 19,6 km por pixel. Com a base em ~10 m, isso virou o elo fraco: montanha
// sem forma sob uma imagem nítida.
//
// Aqui o sombreamento passa a vir do MESMO dado de altitude que o recorte 3D
// usa (tiles terrarium, SRTM/GEBCO a ~30 m), reamostrado para o tile do mapa e
// convertido em NORMAL DA SUPERFÍCIE. Normal, e não altura: quem desenha
// precisa da inclinação, e mandá-la pronta evita que cada cliente refaça a
// mesma conta com um passo métrico diferente (e errado, perto dos polos).
//
// DUAS PROJEÇÕES. O mapa do projeto é equirretangular; os tiles de elevação só
// existem em Mercator. A conversão é feita aqui, uma vez por tile, no servidor
// -- e não no shader, a cada quadro, em cada cliente.
//
// As agulhas do DEM saem pelo MESMO filtro do recorte 3D
// (src/terrain/core/agulhas.ts): um pixel defeituoso vira um vinco de luz que
// atravessa o relevo inteiro, e não faria sentido ter duas regras.
// -----------------------------------------------------------------------------

import { decodePNG, encodePNG } from "./png.js";
import { removerAgulhas, pixelMercatorM, latDoCentroDoTile } from "../src/terrain/core/agulhas.ts";

export const NORMAL_PX = 256;
/**
 * Teto de nível do dado de elevação: 12.
 *
 * Não é limite de API, é limite de DADO -- a fonte é SRTM a ~30 m. Pedir
 * acima do que `server/tiles.js` aceita devolvia tile nenhum, e o mapa de
 * normais saía todo "sem dado" (medido em 22/09/2026, tile 13/5167/6069).
 * Em 23/09/2026 o teto dos dois subiu de 12 para 13: no 13 o pixel tem 19 m
 * (interpolado a partir dos 30 m reais), e é ele que deixa a normal acompanhar
 * a imagem de 10 m sem ficar visivelmente mais lisa. Acima disso é desenho.
 */
export const NIVEL_TERRENO_MAX = 13;
const METRO_POR_GRAU = 111320;

/** Caixa em graus do tile (z, y, x) da grade do projeto: nível 0 = dois tiles de 180°. */
export function caixaDoTile(z, y, x) {
  const lado = 180 / 2 ** z;
  return { oeste: -180 + x * lado, leste: -180 + (x + 1) * lado, norte: 90 - y * lado, sul: 90 - (y + 1) * lado };
}

/**
 * Nível Mercator cujo pixel tem o tamanho do pixel deste tile.
 *
 * Pedir mais fino gasta requisição para ampliar dado que não existe (o SRTM é
 * de 30 m); pedir mais grosso joga fora detalhe que a tela mostraria.
 */
export function nivelDoTerrenoPara(z, latC) {
  const metrosPorPixel = (180 / 2 ** z / NORMAL_PX) * METRO_POR_GRAU;
  const alvo = Math.log2(40075016.686 * Math.cos(latC * Math.PI / 180) / (256 * metrosPorPixel));
  return Math.max(0, Math.min(NIVEL_TERRENO_MAX, Math.round(alvo)));
}

const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);

/** Altitudes de um tile terrarium, já sem agulhas. */
export function altitudesDoPng(buf, z, y) {
  const { width, height, rgba } = decodePNG(buf);
  const alt = new Float32Array(width * height);
  for (let i = 0; i < alt.length; i++) {
    alt[i] = rgba[i * 4] * 256 + rgba[i * 4 + 1] + rgba[i * 4 + 2] / 256 - 32768;
  }
  removerAgulhas(alt, width, height, pixelMercatorM(z, latDoCentroDoTile(z, y), width));
  return { alt, largura: width, altura: height };
}

/**
 * Mapa de normais do tile (z, y, x), em PNG RGBA.
 *
 * R, G, B guardam a normal no referencial LESTE, NORTE, CIMA, de −1 a 1 em
 * 0..255. O alfa é 255 onde havia dado e 0 onde não havia -- quem desenha
 * precisa distinguir "plano" de "sem informação".
 *
 * `lerTile(zm, ty, tx)` devolve o Buffer do PNG terrarium, ou null.
 */
export async function normalDoTile(z, y, x, lerTile) {
  const cx = caixaDoTile(z, y, x);
  const latC = (cx.norte + cx.sul) / 2;
  const zm = nivelDoTerrenoPara(z, latC);
  const n = NORMAL_PX;
  const dLat = (cx.norte - cx.sul) / n, dLng = (cx.leste - cx.oeste) / n;

  // Grade com UMA BORDA A MAIS de cada lado: a inclinação do pixel do canto
  // precisa do vizinho de fora, senão a borda do tile ganha um vinco de luz.
  const g = n + 2;
  const alturas = new Float32Array(g * g);
  const temDado = new Uint8Array(g * g);
  const cacheTiles = new Map();

  // CEDER O TURNO. O cálculo é síncrono e o servidor é de um fio só: sem
  // ceder, um tile de normal (0,2 a 2,8 s) segurava TODAS as outras respostas,
  // e a imagem de base parava de refinar no navegador (medido em 22/09/2026:
  // 24 tiles de imagem em vez de 100). Ceder por faixa de linhas custa
  // microssegundos e devolve o servidor entre uma faixa e outra.
  const ceder = () => new Promise((r) => setImmediate(r));

  const ladoMerc = 2 ** zm * 256;

  // OS TILES DE ELEVAÇÃO VÊM TODOS DE UMA VEZ, e não um a um dentro do laço.
  // Serial, um tile de normal levava de 6 a 14 s no navegador (medido em
  // 22/09/2026) porque cada falta de tile parava a amostragem inteira à espera
  // da rede. Em paralelo, o custo é o do tile mais lento, não a soma.
  const mercY = (lat) => {
    const r = clamp(lat, -85.0511, 85.0511) * Math.PI / 180;
    return (0.5 - Math.log(Math.tan(Math.PI / 4 + r / 2)) / (2 * Math.PI)) * ladoMerc;
  };
  const maxT = 2 ** zm - 1;
  const tx0 = clamp(Math.floor(((cx.oeste - dLng + 180) / 360) * ladoMerc / 256), 0, maxT);
  const tx1 = clamp(Math.floor(((cx.leste + dLng + 180) / 360) * ladoMerc / 256), 0, maxT);
  const ty0 = clamp(Math.floor(mercY(cx.norte + dLat) / 256), 0, maxT);
  const ty1 = clamp(Math.floor(mercY(cx.sul - dLat) / 256), 0, maxT);
  const pedidos = [];
  for (let ty = ty0; ty <= ty1; ty++) for (let tx = tx0; tx <= tx1; tx++) {
    pedidos.push(lerTile(zm, ty, tx).then((buf) => {
      cacheTiles.set(`${ty}/${tx}`, buf ? altitudesDoPng(buf, zm, ty) : null);
    }, () => { cacheTiles.set(`${ty}/${tx}`, null); }));
  }
  await Promise.all(pedidos);

  for (let j = 0; j < g; j++) {
    if (j % 32 === 0) await ceder();
    const lat = cx.norte - (j - 0.5) * dLat;
    // y de Mercator do centro do pixel, em pixels do nível zm
    const my = mercY(lat);
    for (let i = 0; i < g; i++) {
      const lng = cx.oeste + (i - 0.5) * dLng;
      const mx = ((lng + 180) / 360) * ladoMerc;
      const tx = clamp(Math.floor(mx / 256), 0, 2 ** zm - 1);
      const ty = clamp(Math.floor(my / 256), 0, 2 ** zm - 1);
      const t = cacheTiles.get(`${ty}/${tx}`) ?? null;
      const k = j * g + i;
      if (!t) continue;
      // Bilinear no espaço do tile: o dado é contínuo e a amostra cai entre
      // pixels quase sempre (as duas grades não se alinham).
      const px = clamp(mx - tx * 256 - 0.5, 0, t.largura - 1);
      const py = clamp(my - ty * 256 - 0.5, 0, t.altura - 1);
      const x0 = Math.floor(px), y0 = Math.floor(py);
      const x1 = Math.min(x0 + 1, t.largura - 1), y1 = Math.min(y0 + 1, t.altura - 1);
      const fx = px - x0, fy = py - y0;
      const h = t.alt[y0 * t.largura + x0] * (1 - fx) * (1 - fy)
        + t.alt[y0 * t.largura + x1] * fx * (1 - fy)
        + t.alt[y1 * t.largura + x0] * (1 - fx) * fy
        + t.alt[y1 * t.largura + x1] * fx * fy;
      alturas[k] = h; temDado[k] = 1;
    }
  }

  // Passo métrico do pixel: em longitude ele encolhe com o cosseno da
  // latitude. Ignorar isso é o erro clássico que estica o relevo perto dos
  // polos -- e ele não aparece em teste de olho perto do equador.
  const passoY = dLat * METRO_POR_GRAU;
  const rgba = Buffer.alloc(n * n * 4);
  let comDado = 0;
  for (let j = 0; j < n; j++) {
    if (j % 64 === 0) await ceder();
    const lat = cx.norte - (j + 0.5) * dLat;
    const passoX = Math.max(1, dLng * METRO_POR_GRAU * Math.cos(lat * Math.PI / 180));
    for (let i = 0; i < n; i++) {
      const k = (j + 1) * g + (i + 1), o = (j * n + i) * 4;
      if (!temDado[k]) { rgba[o] = 128; rgba[o + 1] = 128; rgba[o + 2] = 255; rgba[o + 3] = 0; continue; }
      const hL = alturas[k - 1], hR = alturas[k + 1], hU = alturas[k - g], hD = alturas[k + g];
      // dz/dx para LESTE e dz/dy para NORTE (a linha de cima é mais ao norte).
      const dzdx = (hR - hL) / (2 * passoX);
      const dzdy = (hU - hD) / (2 * passoY);
      const inv = 1 / Math.sqrt(dzdx * dzdx + dzdy * dzdy + 1);
      rgba[o] = Math.round((-dzdx * inv * 0.5 + 0.5) * 255);
      rgba[o + 1] = Math.round((-dzdy * inv * 0.5 + 0.5) * 255);
      rgba[o + 2] = Math.round((inv * 0.5 + 0.5) * 255);
      rgba[o + 3] = 255;
      comDado++;
    }
  }
  return { png: encodePNG(rgba, n, n), nivelTerreno: zm, tilesLidos: cacheTiles.size, fracaoComDado: comDado / (n * n) };
}
