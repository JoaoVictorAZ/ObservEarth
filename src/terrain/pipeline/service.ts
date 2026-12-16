import { urlDoTerreno } from '../core/urlTerreno.ts';
import { terrainMetrics } from '../../diagnostics/terrainMetrics.ts';
import { QUALIDADES, nivelDoBloco, type Caixa, type Qualidade, type RelevoPronto, type TileDEM } from '../../bloco/relevoCalculo.ts';
import { tilesMercator } from '../../tiles.ts';
import { TerrariumSource } from '../sources/terrarium.ts';
import { acquireTile, TileSizeError } from '../sources/browserIO.ts';
import type { TileCoord, TileResult } from '../core/contracts.ts';
import { ServicoDeAnalise } from '../analysis/servico.ts';
import { PriorityScheduler, PipelineError, abortError, type Lease, type SchedulerStats } from './scheduler.ts';
import { TerrainWorkerPool, type PoolStats } from './workerPool.ts';
import { transferBuffers, type PreparedMesh, type Timed } from './tasks.ts';
import { cpuResources, ownResidency, fittingQuality, BudgetError } from '../resources/memory.ts';

const MiB = 1024 ** 2;
function schedulerMetrics(prefix: string, s: SchedulerStats) {
  for (const [key, value] of Object.entries(s)) terrainMetrics.gauge(`${prefix}.${key}`, value);
}
function poolMetrics(s: PoolStats) { for (const [key, value] of Object.entries(s)) terrainMetrics.gauge(`workers.${key}`, value); }
function collect<T>(result: Timed<T>): T {
  for (const [name, ms] of Object.entries(result.timings)) terrainMetrics.sample(`worker.${name}`, ms);
  return result.value;
}
/** Um serviço por aplicação: limites e deduplicação são compartilhados pelas vistas. */
export class TerrainPipeline {
  readonly tiles = new PriorityScheduler({ concurrency: 6, perSource: 6, queueLimit: 64, byteLimit: 64 * MiB, onChange: s => schedulerMetrics('tilePipeline', s) });
  readonly stages = new PriorityScheduler({ concurrency: 2, perSource: 2, queueLimit: 4, byteLimit: 384 * MiB,
    attempts: 1, timeoutMs: 90000, onChange: s => schedulerMetrics('stagePipeline', s) });
  readonly workers: TerrainWorkerPool;
  private readonly source = new TerrariumSource({ version: 'unversioned-contract-v1-legacy-alpha' });
  private sequence = 0;
  constructor(workers?: TerrainWorkerPool) {
    if (!workers && typeof Worker === 'undefined') throw new PipelineError('Este ambiente não suporta workers de terreno. Use terrainPath=legacy para o caminho anterior.');
    this.workers = workers ?? new TerrainWorkerPool(() => {
      if (typeof Worker === 'undefined') throw new PipelineError('Este ambiente não suporta workers de terreno. Use terrainPath=legacy para o caminho anterior.');
      return new Worker(new URL('./terrain.worker.ts', import.meta.url), { type: 'module', name: 'observearth-terrain' });
    }, { size: 2, queueLimit: 8, timeoutMs: 20000, onChange: poolMetrics });
  }
  snapshot() { return { tiles: this.tiles.snapshot(), stages: this.stages.snapshot(), workers: this.workers.snapshot(), cpu: cpuResources.snapshot() }; }
  /**
   * Um tile de DEM pelo caminho de sempre: escalonador de tiles, worker de
   * decode, residência no cache de CPU. Público desde a E7.3 porque a análise
   * lê os vizinhos do halo por aqui -- e ler por outro caminho seria contar a
   * memória do halo fora do orçamento.
   */
  readDem(coord: TileCoord, signal: AbortSignal): Promise<Lease<TileResult>> { return this.tile(coord, signal); }
  get demInfo() { return this.source.info; }
  private async tile(tile: TileCoord, signal: AbortSignal): Promise<Lease<TileResult>> {
    const description = this.source.describe(tile), cost = this.source.estimate(tile);
    const cached=cpuResources.acquire(description.key);if(cached)return cached as Lease<TileResult>;
    const transient = await this.tiles.request(description.key, this.source.info.identity.dataset,
      cost.maxEncodedBytes + cost.decodedBytes + cost.temporaryBytesEstimate, 0, signal, async requestSignal => {
        terrainMetrics.count('tileRequests');
        const encoded = await acquireTile(urlDoTerreno(tile.z, tile.y, tile.x), requestSignal, cost.maxEncodedBytes)
          .catch(error => { if (requestSignal.aborted) throw abortError(); throw new PipelineError(String(error), !(error instanceof TileSizeError)); });
        if (requestSignal.aborted) throw abortError();
        if (encoded.status === 404) return { kind: 'absent', reason: 'not-found' } as const;
        if (encoded.status < 200 || encoded.status >= 300) throw new PipelineError(`HTTP ${encoded.status}`,
          encoded.status >= 500 || encoded.status === 408 || encoded.status === 429);
        const result = collect(await this.workers.run('decode', () => ({ input: { coord: tile, encoded }, transfer: [encoded.bytes.buffer as ArrayBuffer] }), requestSignal));
        if (result.kind === 'error') throw new PipelineError(result.message, result.retryable);
        if (result.kind === 'cancelled') throw abortError();
        return result;
      }, result => result.kind === 'data' ? result.payload.bytes : 0).result;
    if(signal.aborted){transient.release();throw abortError();}
    if(transient.value.kind!=='data')return transient;
    try{const resident=cpuResources.admit(description.key,transient.value,transient.value.payload.bytes) as Lease<TileResult>;transient.release();return resident;}
    catch(error){if(error instanceof BudgetError)return transient;transient.release();throw error;}
  }
  async relief(cx: Caixa, quality: Qualidade, signal: AbortSignal): Promise<RelevoPronto> {
    signal.throwIfAborted();const requestedQuality=quality;quality=fittingQuality(quality);
    const key=`grid-v1:${this.source.info.identity.version}:${quality}:${cx.latSul},${cx.latNorte},${cx.lngOeste},${cx.lngLeste}`;
    const cached=cpuResources.acquire(key);
    if(cached)return {...cached.value as RelevoPronto,requestedQuality,residency:ownResidency(cpuResources,key,cached)};
    const q = QUALIDADES[quality], level = nivelDoBloco(cx.lngLeste - cx.lngOeste, q.amostras);
    const planned = tilesMercator(cx.lngOeste, cx.latSul, cx.lngLeste, cx.latNorte, level), requested = planned.slice(0, q.tiles);
    // Duas cópias do DEM + grade, ordenação, objetos e temporários. Mesh tem reserva separada.
    const bytes = q.amostras ** 2 * 32 + requested.length * 256 ** 2 * 10 + MiB;
    const lease = await this.stages.request(`grid:${++this.sequence}`, 'block', bytes, 1, signal, async taskSignal => {
      const leases: Lease<TileResult>[] = [], ready: TileDEM[] = []; let next = 0;
      try {
        const completed = await Promise.allSettled(Array.from({ length: Math.min(6, requested.length) }, async () => {
          while (next < requested.length) {
            if (taskSignal.aborted) throw abortError();
            const tile = requested[next++];
            try {
              const item = await this.tile(tile, taskSignal); leases.push(item);
              if (taskSignal.aborted) throw abortError();
              if (item.value.kind === 'data') {
                const p = item.value.payload; ready.push({ tile, valores: p.heights, valido: p.valid, largura: p.width });
              } else terrainMetrics.count('tileAbsences');
            } catch (error) {
              if (taskSignal.aborted || (error instanceof Error && error.name === 'AbortError')) throw error;
              if (error instanceof Error && /indisponível neste ambiente|suporta workers/.test(error.message)) throw error;
              terrainMetrics.count('tileFailures');
            }
          }
        }));
        const failed = completed.find(r => r.status === 'rejected');
        if (failed?.status === 'rejected') throw failed.reason;
        if (taskSignal.aborted) throw abortError();
        // Mesma ordem do legado, inclusive nas amostras sobre bordas de tiles.
        ready.sort((a, b) => requested.indexOf(a.tile) - requested.indexOf(b.tile));
        const output = await this.workers.run('grid', () => {
          const copies = ready.map(t => ({ ...t, valores: t.valores.slice(), valido: t.valido.slice() }));
          const input = { caixa: cx, qualidade: quality, tiles: copies, planned: planned.length, requested: requested.length };
          return { input, transfer: transferBuffers(input) };
        }, taskSignal);
        return { ...collect(output), pipeline: 'worker' as const, resourceKey:key, actualQuality:quality };
      } finally { for (const item of leases) item.release(); }
    }, r => (r.campo.valores as Float32Array).byteLength + (r.campo.valido?.byteLength ?? 0)).result;
    try {
      if(signal.aborted)throw abortError();const value=lease.value;
      // Falha parcial é contabilizada, mas não reutilizada como se fosse uma cobertura completa.
      const residentKey=value.tilesFalhos||!value.tiles?`${key}:partial:${++this.sequence}`:key;
      const resident=cpuResources.admit(residentKey,value,(value.campo.valores as Float32Array).byteLength+(value.campo.valido?.byteLength??0));
      return {...resident.value as RelevoPronto,resourceKey:residentKey,requestedQuality,residency:ownResidency(cpuResources,residentKey,resident)};
    } finally { lease.release(); }
  }
  // O EXAGERO SAIU DA ASSINATURA (E5.2). A malha e' construida em
  // y = altitude/1000 e o exagero vira uniform no vertice, entao o mesmo mesh
  // em cache serve a qualquer exagero -- e mexer no controle nao chega ate' aqui.
  async mesh(relevo: RelevoPronto, seaThreshold: number, signal: AbortSignal): Promise<Lease<PreparedMesh>> {
    const n = relevo.campo.nx * relevo.campo.ny;
    // Grade copiada, índices, posições, normais, água (até 6 vértices/célula) e temporários.
    const reservation = n * 256 + 4 * MiB;
    return this.stages.request(`mesh:${++this.sequence}`, 'block', reservation, 2, signal, async taskSignal => {
      const output = await this.workers.run('mesh', () => {
        const copy = { ...relevo, residency:undefined, campo: { ...relevo.campo, valores: new Float32Array(relevo.campo.valores), valido: relevo.campo.valido?.slice() } };
        const input = { relevo: copy, seaThreshold }; return { input, transfer: transferBuffers(input) };
      }, taskSignal);
      return collect(output);
    }, result => transferBuffers(result).reduce((sum, buffer) => sum + buffer.byteLength, 0)).result;
  }
  dispose() { this.stages.dispose(); this.tiles.dispose(); this.workers.dispose(); }
}
let pipeline: TerrainPipeline | null = null;
export function terrainPipeline(): TerrainPipeline { return pipeline ??= new TerrainPipeline(); }

