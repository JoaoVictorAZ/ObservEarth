import { urlDoTerreno } from '../core/urlTerreno.ts';
import { alturaTerrarium } from '../../tiles.ts';
import { removerAgulhas, pixelMercatorM, latDoCentroDoTile } from '../core/agulhas.ts';
import type { SourceInfo, TileCoord, TileResult } from '../core/contracts.ts';
import { datasetIdentity, integer, MERCATOR_COVERAGE } from '../core/spatial.ts';
import { ImplicitMercatorSource, makePayload } from './implicit.ts';
import { browserTerrariumIO, TileSizeError, type TerrariumIO } from './browserIO.ts';

export class TerrariumSource extends ImplicitMercatorSource {
  readonly info: SourceInfo;
  // Todo o intervalo representável, não inferido de um pai suavizado nem de altitude terrestre típica.
  protected readonly heightRange = Object.freeze([-32768, 32767.99609375] as const);
  private readonly io: TerrariumIO;
  constructor(options: { version?: string; maxLevel?: number; io?: TerrariumIO } = {}) {
    super(); this.io = options.io ?? browserTerrariumIO;
    this.info = Object.freeze({ identity: datasetIdentity({ dataset: 'aws-elevation-terrarium',
      version: options.version ?? 'unversioned-contract-v1', scheme: 'web-mercator-xyz' }),
      crs: 'EPSG:3857', verticalDatum: 'unspecified', heightUnit: 'meter', registration: 'pixel-center', rowOrder: 'north-to-south',
      // 13, e não 14: acima do 13 o provedor só interpola (a fonte é SRTM a
      // ~30 m), e pedir o que o servidor recusa gera 400 em rajada -- era o
      // que acontecia, com o cliente em 14 e o servidor em 12. Ver
      // server/tiles.js, que declara o mesmo teto pelo mesmo motivo.
      coverage: MERCATOR_COVERAGE, minLevel: 0, maxLevel: integer(options.maxLevel ?? 13, 0, 15, 'nível máximo'),
      tileSize: 256, index: 'implicit-quadtree', attribution: 'Mapzen / Tilezen e provedores de elevação; AWS Open Data' });
  }
  async read(coord: TileCoord, signal: AbortSignal): Promise<TileResult> {
    const tile = this.describe(coord);
    if (signal.aborted) return { kind: 'cancelled' };
    if (tile.availability === 'absent') return { kind: 'absent', reason: 'outside-coverage' };
    const { z, x, y } = tile.id; let decoding = false;
    try {
      // Rota existente usa z/y/x; o provedor externo usa z/x/y. Só o servidor conhece AWS.
      const encoded = await this.io.acquire(urlDoTerreno(z, y, x), signal, this.estimate(coord).maxEncodedBytes);
      if (signal.aborted) return { kind: 'cancelled' };
      if (encoded.status === 404) return { kind: 'absent', reason: 'not-found' };
      if (encoded.status < 200 || encoded.status >= 300) return { kind: 'error',
        retryable: [408, 429].includes(encoded.status) || encoded.status >= 500, message: `HTTP ${encoded.status}` };
      if (encoded.bytes.length > this.estimate(coord).maxEncodedBytes) throw new TileSizeError('Tile excede limite de transporte');
      decoding = true;
      const pixels = await this.io.decode(encoded.bytes, signal, this.info.tileSize);
      if (signal.aborted) return { kind: 'cancelled' };
      const size = this.info.tileSize;
      if (pixels.width !== size || pixels.height !== size || pixels.rgba.length !== size ** 2 * 4) throw new Error('Dimensões de pixels incompatíveis');
      const heights = new Float32Array(size ** 2), valid = new Uint8Array(size ** 2);
      for (let i = 0; i < heights.length; i++) {
        const p = i * 4;
        // Sem interpolar RGB: canais são dados numéricos, e alfa parcial não é altitude confiável.
        valid[i] = pixels.rgba[p + 3] === 255 ? 1 : 0;
        heights[i] = alturaTerrarium(pixels.rgba[p], pixels.rgba[p + 1], pixels.rgba[p + 2]);
      }
      // As agulhas do DEM saem aqui, antes de qualquer consumidor: malha,
      // análise e estatística do recorte veem o mesmo terreno. Ver core/agulhas.ts.
      removerAgulhas(heights, size, size, pixelMercatorM(z, latDoCentroDoTile(z, y), size), valid);
      const payload = makePayload(tile.key, size, heights, valid);
      return payload.minHeight === null ? { kind: 'absent', reason: 'no-data' } : { kind: 'data', payload };
    } catch (error) {
      if (signal.aborted) return { kind: 'cancelled' };
      return { kind: 'error', retryable: !decoding && !(error instanceof TileSizeError), message: error instanceof Error ? error.message : String(error) };
    }
  }
}
