/** Métricas limitadas em memória. Percentis usam nearest-rank nas amostras retidas. */
export class Samples {
  private values: number[] = [];
  private cursor = 0;
  count = 0;
  sum = 0;
  min = Infinity;
  max = -Infinity;
  private capacity: number;
  constructor(capacity = 20_000) {
    if (!Number.isInteger(capacity) || capacity < 1) throw new Error('Capacidade inválida');
    this.capacity = capacity;
  }
  add(value: number) {
    if (!Number.isFinite(value) || value < 0) return;
    this.count++; this.sum += value;
    this.min = Math.min(this.min, value); this.max = Math.max(this.max, value);
    if (this.values.length < this.capacity) this.values.push(value);
    else { this.values[this.cursor] = value; this.cursor = (this.cursor + 1) % this.capacity; }
  }
  summary() {
    const sorted = [...this.values].sort((a, b) => a - b);
    const percentile = (p: number) => sorted.length ? sorted[Math.max(0, Math.ceil(p * sorted.length) - 1)] : null;
    return { count: this.count, retained: sorted.length, mean: this.count ? this.sum / this.count : null,
      min: this.count ? this.min : null, max: this.count ? this.max : null,
      p50: percentile(.5), p95: percentile(.95), p99: percentile(.99) };
  }
}

export type TerrainPath = 'legacy' | 'worker' | 'tiled';
export function terrainConfig(search = '') {
  const query = new URLSearchParams(search);
  // PADRÃO: TILES (E8.3, passo 3). O bloco por grade continua a um parâmetro
  // de distância -- ?terrainPath=worker ou legacy --, que é a rota de volta que
  // a própria E8.3 exige em cada troca de padrão.
  const requested = query.get('terrainPath') ?? 'tiled';
  return { enabled: query.get('terrainDiagnostics') === '1', requested,
    available: requested === 'legacy' || requested === 'worker' || requested === 'tiled', active: requested === 'legacy' || requested === 'worker' || requested === 'tiled' ? requested : null };
}

export interface LoadTrace {
  id: number;
  started: number;
  input: unknown;
  status: 'loading' | 'ready' | 'error';
  readyMs: number | null;
  firstDrawMs: number | null;
  firstCoverageMs: number | null;
  targetQualityMs: number | null;
  targetQualityReached?: boolean;
  coverage: 'unknown' | 'complete' | 'partial';
  gridBytes: number;
  decodedPixelsBytes: number;
  error?: string;
}