/**
 * A análise de terreno sobre o pipeline da aplicação. (E7.2/E7.3)
 *
 * Nenhum recurso novo: o estágio, o cache de CPU e os workers são os mesmos do
 * terreno. É o que faz a análise obedecer ao mesmo orçamento e aparecer no
 * mesmo diagnóstico, em vez de ter limites próprios que ninguém consulta.
 */
let analysis: ServicoDeAnalise | null = null;
export function terrainAnalysis(): ServicoDeAnalise {
  if (analysis) return analysis;
  const p = terrainPipeline();
  return analysis = new ServicoDeAnalise({
    // A MESMA fonte do pipeline, e não uma segunda instancia com a mesma
    // versao: se um dia as duas divergissem, as chaves da analise apontariam
    // para um dataset e as leituras viriam de outro.
    info: p.demInfo,
    ler: (coord, signal) => p.readDem(coord, signal),
    calcular: async (entrada, signal) => collect(await p.workers.run('derivadas',
      () => ({ input: entrada, transfer: transferBuffers(entrada) }), signal)),
    sombrear: async (gradiente, opcoes, signal) => collect(await p.workers.run('sombreamento', () => {
      // CÓPIA, e não o gradiente residente: transferir o buffer que o cache
      // guarda o deixaria vazio no remetente (nota de propriedade da E2).
      const input = { gradiente: { declividadeGraus: gradiente.declividadeGraus.slice(),
        orientacaoGraus: gradiente.orientacaoGraus.slice(), valido: gradiente.valido.slice() }, opcoes };
      return { input, transfer: transferBuffers(input) };
    }, signal)),
    escalonador: p.stages,
    cache: cpuResources,
  });
}
