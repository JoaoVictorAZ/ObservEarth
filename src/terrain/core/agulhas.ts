// src/terrain/core/agulhas.ts
// -----------------------------------------------------------------------------
// AS AGULHAS DO DEM: pixels que destoam dos vizinhos mais do que um relevo pode.
// -----------------------------------------------------------------------------
// As capturas do recorte padrão mostravam hastes finas subindo e poços descendo
// centenas de metros, nos DOIS motores -- então o defeito é do dado, não da
// malha. Medido com tools/dem-agulhas.mjs no recorte de São Paulo (60 km):
//
//   z12: desvio da mediana 3x3 -- p99,9 12,5 m, p99,99 64 m, máximo 2018 m.
//        Um pixel a 2789 m numa caixa cujo ponto mais alto real é ~1200 m, e
//        poços a -1616 m em terra firme.
//   z9:  p99,99 273 m, máximo 1213 m. O relevo real destoa MAIS em nível baixo,
//        porque o pixel é maior (280 m contra 35 m) e a encosta cabe nele.
//
// Daí a regra: o limiar ESCALA com o tamanho do pixel. Um desvio de d metros
// num pixel de p metros é uma inclinação média de ~d/p em relação aos
// vizinhos; acima de LIMITE_INCLINACAO isso não é encosta, é defeito. A folga
// fixa cobre o ruído vertical do SRTM (~16 m, 90% de confiança) em nível alto,
// onde p é pequeno.
//
// Por que mediana 5x5, e não 3x3: as agulhas NÃO vêm isoladas. A pior do
// recorte é uma coluna de 7 pixels (tile 1522/2325, coluna 105). Numa janela
// 3x3 a coluna ocupa 3 de 9 e puxa a mediana; na 5x5 ocupa no máximo 5 de 25,
// e a mediana continua sendo o terreno.
//
// O que foi tentado e não serviu: contar só os pixels ISOLADOS. Menos da
// metade dos desvios acima de 100 m é isolada (112 de 241 em z12) -- as
// hastes grossas passariam inteiras.
// -----------------------------------------------------------------------------

/** Inclinação média máxima (desvio / tamanho do pixel) aceita como relevo. */
export const LIMITE_INCLINACAO = 1.5;
/** Folga fixa em metros: ruído vertical do SRTM, domina em nível alto. */
export const FOLGA_M = 40;
const RAIO = 2; // janela 5x5

export interface ResultadoAgulhas {
  /** pixels substituídos pela mediana */
  corrigidos: number;
  /** maior desvio corrigido, em metros (0 se nenhum) */
  maiorDesvioM: number;
}

/**
 * Substitui, NO LUGAR, cada pixel que destoa da mediana 5x5 dos vizinhos por
 * mais que FOLGA_M + LIMITE_INCLINACAO * pixelM. Pixels sem dado (não finitos,
 * ou 0 em valido) ficam como estão e não entram na mediana.
 *
 * A decisão é tomada sobre a grade ORIGINAL (cópia), e não sobre a já
 * corrigida: assim o resultado não depende da ordem de varredura, e dois
 * tiles vizinhos que veem o mesmo pixel decidem igual.
 */
export function removerAgulhas(alt: Float32Array, largura: number, altura: number, pixelM: number, valido?: Uint8Array): ResultadoAgulhas {
  if (!(pixelM > 0)) throw new Error(`Tamanho de pixel inválido: ${pixelM}`);
  const limiar = FOLGA_M + LIMITE_INCLINACAO * pixelM;
  const orig = Float32Array.from(alt);
  const janela = new Float32Array((2 * RAIO + 1) ** 2);
  let corrigidos = 0, maiorDesvioM = 0;
  for (let j = 0; j < altura; j++) for (let i = 0; i < largura; i++) {
    const h = orig[j * largura + i];
    if (!Number.isFinite(h) || (valido && !valido[j * largura + i])) continue;
    let n = 0, perto = 0;
    for (let dj = -RAIO; dj <= RAIO; dj++) {
      const y = j + dj; if (y < 0 || y >= altura) continue;
      for (let di = -RAIO; di <= RAIO; di++) {
        const x = i + di; if (x < 0 || x >= largura || (di === 0 && dj === 0)) continue;
        const k = y * largura + x, v = orig[k];
        if (Number.isFinite(v) && (!valido || valido[k])) { janela[n++] = v; if (Math.abs(v - h) <= limiar) perto++; }
      }
    }
    // Na quina do tile sobram 8 vizinhos; menos que isso não há base para julgar.
    if (n < 8) continue;
    // ATALHO EXATO, e é ele que paga o filtro (32 ms por tile sem ele): se
    // MAIS DA METADE dos vizinhos está a até limiar de h, a mediana também
    // está -- para ela passar de h+limiar, metade dos valores teria de estar
    // acima disso. Quase todo pixel de relevo real sai aqui, sem ordenar.
    if (perto * 2 > n) continue;
    const med = mediana(janela, n), d = Math.abs(h - med);
    if (d > limiar) { alt[j * largura + i] = med; corrigidos++; if (d > maiorDesvioM) maiorDesvioM = d; }
  }
  return { corrigidos, maiorDesvioM };
}

/** Mediana dos n primeiros valores (ordena o prefixo no lugar; n ≤ 24). */
function mediana(v: Float32Array, n: number): number {
  const s = v.subarray(0, n).sort();
  return n % 2 ? s[(n - 1) >> 1] : (s[n / 2 - 1] + s[n / 2]) / 2;
}

/** Latitude do centro do tile (z, y) em Web Mercator. */
export function latDoCentroDoTile(z: number, y: number): number {
  return Math.atan(Math.sinh(Math.PI * (1 - 2 * (y + 0.5) / 2 ** z))) * 180 / Math.PI;
}

/** Tamanho do pixel em metros, no nível z e latitude dados (Web Mercator, 256 px). */
export function pixelMercatorM(z: number, latGraus: number, tamanhoTile = 256): number {
  return (40075016.686 / (tamanhoTile * 2 ** z)) * Math.cos(latGraus * Math.PI / 180);
}
