import { latDeMercY } from '../../tiles.ts';
import type { GeoExtent, SourceInfo, TileCoord, TileResult } from '../core/contracts.ts';
import { canonicalCoord, datasetIdentity, finite, integer, MERCATOR_COVERAGE, splitExtent } from '../core/spatial.ts';
import { abortableDelay, ImplicitMercatorSource, makePayload } from './implicit.ts';

export interface SyntheticOptions {
  maxLevel?: number; tileSize?: number; amplitude?: number; delayMs?: number;
  coverage?: GeoExtent;
  /** Falhas determinísticas por leitura, para testes do pipeline futuro. */
  outcome?: 'data' | 'not-found' | 'transient-error' | 'permanent-error';
  noDataEvery?: number;
}
export class SyntheticSource extends ImplicitMercatorSource {
  readonly info: SourceInfo;
  protected readonly heightRange: readonly [number, number];
  private readonly delayMs: number;
  private readonly amplitude: number;
  private readonly outcome: NonNullable<SyntheticOptions['outcome']>;
  private readonly noDataEvery: number;
  constructor(options: SyntheticOptions = {}) {
    super();
    const maxLevel = integer(options.maxLevel ?? 20, 0, 30, 'nível máximo');
    const tileSize = integer(options.tileSize ?? 16, 2, 256, 'lado');
    this.amplitude = finite(options.amplitude ?? 1000, 'amplitude');
    if (this.amplitude < 0 || this.amplitude > 32767) throw new RangeError('Amplitude fora do limite');
    this.delayMs = integer(options.delayMs ?? 0, 0, 60000, 'atraso');
    this.noDataEvery = integer(options.noDataEvery ?? 0, 0, 65536, 'intervalo NoData');
    this.outcome = options.outcome ?? 'data';
    const coverage = Object.freeze({ ...(options.coverage ?? MERCATOR_COVERAGE) }); splitExtent(coverage);
    if (coverage.south < MERCATOR_COVERAGE.south || coverage.north > MERCATOR_COVERAGE.north) throw new Error('Cobertura fora do Mercator');
    const version = JSON.stringify(['sine-v1', maxLevel, tileSize, this.amplitude, this.noDataEvery, this.outcome,
      coverage.west, coverage.south, coverage.east, coverage.north]);
    this.info = Object.freeze({ identity: datasetIdentity({ dataset: 'synthetic-terrain', version, scheme: 'web-mercator-xyz' }),
      crs: 'EPSG:3857', verticalDatum: 'synthetic', heightUnit: 'meter', registration: 'pixel-center', rowOrder: 'north-to-south',
      coverage, minLevel: 0, maxLevel, tileSize, index: 'implicit-quadtree', attribution: 'Campo analítico sintético ObservEarth' });
    const bound = Math.max(this.amplitude, Math.fround(this.amplitude));
    this.heightRange = Object.freeze([-bound, bound]);
  }
  override describe(coord: TileCoord) {
    const tile = super.describe(coord);
    return Object.freeze({ ...tile, availability: tile.availability === 'absent' || this.outcome === 'not-found' ? 'absent' as const : 'available' as const });
  }
  override estimate(coord: TileCoord) { return { ...super.estimate(coord), maxEncodedBytes: 0, temporaryBytesEstimate: 0 }; }
  async read(coord: TileCoord, signal: AbortSignal): Promise<TileResult> {
    const tile = this.describe(coord);
    if (signal.aborted) return { kind: 'cancelled' };
    if (tile.availability === 'absent') return { kind: 'absent', reason: this.outcome === 'not-found' ? 'not-found' : 'outside-coverage' };
    try { if (this.delayMs) await abortableDelay(this.delayMs, signal); }
    catch { return { kind: 'cancelled' }; }
    if (signal.aborted) return { kind: 'cancelled' };
    if (this.outcome.endsWith('error')) return { kind: 'error', retryable: this.outcome === 'transient-error', message: 'Falha sintética configurada' };
    const c = canonicalCoord(coord), n = 2 ** c.z, size = this.info.tileSize;
    const heights = new Float32Array(size ** 2), valid = new Uint8Array(size ** 2);
    const coverage = splitExtent(this.info.coverage);
    // Fórmula global, independente da ordem de pedidos e do tamanho lógico da árvore.
    for (let row = 0; row < size; row++) for (let col = 0; col < size; col++) {
      const i = row * size + col, u = (c.x + (col + 0.5) / size) / n, v = (c.y + (row + 0.5) / size) / n;
      const lng = u * 360 - 180, lat = latDeMercY(v);
      valid[i] = (this.noDataEvery > 0 && i % this.noDataEvery === 0) || !coverage.some(e => lng >= e.west && lng < e.east && lat >= e.south && lat < e.north) ? 0 : 1;
      heights[i] = this.amplitude * Math.sin(2 * Math.PI * u) * Math.cos(2 * Math.PI * v);
    }
    const payload = makePayload(tile.key, size, heights, valid);
    return payload.minHeight === null ? { kind: 'absent', reason: 'no-data' } : { kind: 'data', payload };
  }
}
