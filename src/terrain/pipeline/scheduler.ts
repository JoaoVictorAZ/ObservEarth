export function abortError(): Error { const error = new Error('Operação cancelada'); error.name = 'AbortError'; return error; }
export class PipelineError extends Error {
  readonly retryable: boolean;
  constructor(message: string, retryable = false) { super(message); this.retryable = retryable; }
}
export interface Lease<T> { readonly value: T; release(): void }
export interface Ticket<T> { readonly result: Promise<Lease<T>>; setPriority(value: number): void; cancel(): void }
export interface SchedulerOptions { concurrency?: number; perSource?: number; queueLimit?: number; byteLimit?: number;
  attempts?: number; timeoutMs?: number; retryBaseMs?: number; random?: () => number; onChange?: (stats: SchedulerStats) => void }
export interface SchedulerStats { active: number; queued: number; reservedBytes: number; peakActive: number; peakQueued: number;
  peakBytes: number; started: number; retries: number; cancelled: number; deduplicated: number; rejected: number; waitingForBytes: number;
  /** vistas com trabalho pendente ou em curso, e a cota vigente de cada uma (E6.4) */
  vistas: number; cotaPorVista: number; adiadosPorCota: number }
interface Consumer { priority: number; resolve: (lease: Lease<unknown>) => void; reject: (error: unknown) => void;
  cleanup: () => void; delivered: boolean; vista: string }
interface Job { key: string; source: string; bytes: number; reserved: number; retainedBytes: (value: unknown) => number; sequence: number; state: 'queued' | 'active' | 'ready';
  clients: Set<Consumer>; controller: AbortController; run: (signal: AbortSignal) => Promise<unknown>; value?: unknown;
  /** as vistas contabilizadas na ativação; ver `pump` (E6.4) */
  vistas?: Set<string> }
