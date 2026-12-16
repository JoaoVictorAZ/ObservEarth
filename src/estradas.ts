// src/estradas.ts
// -----------------------------------------------------------------------------
// AS ESTRADAS DO OPENSTREETMAP, do lado do navegador. (27/09/2026)
// -----------------------------------------------------------------------------
// O servidor (server/estradas.js) entrega no formato das fronteiras; aqui só
// fica o que é da camada: de onde vêm os tiles, até que nível, e o peso de
// cada classe de via. O desenho é o de src/fronteiras.ts.
//
// A HIERARQUIA É DE COR, não de espessura: WebGL desenha linha de 1 px (ver o
// cabeçalho de fronteiras.ts). Rodovia em âmbar forte, arterial em creme,
// rua em cinza que só aparece de perto -- o mapa não vira teia.
// -----------------------------------------------------------------------------

import type { Tile, FonteDeTiles } from "./tiles.ts";

/** Os mesmos códigos de server/estradas.js (CLASSES_DE_VIA). */
export const VIA = { rodovia: 10, expressa: 11, primaria: 12, secundaria: 13, terciaria: 14,
  local: 15, servico: 16, trilha: 17, ferrovia: 18, caminho: 19 } as const;

/** Cor já multiplicada pela opacidade (material único por camada). */
export const PESO_ESTRADAS: Record<number, [number, number, number]> = {
  [VIA.rodovia]: [1.0, 0.70, 0.34],
  [VIA.expressa]: [0.95, 0.68, 0.38],
  [VIA.primaria]: [0.92, 0.84, 0.60],
  [VIA.secundaria]: [0.80, 0.78, 0.68],
  [VIA.terciaria]: [0.62, 0.62, 0.58],
  [VIA.local]: [0.46, 0.47, 0.47],
  [VIA.servico]: [0.33, 0.34, 0.35],
  [VIA.trilha]: [0.42, 0.34, 0.24],
  [VIA.ferrovia]: [0.58, 0.52, 0.74],
  [VIA.caminho]: [0.30, 0.38, 0.30],
};

/**
 * Tiles de 512 px até o nível 13 (tile de ~2,4 km): o servidor lê o nível
 * Mercator 14 do OpenFreeMap, que é o último que ele tem.
 */
export const FONTE_ESTRADAS: FonteDeTiles = { tilePx: 512, nivelMax: 13 };
/** Nível 6 = tiles de 2,8°: vista regional, e o OSM desse nível só traz rodovia, expressa e primária. */
export const NIVEL_MIN_ESTRADAS = 6;
export const urlDasEstradas = (t: Tile) => `/api/estradas/${t.z}/${t.y}/${t.x}`;