export class TerrainMetrics {
  enabled = false;
  phase: 'loading' | 'stationary' | 'interaction' = 'loading';
  private metrics = new Map<string, Samples>();
  private loads: LoadTrace[] = [];
  private sequence = 0;
  private counters: Record<string, number> = {};
  private gauges: Record<string, { current: number; peak: number }> = {};
  private active = 0;
  private runStarted = 0;
  private now: () => number;
  constructor(now = () => performance.now()) { this.now = now; }
  reset() {
    if (this.active) throw new Error('Aguarde os carregamentos terminarem antes de zerar');
    this.metrics.clear(); this.loads = []; this.counters = {}; this.gauges = {};
    this.phase = 'loading';
    this.runStarted = this.now();
  }
  start() { return this.enabled ? this.now() : null; }
  end(name: string, start: number | null | undefined) {
    if (start != null) this.sample(name, this.now() - start);
  }
  sample(name: string, value: number) {
    if (!this.enabled) return;
    let series = this.metrics.get(name);
    if (!series) { series = new Samples(); this.metrics.set(name, series); }
    series.add(value);
  }
  count(name: string, delta = 1) {
    if (this.enabled) this.counters[name] = (this.counters[name] ?? 0) + delta;
  }
  gauge(name: string, value: number) {
    if (!this.enabled || !Number.isFinite(value) || value < 0) return;
    this.gauges[name] = { current: value, peak: Math.max(value, this.gauges[name]?.peak ?? 0) };
  }
  adjust(name: string, delta: number) { this.gauge(name, (this.gauges[name]?.current ?? 0) + delta); }
  beginLoad(input: unknown): LoadTrace | undefined {
    if (!this.enabled) return;
    const trace: LoadTrace = { id: ++this.sequence, started: this.now(), input, status: 'loading', readyMs: null,
      firstDrawMs: null, firstCoverageMs: null, targetQualityMs: null, coverage: 'unknown', gridBytes: 0, decodedPixelsBytes: 0 };
    if (this.loads.length >= 64) {
      const completed = this.loads.findIndex(t => t.status !== 'loading');
      if (completed >= 0) this.loads.splice(completed, 1);
    }
    if (this.loads.length < 64) this.loads.push(trace);
    else this.count('loadTracesOmitted');
    this.active++;
    this.gauge('loadsActive', this.active);
    return trace;
  }
  finishLoad(trace: LoadTrace | undefined, error?: unknown) {
    if (!trace || trace.status !== 'loading') return;
    trace.status = error === undefined ? 'ready' : 'error';
    trace.readyMs = this.now() - trace.started;
    if (error !== undefined) trace.error = error instanceof Error ? error.message : String(error);
    this.sample('loadTotalMs', trace.readyMs);
    this.active--; this.gauge('loadsActive', this.active);
  }
  firstDraw(id: number | undefined) {
    if (id === undefined) return;
    const trace = this.loads.find(t => t.id === id);
    if (!trace || trace.firstDrawMs !== null) return;
    trace.firstDrawMs = this.now() - trace.started;
    if (trace.coverage === 'complete') {
      trace.firstCoverageMs = trace.firstDrawMs;
      if (trace.targetQualityReached !== false) trace.targetQualityMs = trace.firstDrawMs;
    }
  }
  snapshot() {
    return { schemaVersion: 1, elapsedMs: this.now() - this.runStarted,
      percentiles: 'nearest-rank; até 20000 amostras recentes por série; count/mean/min/max acumulados',
      metrics: Object.fromEntries([...this.metrics].map(([key, value]) => [key, value.summary()])),
      counters: { ...this.counters }, gauges: structuredClone(this.gauges), loads: structuredClone(this.loads),
      unavailable: { requestQueue: TERRAIN_CONFIG.active === 'worker' ? 'Disponível em gauges tilePipeline' : 'Legado sem scheduler', workerQueue: TERRAIN_CONFIG.active === 'worker' ? 'Disponível em gauges workers' : 'Legado sem workers',
        cpuCacheHitRate: TERRAIN_CONFIG.active === 'worker' ? 'Hits e misses em gauges cpuResources' : 'Legado sem cache CPU por tile', gpuCacheHitRate: TERRAIN_CONFIG.active === 'worker' ? 'Hits e misses em gauges gpuResources' : 'Legado sem cache GPU por tile',
        inFlightBytes: TERRAIN_CONFIG.active === 'worker' ? 'Reservas estimadas em gauges; não são RAM total' : 'Image não expõe bytes parciais', metadataBytes: 'Objetos JS sem medição exata',
        isolatedDecodeMs: TERRAIN_CONFIG.active === 'worker' ? 'Decode e conversão em worker.decodeWorkerMs; sem aquisição de rede' : 'Image.decode inclui aquisição e decode; Resource Timing mede aquisição separadamente',
        isolatedUploadMs: TERRAIN_CONFIG.active === 'worker' ? 'Despacho CPU em gpuResources.lastDispatchMs; conclusão por fence; não é duração isolada da GPU' : 'Upload observado por callback; seu tempo está incluído na submissão do primeiro desenho' } };
  }
}

export const terrainMetrics = new TerrainMetrics();
export const TERRAIN_CONFIG = terrainConfig(typeof location === 'undefined' ? '' : location.search);
terrainMetrics.enabled = TERRAIN_CONFIG.enabled;
