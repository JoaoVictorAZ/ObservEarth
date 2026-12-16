// src/terrain/core/mar.ts
// -----------------------------------------------------------------------------
// ONDE HÁ MAR NO RECORTE, DECIDIDO UMA VEZ PARA A REGIÃO INTEIRA. (E5.5)
// -----------------------------------------------------------------------------
// O bloco por grade resolve isto com uma inundação a partir da borda sobre a
// grade toda: célula abaixo do limiar, medida, e LIGADA À BORDA vira mar. O
// terceiro critério é o que separa oceano de bacia fechada — o Mar Morto, o
// Vale da Morte, o Qattara ficam abaixo do nível do mar e não têm água salgada
// dentro. Encher essas bacias seria inventar geografia.
//
// Por tiles, esse critério some se cada tile decidir sozinho: um tile inteiro
// dentro do Vale da Morte só vê terreno negativo em todas as direções e
// concluiria "oceano". A conexão é uma propriedade da REGIÃO, não do tile, e
// nenhuma quantidade de detalhe local a responde.
//
// A saída é a mesma amostra grosseira da E5.6, que já está baixada: um raster
// da região nas raízes, onde a inundação cabe num passe e custa nada. A
// resolução é ruim para desenhar costa, e não precisa ser boa — quem desenha a
// costa é o buffer de profundidade, porque o terreno fino ocupa o mesmo espaço
// que a lâmina e a esconde onde está acima do zero. Esta máscara só precisa
// acertar a pergunta grande: esta depressão se comunica com o oceano?
// -----------------------------------------------------------------------------

import type { Bounds } from './contracts.ts';
import type { EntradaDeAmostra } from './estatistica.ts';
import { tileEmMercator } from './spatial.ts';

export interface MascaraDoMar {
  nx: number;
  ny: number;
  /** 1 = mar ligado à borda da região */
  mar: Uint8Array;
  /** 1 = a célula tem dado; 0 = buraco do DEM */
  valido: Uint8Array;
  /** quantas células viraram mar */
  celulas: number;
}

/** Lado do raster. Grosseiro de propósito: ver a nota do cabeçalho. */
export const LADO_DA_MASCARA = 128;

/**
 * Limiar de mar em metros, o mesmo do bloco por grade.
 *
 * NÃO É AJUSTE ESTÉTICO: é o piso de ruído do instrumento. A acurácia vertical
 * do SRTM é de metros, então uma célula que lê −1 m é indistinguível de uma que
 * lê +1 m. Sem o limiar, toda restinga e todo areal viram Veneza.
 */
export const LIMIAR_MAR_M = 2;

/**
 * Rasteriza o recorte a partir das cargas e inunda a partir da borda.
 *
 * Amostragem por vizinho mais próximo, e não bilinear: interpolar entre uma
 * célula de −3.000 m e uma sem dado produziria profundidades que ninguém mediu,
 * e aqui o que se quer é uma decisão binária, não uma superfície.
 */
export function mascaraDoMar(
  entradas: readonly EntradaDeAmostra[], region: Bounds,
  limiarM = LIMIAR_MAR_M, lado = LADO_DA_MASCARA,
): MascaraDoMar {
  const nx = lado, ny = lado;
  const alt = new Float32Array(nx * ny);
  const valido = new Uint8Array(nx * ny);

  const x0 = region.min[0], x1 = region.max[0];
  const y0 = region.min[1], y1 = region.max[1];

  for (const { payload, coord } of entradas) {
    const t = tileEmMercator(coord, region);
    if (t.vazio) continue;
    const { width: w, height: h, heights, valid } = payload;
    for (let j = 0; j < ny; j++) {
      // Centro da célula do raster, em Mercator.
      const y = y1 - (y1 - y0) * (j + 0.5) / ny;
      if (y > t.top || y < t.bottom) continue;
      const row = Math.min(h - 1, Math.max(0, Math.floor((t.north - y) / t.span * h)));
      for (let i = 0; i < nx; i++) {
        const x = x0 + (x1 - x0) * (i + 0.5) / nx;
        if (x < t.left || x > t.right) continue;
        const col = Math.min(w - 1, Math.max(0, Math.floor((x - t.west) / t.span * w)));
        const k = row * w + col, c = j * nx + i;
        if (!valid[k] || !Number.isFinite(heights[k])) continue;
        alt[c] = heights[k];
        valido[c] = 1;
      }
    }
  }

  // ---------------------------------------------------------------------------
  // INUNDAÇÃO A PARTIR DA BORDA.
  // ---------------------------------------------------------------------------
  // Pilha explícita, e não recursão: um raster de 128×128 tem 16.384 células e
  // uma bacia comprida estoura a pilha de chamadas do JavaScript muito antes
  // disso ficar interessante.
  const mar = new Uint8Array(nx * ny);
  const pilha: number[] = [];
  const molhavel = (c: number) => valido[c] === 1 && alt[c] < -limiarM;
  const empurrar = (c: number) => { if (!mar[c] && molhavel(c)) { mar[c] = 1; pilha.push(c); } };

  for (let i = 0; i < nx; i++) { empurrar(i); empurrar((ny - 1) * nx + i); }
  for (let j = 0; j < ny; j++) { empurrar(j * nx); empurrar(j * nx + nx - 1); }

  let celulas = pilha.length;
  while (pilha.length) {
    const c = pilha.pop()!;
    const i = c % nx, j = (c - i) / nx;
    const antes = pilha.length;
    if (i > 0) empurrar(c - 1);
    if (i < nx - 1) empurrar(c + 1);
    if (j > 0) empurrar(c - nx);
    if (j < ny - 1) empurrar(c + nx);
    celulas += pilha.length - antes;
  }

  return { nx, ny, mar, valido, celulas };
}
