// server/fundoDoMar.js
// -----------------------------------------------------------------------------
// O MAR SEM FUNDO DOS TILES TERRARIUM. (15/10/2026)
// -----------------------------------------------------------------------------
// Queixa de 15/10: "no recorte 3D morreu a parte abaixo do mar? está tudo
// flat". Não morreu nada no recorte -- o DADO chegava sem fundo.
//
// MEDIDO no cache do próprio projeto (data/tiles/terrarium), no recorte que o
// usuário abriu ao sul de Niterói, em (-23,25; -43,2):
//
//     nível  9   -77,7 m        nível 11   0,0 m (tile inteiro em zero)
//     nível 10   -77,4 m        nível 12   0,0 m
//                               nível 13   0,0 m
//
// O provedor (AWS Terrain Tiles) tem batimetria até o nível 10 e, a partir do
// 11, devolve em parte do mar um tile CONSTANTE em zero: 757 bytes, R=128 G=0
// B=0 em todos os pixels. Dos 1.575 tiles do cache, 49 são assim (níveis 11 a
// 13, todos no mar ao sul do Rio) e outros 9 são costeiros com 16% a 99% dos
// pixels em zero exato. O recorte pede do 11 ao 13 justamente para ter
// detalhe -- e é ali que o fundo some. Zero é nível do mar: a água e o leito
// viravam o mesmo plano, sem coluna d'água, sem talude, sem nada.
//
// ZERO NÃO É MEDIDA. Terra a 0,000 m em todos os pixels de um tile não existe;
// é o código de "água" do SRTM, que não tem batimetria. Por isso a regra é
// estreita:
//
//   1. só pixels a menos de 5 cm do zero. Além dos 3,6 milhões de zeros exatos
//      do cache há 88 mil pixels entre -0,047 e -0,004 m, sempre colados a
//      eles: a franja que a reamostragem do provedor deixa em volta da água
//      zerada (11/775/1159, por exemplo, tem 64.678 zeros e 858 desses);
//   2. só onde o ancestral diz que é mar (abaixo de -1 m) -- terra baixa, praia
//      e laguna ao nível do mar continuam como vieram;
//   3. o valor vem do ancestral mais próximo que TEM fundo ali (10, depois 8,
//      depois 6), reamostrado bilinearmente no centro do pixel, já sem agulhas
//      (o mesmo filtro do recorte, src/terrain/core/agulhas.ts).
//
// É dado mais grosso no lugar de dado nenhum -- e é dito: a rota responde
// X-Fundo com o nível de onde o leito veio. Quando há GEBCO em data/gebco/,
// a mistura dele vem DEPOIS e prevalece (a regra dela troca tudo até +1 m).
// -----------------------------------------------------------------------------

import { decodePNG, encodePNG } from "./png.js";
import { altitudesDoPng } from "./relevoTiles.js";

/** Níveis do ancestral, do mais fino ao mais grosso. O 10 é o último com fundo (medido). */
export const NIVEIS_DO_FUNDO = Object.freeze([10, 8, 6]);

/** Abaixo disto o ancestral é mar; entre -1 e o zero pode ser praia ou laguna. */
export const LIMIAR_DO_MAR_M = -1;

/** Fração mínima de pixels em zero para valer a leitura do ancestral. */
export const FRACAO_MINIMA = 0.01;

/** Até onde um valor ainda é "o zero da água": 5 cm (ver o cabeçalho). */
export const FRANJA_DO_ZERO_M = 0.05;

const eZero = (rgba, i) =>
  Math.abs(rgba[i] * 256 + rgba[i + 1] + rgba[i + 2] / 256 - 32768) < FRANJA_DO_ZERO_M;

/** Quantos pixels do tile estão no zero da água. */
export function contarZeros(rgba) {
  let n = 0;
  for (let i = 0; i < rgba.length; i += 4) if (eZero(rgba, i)) n++;
  return n;
}

/** Bilinear no centro do pixel, com a borda presa (o vizinho do ancestral não é lido). */
function bilinear(alt, L, A, u, v) {
  const x = Math.min(L - 1, Math.max(0, u)), y = Math.min(A - 1, Math.max(0, v));
  const x0 = Math.floor(x), y0 = Math.floor(y);
  const x1 = Math.min(L - 1, x0 + 1), y1 = Math.min(A - 1, y0 + 1);
  const fx = x - x0, fy = y - y0;
  const a = alt[y0 * L + x0], b = alt[y0 * L + x1], c = alt[y1 * L + x0], d = alt[y1 * L + x1];
  return (a * (1 - fx) + b * fx) * (1 - fy) + (c * (1 - fx) + d * fx) * fy;
}

function escreverTerrarium(rgba, i, h) {
  const v = Math.max(0, Math.min(65535.996, h + 32768));
  const inteiro = Math.floor(v);
  rgba[i] = inteiro >> 8;
  rgba[i + 1] = inteiro & 255;
  rgba[i + 2] = Math.floor((v - inteiro) * 256) & 255;
}

/**
 * O tile (PNG Terrarium) com o mar em zero exato preenchido pelo ancestral.
 *
 * `lerTile(z, y, x)` devolve o PNG Terrarium do ancestral (Buffer) ou lança.
 * Devolve `null` quando não há o que trocar -- quem chama serve o original.
 */
export async function fundoDoAncestral(png, z, y, x, lerTile, niveis = NIVEIS_DO_FUNDO) {
  z = Number(z); y = Number(y); x = Number(x);
  const candidatos = niveis.filter((n) => n < z);
  if (!candidatos.length) return null;
  const { width: W, height: H, rgba } = decodePNG(png);
  const zeros = contarZeros(rgba);
  if (zeros < W * H * FRACAO_MINIMA) return null;

  // Pixels ainda por resolver: começa com todos os zeros exatos.
  let pendentes = [];
  for (let i = 0, p = 0; p < W * H; p++, i += 4) if (eZero(rgba, i)) pendentes.push(p);

  let trocados = 0;
  const usados = [];
  for (const za of candidatos) {
    if (!pendentes.length) break;
    const d = z - za, escala = 2 ** d;
    const xa = Math.floor(x / escala), ya = Math.floor(y / escala);
    let anc;
    try { anc = altitudesDoPng(await lerTile(za, ya, xa), za, ya); }
    catch { continue; }
    const { alt, largura: L, altura: A } = anc;
    // Posição do canto do tile dentro do ancestral, em tiles do nível z.
    const ox = x - xa * escala, oy = y - ya * escala;
    const restantes = [];
    let aqui = 0;
    for (const p of pendentes) {
      const c = p % W, r = (p - c) / W;
      const u = ((ox + (c + 0.5) / W) / escala) * L - 0.5;
      const v = ((oy + (r + 0.5) / H) / escala) * A - 0.5;
      const h = bilinear(alt, L, A, u, v);
      if (h < LIMIAR_DO_MAR_M) { escreverTerrarium(rgba, p * 4, h); aqui++; }
      // Só desce de nível o pixel em que o ancestral TAMBÉM não sabe (zero).
      // Onde ele diz terra ou raso, o zero fica: um nível mais grosso borra a
      // costa e chamaria de mar o que é praia.
      else if (Math.abs(h) < 0.5) restantes.push(p);
    }
    if (aqui) { trocados += aqui; usados.push(za); }
    pendentes = restantes;
  }
  if (!trocados) return null;
  return {
    png: encodePNG(rgba, W, H, { text: { fonte: `Terrarium; mar em zero preenchido pelo nivel ${usados.join(",")}` } }),
    trocados, zeros, niveis: usados,
  };
}
