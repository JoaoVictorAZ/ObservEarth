// src/terrain/adapters/planos.ts
// -----------------------------------------------------------------------------
// NEAR E FAR DA CÂMERA PELA CAIXA DA CENA. (26/09/2026)
// -----------------------------------------------------------------------------
// Separado da cena para ser testável sem WebGL. O porquê está em
// `ajustarPlanos`, em adapters/tiledScene.ts: com near 1 m e far 1e10 m, a
// resolução do buffer de profundidade a 300 km da câmera era de ~5 km, e
// terreno, saia e parede disputavam o mesmo valor -- o pisca-pisca dos tiles.
// -----------------------------------------------------------------------------

/** Caixa centrada na origem em x,y (meia largura hx, hy) e de zMin a zMax. */
export interface CaixaDaCena { hx: number; hy: number; zMin: number; zMax: number }

/** Fração mínima do far usada como near quando a câmera está dentro da caixa. */
export const NEAR_MINIMO_RELATIVO = 2e-5;

export function planosDaCamera(c: readonly [number, number, number], k: CaixaDaCena): { near: number; far: number } {
  let far = 0;
  for (const x of [-k.hx, k.hx]) for (const y of [-k.hy, k.hy]) for (const z of [k.zMin, k.zMax])
    far = Math.max(far, Math.hypot(c[0] - x, c[1] - y, c[2] - z));
  far = Math.max(far * 1.02, 10);
  const perto = Math.hypot(Math.max(0, Math.abs(c[0]) - k.hx), Math.max(0, Math.abs(c[1]) - k.hy),
    Math.max(0, k.zMin - c[2], c[2] - k.zMax));
  const near = Math.min(far * 0.5, Math.max(1, far * NEAR_MINIMO_RELATIVO, perto * 0.9));
  return { near, far };
}

/** Resolução do buffer de profundidade de 24 bits a uma distância d, em metros. */
export const resolucaoDaProfundidade = (d: number, near: number) => (d * d) / (near * 2 ** 24);
