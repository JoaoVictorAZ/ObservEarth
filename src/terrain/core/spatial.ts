import { LAT_MERC, mercY, latDeMercY } from '../../tiles.ts';
import type { Bounds, DatasetIdentity, GeoExtent, TerrainTile, TileCoord, TileIdentity, Vec3 } from './contracts.ts';

export const MERCATOR_RADIUS = 6378137;
export const WORLD_METERS = 2 * Math.PI * MERCATOR_RADIUS;
export const MERCATOR_COVERAGE: GeoExtent = Object.freeze({ west: -180, east: 180, south: -LAT_MERC, north: LAT_MERC });
export function finite(value: number, name: string): number {
  if (!Number.isFinite(value)) throw new RangeError(`${name} deve ser finito`);
  return value;
}
export function integer(value: number, min: number, max: number, name: string): number {
  if (!Number.isSafeInteger(value) || value < min || value > max) throw new RangeError(`${name} fora do limite`);
  return value;
}
export function canonicalCoord(coord: TileCoord, maxLevel = 30): TileCoord {
  const z = integer(coord.z, 0, maxLevel, 'nível');
  const n = 2 ** z;
  integer(coord.x, -Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER, 'coluna');
  const y = integer(coord.y, 0, n - 1, 'linha');
  return Object.freeze({ z, x: ((coord.x % n) + n) % n, y });
}
export function datasetIdentity(identity: DatasetIdentity): DatasetIdentity {
  for (const s of [identity.dataset, identity.version]) {
    if (typeof s !== 'string' || !s.trim() || s.length > 256) throw new RangeError('Identidade vazia ou extensa');
  }
  if (identity.scheme !== 'web-mercator-xyz') throw new Error('Esquema não suportado');
  return Object.freeze({ ...identity });
}
export function tileIdentity(dataset: DatasetIdentity, coord: TileCoord): TileIdentity {
  return Object.freeze({ ...datasetIdentity(dataset), ...canonicalCoord(coord) });
}
export function tileKey(id: TileIdentity): string {
  const v = tileIdentity(id, id);
  // Array JSON não confunde delimitadores dentro do nome/revisão do dataset.
  return JSON.stringify([v.dataset, v.version, v.scheme, v.z, v.x, v.y]);
}
export function derivedKey(id: TileIdentity, algorithm: string, version: string, parameters: readonly (string | number | boolean)[]): string {
  if (!algorithm || !version || parameters.some(p => typeof p === 'number' && !Number.isFinite(p))) throw new Error('Produto derivado inválido');
  return JSON.stringify([tileKey(id), algorithm, version, parameters]);
}
export function childCoords(coord: TileCoord, maxLevel: number): readonly TileCoord[] {
  const p = canonicalCoord(coord, maxLevel);
  if (p.z === maxLevel) return [];
  return [0, 1, 2, 3].map(i => Object.freeze({ z: p.z + 1, x: p.x * 2 + i % 2, y: p.y * 2 + Math.floor(i / 2) }));
}
export function parentCoord(coord: TileCoord): TileCoord | null {
  const c = canonicalCoord(coord);
  return c.z === 0 ? null : Object.freeze({ z: c.z - 1, x: Math.floor(c.x / 2), y: Math.floor(c.y / 2) });
}
export function tileExtent(coord: TileCoord): GeoExtent {
  const { z, x, y } = canonicalCoord(coord); const n = 2 ** z;
  return Object.freeze({ west: x / n * 360 - 180, east: (x + 1) / n * 360 - 180, north: latDeMercY(y / n), south: latDeMercY((y + 1) / n) });
}
/** Aceita oeste > leste como travessia, ou longitudes contínuas como 179..181. */
export function splitExtent(extent: GeoExtent): readonly GeoExtent[] {
  const { west, east, south, north } = extent;
  [west, east, south, north].forEach(v => finite(v, 'extensão'));
  if (south < -90 || north > 90 || south >= north) throw new RangeError('Latitudes inválidas');
  let span = east - west;
  if (span < 0 && span > -360) span += 360;
  if (span <= 0 || span > 360) throw new RangeError('Extensão deve ter largura em (0, 360]');
  if (span === 360) return [{ west: -180, east: 180, south, north }];
  const start = ((west + 180) % 360 + 360) % 360 - 180;
  return start + span <= 180 ? [{ west: start, east: start + span, south, north }]
    : [{ west: start, east: 180, south, north }, { west: -180, east: start + span - 360, south, north }];
}
export function intersects(a: GeoExtent, b: GeoExtent): boolean {
  return splitExtent(a).some(p => splitExtent(b).some(q => p.west < q.east && p.east > q.west && p.south < q.north && p.north > q.south));
}
/** Não faz clamp silencioso fora do domínio. Longitude pode manter uma cópia do mundo. */
export function project(lng: number, lat: number, height = 0): Vec3 {
  [lng, lat, height].forEach(v => finite(v, 'coordenada'));
  if (Math.abs(lat) > LAT_MERC) throw new RangeError('Fora da cobertura Mercator');
  return [lng / 360 * WORLD_METERS, (0.5 - mercY(lat)) * WORLD_METERS, height];
}
export function samplePosition(coord: TileCoord, column: number, row: number, size: number): Vec3 {
  const c = canonicalCoord(coord); integer(size, 1, 4096, 'tamanho');
  integer(column, 0, size - 1, 'amostra x'); integer(row, 0, size - 1, 'amostra y');
  const n = 2 ** c.z;
  return [((c.x + (column + 0.5) / size) / n - 0.5) * WORLD_METERS,
    (0.5 - (c.y + (row + 0.5) / size) / n) * WORLD_METERS, 0];
}
/**
 * A CAIXA DO TILE EM MERCATOR, JÁ NA CÓPIA DO MUNDO CERTA.
 *
 * O deslocamento por cópias inteiras do mundo é o que faz um recorte sobre o
 * antimeridiano funcionar: o tile de x=0 e o de x=n−1 são vizinhos no chão, mas
 * ficam a um mundo inteiro de distância em coordenada projetada. A regra é
 * trazer o tile para a cópia mais próxima do centro do recorte.
 *
 * Estava escrita dentro de `buildTileMesh` e precisou de uma segunda leitora —
 * a estatística do recorte (E5.6). Duplicá-la seria o tipo de repetição que
 * este projeto já pagou caro: a segunda cópia diverge da primeira meses depois,
 * e o sintoma é um recorte que fica vazio perto de 180° sem erro nenhum.
 *
 * `bruta` é a extensão do tile inteiro; `recortada` é a interseção com a região
 * pedida, e é ela que pode ser vazia.
 */
