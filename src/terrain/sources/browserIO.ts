export interface EncodedTile { readonly status: number; readonly bytes: Uint8Array }
export interface Pixels { readonly width: number; readonly height: number; readonly rgba: Uint8ClampedArray }
export interface TerrariumIO {
  acquire(url: string, signal: AbortSignal, maxBytes: number): Promise<EncodedTile>;
  decode(bytes: Uint8Array, signal: AbortSignal, expectedSize: number): Promise<Pixels>;
}
export class TileSizeError extends Error {}
/** Leitura incremental aplica teto também sem Content-Length; não há download ilimitado. */
export async function acquireTile(url: string, signal: AbortSignal, maxBytes: number): Promise<EncodedTile> {
  const response = await fetch(url, { signal });
  if (!response.ok) { await response.body?.cancel(); return { status: response.status, bytes: new Uint8Array() }; }
  const declared = Number(response.headers.get('content-length'));
  if (declared > maxBytes) { await response.body?.cancel(); throw new TileSizeError('Tile excede limite de transporte'); }
  if (!response.body) throw new Error('Resposta sem corpo');
  const reader = response.body.getReader(), chunks: Uint8Array[] = []; let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read(); if (done) break;
      size += value.byteLength;
      if (size > maxBytes) { await reader.cancel(); throw new TileSizeError('Tile excede limite de transporte'); }
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
  const bytes = new Uint8Array(size); let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
  return { status: response.status, bytes };
}
/** Valida IHDR antes de pedir ao navegador que aloque o bitmap. */
export function validatePngSize(bytes: Uint8Array, expectedSize: number): void {
  const signature = [137, 80, 78, 71, 13, 10, 26, 10];
  if (bytes.length < 33 || signature.some((b, i) => bytes[i] !== b)) throw new Error('PNG inválido');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.getUint32(8) !== 13 || view.getUint32(12) !== 0x49484452
    || view.getUint32(16) !== expectedSize || view.getUint32(20) !== expectedSize) throw new TileSizeError('Dimensões PNG inesperadas');
}
export async function decodePng(bytes: Uint8Array, signal: AbortSignal, expectedSize: number): Promise<Pixels> {
  validatePngSize(bytes, expectedSize); signal.throwIfAborted();
  if (typeof createImageBitmap !== 'function' || typeof OffscreenCanvas !== 'function') throw new Error('Decode de PNG indisponível neste ambiente');
  const bitmap = await createImageBitmap(new Blob([new Uint8Array(bytes)], { type: 'image/png' }), { colorSpaceConversion: 'none', premultiplyAlpha: 'none' });
  try {
    signal.throwIfAborted();
    const canvas = new OffscreenCanvas(expectedSize, expectedSize), context = canvas.getContext('2d', { willReadFrequently: true });
    if (!context) throw new Error('Contexto de decode indisponível');
    context.drawImage(bitmap, 0, 0);
    const rgba = context.getImageData(0, 0, expectedSize, expectedSize).data;
    return { width: expectedSize, height: expectedSize, rgba };
  } finally { bitmap.close(); }
}
export const browserTerrariumIO: TerrariumIO = { acquire: acquireTile, decode: decodePng };
