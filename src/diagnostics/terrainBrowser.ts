import { terrainMetrics } from './terrainMetrics.ts';

/** Observa tarefas longas da página. Correlação temporal não prova atribuição ao terreno. */
export function observeTerrainPage() {
  if (!terrainMetrics.enabled || typeof PerformanceObserver === 'undefined') return () => {};
  const observers: PerformanceObserver[] = [];
  if (PerformanceObserver.supportedEntryTypes.includes('longtask')) {
    const observer = new PerformanceObserver(list => {
      for (const entry of list.getEntries()) terrainMetrics.sample('pageLongTaskMs', entry.duration);
    });
    observer.observe({ type: 'longtask' }); observers.push(observer);
  }
  const visibility = () => terrainMetrics.count('visibilityChanges');
  document.addEventListener('visibilitychange', visibility);
  return () => { observers.forEach(o => o.disconnect()); document.removeEventListener('visibilitychange', visibility); };
}

interface TimerExtension { TIME_ELAPSED_EXT: number; GPU_DISJOINT_EXT: number }
/** Queries assíncronas: nunca espera GPU nem usa finish/readPixels para medir tempo. */
export class TerrainGpuTimer {
  private gl: WebGL2RenderingContext;
  private ext: TimerExtension | null;
  private pending: WebGLQuery[] = [];
  private active: WebGLQuery | null = null;
  readonly supported: boolean;
  constructor(gl: WebGL2RenderingContext) {
    this.gl = gl;
    this.ext = terrainMetrics.enabled ? gl.getExtension('EXT_disjoint_timer_query_webgl2') : null;
    this.supported = !!this.ext;
  }
  begin() {
    const { gl, ext } = this;
    if (!ext || gl.isContextLost()) return;
    if (gl.getParameter(ext.GPU_DISJOINT_EXT)) { this.clear(); terrainMetrics.count('gpuDisjoint'); return; }
    while (this.pending.length && gl.getQueryParameter(this.pending[0], gl.QUERY_RESULT_AVAILABLE)) {
      const q = this.pending.shift()!;
      terrainMetrics.sample('gpuBlockMs', gl.getQueryParameter(q, gl.QUERY_RESULT) / 1e6);
      gl.deleteQuery(q);
    }
    if (this.pending.length >= 8 || gl.getQuery(ext.TIME_ELAPSED_EXT, gl.CURRENT_QUERY)) return;
    const query = gl.createQuery();
    if (!query) return;
    this.active = query; gl.beginQuery(ext.TIME_ELAPSED_EXT, query);
  }
  end() {
    if (!this.active || !this.ext) return;
    if (!this.gl.isContextLost()) { this.gl.endQuery(this.ext.TIME_ELAPSED_EXT); this.pending.push(this.active); }
    this.active = null;
  }
  clear() {
    for (const q of this.pending) this.gl.deleteQuery(q);
    this.pending = [];
  }
  dispose() { this.end(); this.clear(); }
}

export function downloadTerrainReport(report: unknown) {
  const url = URL.createObjectURL(new Blob([JSON.stringify(report, null, 2)], { type: 'application/json' }));
  const link = document.createElement('a'); link.href = url; link.download = 'observearth-terrain-diagnostics.json';
  link.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
}
