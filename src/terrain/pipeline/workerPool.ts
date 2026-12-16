import { abortError, PipelineError } from './scheduler.ts';
import type { TaskInputs, TaskKind, TaskOutputs, Timed } from './tasks.ts';
export type WorkerPort = Pick<Worker, 'postMessage' | 'terminate' | 'onmessage' | 'onerror' | 'onmessageerror'>;
interface Work { id: number; kind: TaskKind; prepare: () => { input: unknown; transfer: ArrayBuffer[] };
  resolve: (result: Timed<unknown>) => void; reject: (error: unknown) => void; cleanup: () => void; timer?: ReturnType<typeof setTimeout> }
interface Slot { worker: WorkerPort; work: Work | null }
export interface PoolStats { active: number; queued: number; peakActive: number; peakQueued: number; completed: number; terminated: number; timeouts: number }
export class TerrainWorkerPool {
  private slots: Slot[] = [];
  private queue: Work[] = [];
  private sequence = 0;
  private disposed = false;
  private readonly factory: () => WorkerPort;
  private readonly size: number;
  private readonly queueLimit: number;
  private readonly timeoutMs: number;
  private readonly notify?: (stats: PoolStats) => void;
  private stats: PoolStats = { active: 0, queued: 0, peakActive: 0, peakQueued: 0, completed: 0, terminated: 0, timeouts: 0 };
  constructor(factory: () => WorkerPort, options: { size?: number; queueLimit?: number; timeoutMs?: number; onChange?: (stats: PoolStats) => void } = {}) {
    this.factory = factory; this.size = options.size ?? 2; this.queueLimit = options.queueLimit ?? 8; this.timeoutMs = options.timeoutMs ?? 20000; this.notify = options.onChange;
    for (const value of [this.size, this.queueLimit, this.timeoutMs]) if (!Number.isSafeInteger(value) || value < 1) throw new Error('Limite de worker inválido');
  }
  snapshot(): PoolStats { return { ...this.stats }; }
  private publish() {
    this.stats.active = this.slots.filter(s => s.work).length; this.stats.queued = this.queue.length;
    this.stats.peakActive = Math.max(this.stats.peakActive, this.stats.active); this.stats.peakQueued = Math.max(this.stats.peakQueued, this.stats.queued);
    this.notify?.(this.snapshot());
  }
  run<K extends TaskKind>(kind: K, prepare: () => { input: TaskInputs[K]; transfer: ArrayBuffer[] }, signal: AbortSignal): Promise<Timed<TaskOutputs[K]>> {
    if (this.disposed || signal.aborted) return Promise.reject(abortError());
    if (this.queue.length >= this.queueLimit) return Promise.reject(new PipelineError('Fila de workers cheia'));
    return new Promise((resolve, reject) => {
      const work: Work = { id: ++this.sequence, kind, prepare, resolve: resolve as Work['resolve'], reject, cleanup: () => signal.removeEventListener('abort', cancel) };
      const cancel = () => {
        const queued = this.queue.indexOf(work);
        if (queued >= 0) { this.queue.splice(queued, 1); work.cleanup(); reject(abortError()); }
        else { const slot = this.slots.find(s => s.work === work); if (slot) this.fail(slot, abortError()); }
        this.publish(); this.pump();
      };
      signal.addEventListener('abort', cancel, { once: true }); this.queue.push(work); this.publish(); this.pump();
    });
  }
  private fail(slot: Slot, error: Error) {
    const work = slot.work; slot.work = null; slot.worker.terminate(); this.stats.terminated++;
    this.slots = this.slots.filter(s => s !== slot);
    if (work) { clearTimeout(work.timer); work.cleanup(); work.reject(error); }
    this.publish(); this.pump();
  }
  private pump() {
    if (this.disposed) return;
    while (this.queue.length) {
      let slot = this.slots.find(s => !s.work);
      if (!slot && this.slots.length < this.size) {
        try {
          const worker = this.factory(); slot = { worker, work: null }; const created = slot;
          worker.onmessage = event => {
            const work = created.work, message = event.data;
            if (!work || message.id !== work.id) return;
            clearTimeout(work.timer); work.cleanup(); created.work = null;
            if (message.ok) { this.stats.completed++; work.resolve(message.result); }
            else work.reject(new PipelineError(message.message ?? 'Falha no processamento'));
            this.publish(); this.pump();
          };
          worker.onerror = event => { event.preventDefault?.(); this.fail(created, new PipelineError('Worker falhou; tente novamente', true)); };
          worker.onmessageerror = () => this.fail(created, new PipelineError('Mensagem de worker inválida', true));
          this.slots.push(slot);
        } catch (error) {
          for (const work of this.queue.splice(0)) { work.cleanup(); work.reject(error); } this.publish(); return;
        }
      }
      if (!slot) return;
      const work = this.queue.shift()!; slot.work = work; const activeSlot = slot;
      work.timer = setTimeout(() => { this.stats.timeouts++; this.fail(activeSlot, new PipelineError('Worker excedeu o tempo limite', true)); }, this.timeoutMs);
      try { const { input, transfer } = work.prepare(); slot.worker.postMessage({ id: work.id, kind: work.kind, input }, transfer); }
      catch (error) { this.fail(slot, new PipelineError(error instanceof Error ? error.message : String(error))); }
      this.publish();
    }
  }
  dispose() {
    this.disposed = true;
    for (const work of this.queue.splice(0)) { work.cleanup(); work.reject(abortError()); }
    for (const slot of [...this.slots]) this.fail(slot, abortError());
  }
}