const bounded = (v: number, min: number, name: string) => {
  if (!Number.isSafeInteger(v) || v < min) throw new Error(`${name} inválido`); return v;
};
export function delay(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const cancel = () => { clearTimeout(timer); signal.removeEventListener('abort', cancel); reject(abortError()); };
    const timer = setTimeout(() => { signal.removeEventListener('abort', cancel); resolve(); }, ms);
    signal.addEventListener('abort', cancel, { once: true }); if (signal.aborted) cancel();
  });
}
/** Deduplicação só enquanto houver consumidores; isto não é um cache persistente. */
export class PriorityScheduler {
  private readonly config: Required<Omit<SchedulerOptions, 'onChange'>>;
  private readonly onChange?: SchedulerOptions['onChange'];
  private readonly jobs = new Map<string, Job>();
  private readonly activeSources = new Map<string, number>();
  private readonly activeViews = new Map<string, number>();
  private sequence = 0;
  private scheduled = false;
  private disposed = false;
  private readonly stats: SchedulerStats = { active: 0, queued: 0, reservedBytes: 0, peakActive: 0, peakQueued: 0,
    peakBytes: 0, started: 0, retries: 0, cancelled: 0, deduplicated: 0, rejected: 0, waitingForBytes: 0,
    vistas: 0, cotaPorVista: 0, adiadosPorCota: 0 };
  constructor(options: SchedulerOptions = {}) {
    this.config = { concurrency: 6, perSource: 6, queueLimit: 256, byteLimit: 64 * 1024 ** 2,
      attempts: 3, timeoutMs: 15000, retryBaseMs: 150, random: Math.random, ...options };
    for (const key of ['concurrency', 'perSource', 'queueLimit', 'byteLimit', 'attempts', 'timeoutMs'] as const) bounded(this.config[key], 1, key);
    bounded(this.config.retryBaseMs, 0, 'retryBaseMs'); this.onChange = options.onChange;
  }
  snapshot(): SchedulerStats { return { ...this.stats }; }
  private publish() {
    this.stats.peakActive = Math.max(this.stats.peakActive, this.stats.active);
    this.stats.peakQueued = Math.max(this.stats.peakQueued, this.stats.queued);
    this.stats.peakBytes = Math.max(this.stats.peakBytes, this.stats.reservedBytes);
    this.onChange?.(this.snapshot());
  }
  /**
   * `vista` é quem PEDE, e não o que se pede. (E6.4)
   *
   * Sem ela o escalonador não distingue duas superfícies disputando a mesma
   * fila: `pump` ordena por prioridade, e uma vista que produz prioridades
   * altas — porque está perto do terreno, por exemplo — toma todos os slots e
   * a outra fica esperando sem nunca ser a maior. Com a vista declarada, a
   * cota divide a concorrência entre quem está pedindo.
   *
   * O padrão é uma vista só, e nesse caso a cota é a concorrência inteira: o
   * comportamento de antes da E6.4 é o caso particular de uma vista.
   */
  request<T>(key: string, source: string, bytes: number, priority: number, signal: AbortSignal,
    run: (signal: AbortSignal) => Promise<T>, retainedBytes: (value: T) => number = () => bytes,
    vista = ''): Ticket<T> {
    bounded(bytes, 0, 'bytes'); if (!Number.isFinite(priority)) throw new Error('Prioridade inválida');
    if (this.disposed || signal.aborted || bytes > this.config.byteLimit) {
      this.stats.rejected++; this.publish();
      return { result: Promise.reject(signal.aborted ? abortError() : new PipelineError('Pipeline indisponível ou item excede orçamento')), cancel() {}, setPriority() {} };
    }
    let job = this.jobs.get(key);
    if (job && (job.source !== source || job.bytes !== bytes)) throw new Error('Chave compartilhada com custo/fonte incompatível');
    if (!job) {
      if (this.stats.queued >= this.config.queueLimit) {
        this.stats.rejected++; this.publish();
        return { result: Promise.reject(new PipelineError('Fila de terreno cheia; aguarde ou reduza a demanda')), cancel() {}, setPriority() {} };
      }
      job = { key, source, bytes, reserved: 0, retainedBytes: retainedBytes as Job['retainedBytes'], sequence: ++this.sequence, state: 'queued', clients: new Set(), controller: new AbortController(), run };
      this.jobs.set(key, job); this.stats.queued++;
    } else this.stats.deduplicated++;
    const current = job;
    let client: Consumer;
    const cancel = () => {
      if (!current.clients.has(client) || client.delivered) return;
      this.stats.cancelled++;
      if (!client.delivered) client.reject(abortError());
      this.remove(current, client); this.publish();
    };
    const result = new Promise<Lease<T>>((resolve, reject) => {
      client = { priority, vista, resolve: resolve as (lease: Lease<unknown>) => void, reject, delivered: false,
        cleanup: () => signal.removeEventListener('abort', cancel) };
      current.clients.add(client); signal.addEventListener('abort', cancel, { once: true });
      if (current.state === 'ready') this.deliver(current, client);
    });
    this.publish(); this.pumpSoon();
    return { result, cancel, setPriority: value => { if (!Number.isFinite(value)) throw new Error('Prioridade inválida'); client.priority = value; this.pumpSoon(); } };
  }
  private deliver(job: Job, client: Consumer) {
    client.delivered = true;
    // Depois da entrega, somente release libera a reserva: abortar não invalida buffers em uso.
    client.cleanup();
    client.resolve({ value: job.value, release: () => this.remove(job, client) });
  }
  private remove(job: Job, client: Consumer) {
    client.cleanup(); if (!job.clients.delete(client) || job.clients.size) return;
    if (this.jobs.get(job.key) === job) this.jobs.delete(job.key);
    if (job.state === 'queued') this.stats.queued--;
    else if (job.state === 'ready') { this.stats.reservedBytes -= job.reserved; job.reserved = 0; job.value = undefined; }
    // Trabalho ativo mantém slot/reserva até confirmar encerramento, mesmo se ignorar o sinal.
    job.controller.abort(); this.publish(); this.pumpSoon();
  }
  private pumpSoon() {
    if (this.scheduled) return; this.scheduled = true;
    queueMicrotask(() => { this.scheduled = false; this.pump(); });
  }
  private pump() {
    if (this.disposed) return;
    const queued = [...this.jobs.values()].filter(j => j.state === 'queued')
      .sort((a, b) => Math.max(...[...b.clients].map(c => c.priority)) - Math.max(...[...a.clients].map(c => c.priority)) || a.sequence - b.sequence);

    // COTA POR VISTA, RECALCULADA A CADA PASSAGEM. (E6.4)
    //
    // Divide a concorrência entre as vistas que têm trabalho AGORA, e não entre
    // as que já existiram. Fixar a cota na abertura da vista deixaria metade da
    // fila ociosa depois que a outra fecha -- e o orçamento existe para ser
    // gasto, não para ser respeitado em silêncio.
    //
    // O piso de 1 é o que a torna uma garantia em vez de uma proporção: com
    // sete vistas e concorrência 6, `floor` daria zero e NENHUMA andaria.
    const vistas = new Set<string>();
    for (const job of this.jobs.values()) for (const c of job.clients) vistas.add(c.vista);
    const cota = Math.max(1, Math.floor(this.config.concurrency / Math.max(1, vistas.size)));
    this.stats.vistas = vistas.size; this.stats.cotaPorVista = cota;

    this.stats.waitingForBytes = 0;
    for (const job of queued) {
      if (this.stats.active >= this.config.concurrency) break;
      if ((this.activeSources.get(job.source) ?? 0) >= this.config.perSource) continue;
      // Um job pode servir a mais de uma vista — é o mesmo tile pedido por
      // duas. Basta UMA delas estar abaixo da cota: o trabalho beneficia essa,
      // e recusá-lo por causa das outras seria punir a deduplicação.
      const suas = new Set([...job.clients].map(c => c.vista));
      if (vistas.size > 1 && [...suas].every(v => (this.activeViews.get(v) ?? 0) >= cota)) {
        this.stats.adiadosPorCota++; continue;
      }
      if (this.stats.reservedBytes + job.bytes > this.config.byteLimit) { this.stats.waitingForBytes++; continue; }
      job.state = 'active'; job.reserved = job.bytes; this.stats.active++; this.stats.queued--; this.stats.reservedBytes += job.bytes; this.stats.started++;
      this.activeSources.set(job.source, (this.activeSources.get(job.source) ?? 0) + 1);
      job.vistas = suas;
      for (const v of suas) this.activeViews.set(v, (this.activeViews.get(v) ?? 0) + 1);
      this.publish(); void this.execute(job);
    }
    this.publish();
  }
  private async execute(job: Job) {
    try {
      let value: unknown;
      for (let attempt = 1; ; attempt++) {
        const controller = new AbortController(); let timedOut = false;
        const cancel = () => controller.abort(); job.controller.signal.addEventListener('abort', cancel, { once: true });
        if (job.controller.signal.aborted) controller.abort();
        const timer = setTimeout(() => { timedOut = true; controller.abort(); }, this.config.timeoutMs);
        let failure: unknown;
        try { value = await job.run(controller.signal); if (timedOut) throw new PipelineError('Tempo limite de terreno', true); }
        catch (error) { failure = timedOut ? new PipelineError('Tempo limite de terreno', true) : error; }
        finally { clearTimeout(timer); job.controller.signal.removeEventListener('abort', cancel); }
        if (job.controller.signal.aborted) throw abortError();
        if (!failure) break;
        if (!(failure instanceof PipelineError) || !failure.retryable || attempt >= this.config.attempts) throw failure;
        this.stats.retries++; this.publish();
        await delay(this.config.retryBaseMs * 2 ** (attempt - 1) * (0.75 + this.config.random() * 0.5), job.controller.signal);
      }
      const retained = job.retainedBytes(value);
      if (!Number.isSafeInteger(retained) || retained < 0 || retained > job.bytes) throw new PipelineError('Resultado excedeu reserva');
      this.stats.reservedBytes -= job.reserved - retained; job.reserved = retained;
      job.state = 'ready'; job.value = value;
      for (const client of job.clients) this.deliver(job, client);
    } catch (error) {
      for (const client of job.clients) { client.cleanup(); client.reject(error); }
      job.clients.clear();
      if (this.jobs.get(job.key) === job) this.jobs.delete(job.key);
    } finally {
      this.stats.active--;
      const left = (this.activeSources.get(job.source) ?? 1) - 1;
      if (left) this.activeSources.set(job.source, left); else this.activeSources.delete(job.source);
      // O MESMO conjunto contabilizado na ativação, e não o de agora: clientes
      // entram e saem enquanto o trabalho corre, e decrementar por um conjunto
      // diferente deixaria a conta permanentemente torta.
      for (const v of job.vistas ?? []) {
        const resta = (this.activeViews.get(v) ?? 1) - 1;
        if (resta > 0) this.activeViews.set(v, resta); else this.activeViews.delete(v);
      }
      job.vistas = undefined;
      if (!job.clients.size) { this.stats.reservedBytes -= job.reserved; job.reserved = 0; job.value = undefined; }
      this.publish(); this.pumpSoon();
    }
  }
  dispose() {
    this.disposed = true;
    for (const job of [...this.jobs.values()]) for (const client of [...job.clients]) {
      if (!client.delivered) client.reject(abortError()); this.remove(job, client);
    }
  }
}
