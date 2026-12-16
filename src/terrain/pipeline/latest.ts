/** Geração local de uma vista: só a operação corrente pode publicar dado ou erro. */
export class LatestOperation<T> {
  private readonly discard?: (value: T) => void;
  constructor(discard?: (value: T) => void) { this.discard = discard; }
  private active: { key: string; controller: AbortController; promise: Promise<void> } | null = null;
  cancel() { const active = this.active; this.active = null; active?.controller.abort(); }
  run(key: string, work: (signal: AbortSignal) => Promise<T>, publish: (value: T) => void, failure: (error: unknown) => void): Promise<void> {
    if (this.active?.key === key) return this.active.promise;
    this.cancel();
    const current = { key, controller: new AbortController(), promise: Promise.resolve() };
    this.active = current;
    current.promise = Promise.resolve().then(async () => {
      try {
        current.controller.signal.throwIfAborted();
        const value = await work(current.controller.signal);
        if (this.active === current && !current.controller.signal.aborted) publish(value);
        else this.discard?.(value);
      } catch (error) {
        if (this.active === current && !current.controller.signal.aborted) failure(error);
      } finally { if (this.active === current) this.active = null; }
    });
    return current.promise;
  }
}
