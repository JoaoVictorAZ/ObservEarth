import type { GPUHandle, TerrainPayload, TileResult } from './contracts.ts';
import { integer } from './spatial.ts';

export interface RequestToken { readonly key: string; readonly generation: number; readonly attempt: number }
export interface UploadToken { readonly key: string; readonly epoch: number; readonly contextGeneration: number }
/** Disponibilidade, residência e seleção são dimensões diferentes. Seleção pertence ao frame. */
export class TileLifecycle {
  readonly key: string;
  private request: RequestToken | null = null;
  private generation = -1;
  private attempt = 0;
  private epoch = 0;
  private upload: UploadToken | null = null;
  private cpu: TerrainPayload | null = null;
  private gpu: GPUHandle | null = null;
  private requestState: 'idle' | 'loading' | 'failed' | 'absent' = 'idle';
  private gpuState: 'missing' | 'uploading' | 'submitted' | 'ready' = 'missing';
  constructor(key: string) { if (!key) throw new Error('Chave vazia'); this.key = key; }
  snapshot() {
    return Object.freeze({ request: this.requestState, cpu: this.cpu ? 'ready' : 'missing', gpu: this.gpuState,
      generation: this.generation, cpuBytes: this.cpu?.bytes ?? 0, gpuBytes: this.gpu?.bytesEstimate ?? 0 });
  }
  begin(generation: number): RequestToken {
    integer(generation, 0, Number.MAX_SAFE_INTEGER, 'geração');
    if (generation < this.generation) throw new Error('Geração obsoleta');
    if (this.cpu) throw new Error('Liberar payload antes de substituí-lo');
    this.generation = generation; this.requestState = 'loading';
    return this.request = Object.freeze({ key: this.key, generation, attempt: ++this.attempt });
  }
  finish(token: RequestToken, result: TileResult): boolean {
    if (token !== this.request) return false;
    if (result.kind === 'data' && result.payload.key !== this.key) throw new Error('Payload de outro tile');
    this.request = null;
    this.requestState = result.kind === 'error' ? 'failed' : result.kind === 'absent' ? 'absent' : 'idle';
    if (result.kind === 'data') this.cpu = result.payload;
    return true;
  }
  cancel(token: RequestToken): boolean { return this.finish(token, { kind: 'cancelled' }); }
  evictCPU(): TerrainPayload | null {
    if (this.gpuState === 'uploading') throw new Error('Upload ainda depende do payload');
    const old = this.cpu; this.cpu = null; return old;
  }
  beginUpload(contextGeneration: number): UploadToken {
    integer(contextGeneration, 0, Number.MAX_SAFE_INTEGER, 'geração de contexto');
    if (!this.cpu || this.gpuState !== 'missing') throw new Error('Upload exige CPU pronta e GPU ausente');
    this.gpuState = 'uploading';
    return this.upload = Object.freeze({ key: this.key, epoch: ++this.epoch, contextGeneration });
  }
  submitted(token: UploadToken, handle: GPUHandle): boolean {
    if (token !== this.upload || this.gpuState !== 'uploading') return false;
    if (handle.key !== this.key || handle.contextGeneration !== token.contextGeneration
      || !Number.isSafeInteger(handle.bytesEstimate) || handle.bytesEstimate < 0) throw new Error('Handle incompatível');
    this.gpu = Object.freeze({ ...handle }); this.gpuState = 'submitted'; return true;
  }
  drawable(token: UploadToken): boolean {
    if (token !== this.upload || this.gpuState !== 'submitted') return false;
    this.gpuState = 'ready'; return true;
  }
  /** Também invalida upload em trânsito. O proprietário deve descartar o handle devolvido. */
  evictGPU(): GPUHandle | null {
    const old = this.gpu; this.gpu = null; this.upload = null; this.gpuState = 'missing'; return old;
  }
}