export function tileEmMercator(coord: TileCoord, region: Bounds) {
  const c = canonicalCoord(coord);
  const span = WORLD_METERS / 2 ** c.z;
  let west = (c.x / 2 ** c.z - 0.5) * WORLD_METERS;
  const north = (0.5 - c.y / 2 ** c.z) * WORLD_METERS;
  west += Math.round(((region.min[0] + region.max[0]) / 2 - (west + span / 2)) / WORLD_METERS) * WORLD_METERS;
  const left = Math.max(west, region.min[0]), right = Math.min(west + span, region.max[0]);
  const bottom = Math.max(north - span, region.min[1]), top = Math.min(north, region.max[1]);
  return { span, west, north, left, right, bottom, top, vazio: left >= right || bottom >= top };
}
export function localPoint(point: Vec3, origin: Vec3, exaggeration = 1): Vec3 {
  [...point, ...origin, exaggeration].forEach(v => finite(v, 'transformação'));
  if (exaggeration <= 0) throw new RangeError('Exagero deve ser positivo');
  return [point[0] - origin[0], point[1] - origin[1], (point[2] - origin[2]) * exaggeration];
}
export function localBounds(bounds: Bounds, origin: Vec3, exaggeration = 1, worldCopy = 0): { readonly space: 'local-projected'; readonly min: Vec3; readonly max: Vec3 } {
  integer(worldCopy, -1000000, 1000000, 'cópia do mundo');
  const shift = (p: Vec3): Vec3 => [p[0] + worldCopy * WORLD_METERS, p[1], p[2]];
  return { space: 'local-projected', min: localPoint(shift(bounds.min), origin, exaggeration), max: localPoint(shift(bounds.max), origin, exaggeration) };
}
export function describeTile(identity: DatasetIdentity, coord: TileCoord, maxLevel: number, heights: readonly [number, number], availability: TerrainTile['availability']): TerrainTile {
  const c = canonicalCoord(coord, maxLevel), id = tileIdentity(identity, c), extent = tileExtent(c);
  heights.forEach(v => finite(v, 'altitude'));
  if (heights[0] > heights[1]) throw new RangeError('Intervalo de altitude invertido');
  const n = 2 ** c.z;
  const min: Vec3 = Object.freeze([(c.x / n - 0.5) * WORLD_METERS, (0.5 - (c.y + 1) / n) * WORLD_METERS, heights[0]]);
  const max: Vec3 = Object.freeze([((c.x + 1) / n - 0.5) * WORLD_METERS, (0.5 - c.y / n) * WORLD_METERS, heights[1]]);
  return Object.freeze({ id, key: tileKey(id), extent, bounds: Object.freeze({ space: 'EPSG:3857+height' as const, min, max }),
    // Conservador para interpolação convexa do DEM neste espaço; não é erro de curvatura do globo.
    geometricError: Object.freeze({ meters: heights[1] - heights[0], kind: 'conservative-bound' as const }), availability, terminal: c.z === maxLevel });
}
