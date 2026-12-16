/** Contratos de dados. Este módulo não conhece DOM, Three.js ou formato de arquivo. */
export type Vec3 = readonly [number, number, number];
export interface TileCoord { readonly z: number; readonly x: number; readonly y: number }
export interface DatasetIdentity {
  readonly dataset: string;
  /** Revisão declarada pelo provedor/adaptador; não implica snapshot imutável da fonte. */
  readonly version: string;
  readonly scheme: 'web-mercator-xyz';
}
export interface TileIdentity extends DatasetIdentity, TileCoord {}
export interface GeoExtent { readonly west: number; readonly south: number; readonly east: number; readonly north: number }
export interface Bounds {
  readonly space: 'EPSG:3857+height';
  /** Eixos: leste projetado, norte projetado, altitude. Metros; não distância geodésica. */
  readonly min: Vec3;
  readonly max: Vec3;
}
export interface TerrainTile {
  readonly id: TileIdentity;
  readonly key: string;
  readonly extent: GeoExtent;
  readonly bounds: Bounds;
  readonly geometricError: { readonly meters: number; readonly kind: 'conservative-bound' | 'measured' };
  readonly availability: 'available' | 'unknown' | 'absent';
  readonly terminal: boolean;
}
export interface SourceInfo {
  readonly identity: DatasetIdentity;
  readonly crs: 'EPSG:3857';
  readonly verticalDatum: 'unspecified' | 'synthetic';
  readonly heightUnit: 'meter';
  readonly registration: 'pixel-center';
  readonly rowOrder: 'north-to-south';
  readonly coverage: GeoExtent;
  readonly minLevel: 0;
  readonly maxLevel: number;
  readonly tileSize: number;
  readonly index: 'implicit-quadtree';
  readonly attribution: string;
}
export interface TileCost {
  /** Limite aceito pelo adaptador, não tamanho real conhecido antes do download. */
  readonly maxEncodedBytes: number;
  readonly decodedBytes: number;
  readonly temporaryBytesEstimate: number;
}
export interface TerrainPayload {
  readonly key: string;
  readonly width: number;
  readonly height: number;
  /** Buffers pertencem ao destinatário. Não transferir um buffer ainda residente em cache. */
  readonly heights: Float32Array;
  /** 1 = válido; 0 = NoData. Altitude zero válida nunca representa ausência. */
  readonly valid: Uint8Array;
  readonly minHeight: number | null;
  readonly maxHeight: number | null;
  readonly bytes: number;
}
export type TileResult =
  | { readonly kind: 'data'; readonly payload: TerrainPayload }
  | { readonly kind: 'absent'; readonly reason: 'outside-coverage' | 'not-found' | 'no-data' }
  | { readonly kind: 'cancelled' }
  | { readonly kind: 'error'; readonly retryable: boolean; readonly message: string };
export interface TileSource {
  readonly info: SourceInfo;
  roots(): readonly TileCoord[];
  /** Consulta O(1), sem download nem criação de descendentes. */
  describe(coord: TileCoord): TerrainTile;
  children(coord: TileCoord): readonly TileCoord[];
  estimate(coord: TileCoord): TileCost;
  read(coord: TileCoord, signal: AbortSignal): Promise<TileResult>;
}
export interface GPUHandle {
  readonly key: string;
  readonly backend: string;
  readonly resourceId: string;
  readonly contextGeneration: number;
  readonly bytesEstimate: number;
}
export interface FrameState {
  readonly viewId: string;
  readonly frame: number;
  readonly datasetGeneration: number;
  /** Origem em EPSG:3857+height. Coordenadas de câmera e planos são locais a ela. */
  readonly origin: Vec3;
  readonly cameraPosition: Vec3;
  readonly cameraDirection?: Vec3;
  readonly viewport: readonly [number, number];
  readonly projection: { readonly kind: 'perspective'; readonly fovYRadians: number }
    | { readonly kind: 'orthographic'; readonly heightMeters: number };
  readonly frustumPlanes: readonly (readonly [number, number, number, number])[];
  readonly exaggeration: number;
}
/** Backend futuro recebe seleção explícita; não decide downloads nem refaz a árvore. */
export interface TerrainBackend {
  readonly name: string;
  readonly contextGeneration: number;
  prepare(payload: TerrainPayload): GPUHandle;
  submitUpload(handle: GPUHandle): void;
  isDrawable(handle: GPUHandle): boolean;
  draw(frame: FrameState, handles: readonly GPUHandle[]): void;
  release(handle: GPUHandle): void;
}
