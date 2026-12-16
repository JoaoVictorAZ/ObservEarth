import type { SourceInfo, TerrainPayload, TerrainTile, TileCoord, TileCost, TileResult, TileSource } from '../core/contracts.ts';
import { canonicalCoord, childCoords, describeTile, intersects } from '../core/spatial.ts';

export abstract class ImplicitMercatorSource implements TileSource {
  abstract readonly info: SourceInfo;
  protected abstract readonly heightRange: readonly [number, number];
  roots(): readonly TileCoord[] { return [Object.freeze({ z: 0, x: 0, y: 0 })]; }
  describe(coord: TileCoord): TerrainTile {
    const tile = describeTile(this.info.identity, coord, this.info.maxLevel, this.heightRange, 'unknown');
    return intersects(tile.extent, this.info.coverage) ? tile : Object.freeze({ ...tile, availability: 'absent' });
  }
  children(coord: TileCoord): readonly TileCoord[] {
    return this.describe(coord).availability === 'absent' ? [] : childCoords(coord, this.info.maxLevel);
  }
  estimate(coord: TileCoord): TileCost {
    canonicalCoord(coord, this.info.maxLevel);
    // Chunks + concatenação, bitmap + canvas + RGBA. Overhead JS/driver continua estimado.
    return { maxEncodedBytes: 1024 * 1024, decodedBytes: this.info.tileSize ** 2 * 5, temporaryBytesEstimate: 2 * 1024 * 1024 + this.info.tileSize ** 2 * 12 };
  }
  abstract read(coord: TileCoord, signal: AbortSignal): Promise<TileResult>;
}
export function makePayload(key: string, size: number, heights: Float32Array, valid: Uint8Array): TerrainPayload {
  if (heights.length !== size ** 2 || valid.length !== heights.length) throw new Error('Dimensões incompatíveis');
  let min = Infinity, max = -Infinity;
  for (let i = 0; i < heights.length; i++) {
    if (valid[i] !== 0 && valid[i] !== 1) throw new Error('Máscara inválida');
    if (!valid[i]) { heights[i] = NaN; continue; }
    if (!Number.isFinite(heights[i])) throw new Error('Altitude válida deve ser finita');
    min = Math.min(min, heights[i]); max = Math.max(max, heights[i]);
  }
  return Object.freeze({ key, width: size, height: size, heights, valid, minHeight: min === Infinity ? null : min,
    maxHeight: max === -Infinity ? null : max, bytes: heights.byteLength + valid.byteLength });
}
export function abortableDelay(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const abort = () => { clearTimeout(timer); signal.removeEventListener('abort', abort); reject(new Error('Cancelado')); };
    const timer = setTimeout(() => { signal.removeEventListener('abort', abort); resolve(); }, ms);
    signal.addEventListener('abort', abort, { once: true });
    if (signal.aborted) abort();
  });
}
