// Aquisição legada e seleção do pipeline. Cálculos puros em relevoCalculo.ts.
export * from "./relevoCalculo.ts";
import { urlDoTerreno } from "../terrain/core/urlTerreno.ts";
import { montarGrade, QUALIDADES, nivelDoBloco, type Caixa, type Qualidade, type RelevoPronto, type TileDecodificado } from "./relevoCalculo.ts";
import { tilesMercator, TILE_PX, type Tile } from "../tiles.ts";
import { terrainMetrics, TERRAIN_CONFIG, type LoadTrace } from "../diagnostics/terrainMetrics.ts";
// -----------------------------------------------------------------------------
// A PARTE QUE TOCA O NAVEGADOR
// -----------------------------------------------------------------------------

async function carregarTile(t: Tile, trace?: LoadTrace, signal?: AbortSignal): Promise<TileDecodificado | null> {
  const inicio = terrainMetrics.start();
  terrainMetrics.adjust('requestsActive', 1);
  terrainMetrics.count('tileRequests');
  const img = new Image();
  const cancel = () => { img.src = ''; };
  signal?.addEventListener('abort', cancel, { once: true });
  try {
  signal?.throwIfAborted();
  img.crossOrigin = "anonymous";
  img.src = urlDoTerreno(t.z, t.y, t.x);
  try {
    await img.decode();
  } catch {
    signal?.throwIfAborted();
    // 404 é cobertura ausente e acontece de verdade nos polos. Um tile a menos
    // vira buraco na malha, que é o comportamento certo.
    terrainMetrics.count('tileFailures');
    return null;
  }
  terrainMetrics.end('imageAcquireDecodeMs', inicio);
  if (inicio !== null) {
    const entries = performance.getEntriesByName(img.src) as PerformanceResourceTiming[];
    const entry = entries.filter(e => e.startTime >= inicio).at(-1);
    if (entry) {
      terrainMetrics.sample('resourceFetchMs', entry.duration);
      terrainMetrics.count('resourceTransferBytes', entry.transferSize);
      terrainMetrics.count('resourceEncodedBytes', entry.encodedBodySize);
      terrainMetrics.count('resourceTimingEntries');
      if (entry.transferSize === 0 && entry.encodedBodySize > 0) terrainMetrics.count('probableBrowserCacheHits');
    } else terrainMetrics.count('resourceTimingMissing');
  }
  const lerPixels = terrainMetrics.start();
  const cv = document.createElement("canvas");
  cv.width = img.naturalWidth || TILE_PX;
  cv.height = img.naturalHeight || TILE_PX;
  const ctx = cv.getContext("2d", { willReadFrequently: true });
  if (!ctx) return null;
  ctx.drawImage(img, 0, 0);
  const d = ctx.getImageData(0, 0, cv.width, cv.height);
  terrainMetrics.end('pixelReadbackMs', lerPixels);
  if (trace?.status === 'loading') {
    trace.decodedPixelsBytes += d.data.byteLength;
    terrainMetrics.adjust('decodedPixelsBytes', d.data.byteLength);
  }
  return { tile: t, dados: d.data, largura: cv.width };
  } finally {
    signal?.removeEventListener('abort', cancel);
    terrainMetrics.end('tileAcquireTotalMs', inicio);
    terrainMetrics.adjust('requestsActive', -1);
  }
}


/**
 * Monta a grade de altitude de uma região.
 *
 * `n` é o número de amostras no lado maior. 192 dá 36.864 vértices — uma malha
 * que a GPU desenha sem esforço e que já resolve um vale de 500 m num bloco de
 * 100 km.
 */
export async function montarRelevo(
  cx: Caixa, qualidade: Qualidade = "medio", signal: AbortSignal = new AbortController().signal,
): Promise<RelevoPronto> {
  if (TERRAIN_CONFIG.active === 'tiled') throw new Error('O caminho tiled usa a seleção por câmera; não monta uma grade integral.');
  if (!TERRAIN_CONFIG.available) {
    throw new Error(`Caminho de terreno '${TERRAIN_CONFIG.requested}' indisponível. Use terrainPath=legacy; o caminho tiled será entregue em M4.`);
  }
  const trace = terrainMetrics.beginLoad({ caixa: cx, qualidade });
  try {
    signal.throwIfAborted();
    const result = TERRAIN_CONFIG.active === 'worker'
      ? await (await import('../terrain/pipeline/service.ts')).terrainPipeline().relief(cx, qualidade, signal)
      : await montarRelevoAtual(cx, qualidade, trace, signal);
    if(signal.aborted){result.residency?.release();signal.throwIfAborted();}
    if (trace) {
      trace.targetQualityReached = !result.actualQuality || result.actualQuality === qualidade;
      trace.gridBytes = (ArrayBuffer.isView(result.campo.valores) ? result.campo.valores.byteLength : 0) + (result.campo.valido?.byteLength ?? 0);
      trace.coverage = result.tilesFalhos === 0 && !result.tetoDeTiles && result.campo.valido?.every(v => v === 1) ? 'complete' : 'partial';
      result.diagnosticoId = trace.id;
    }
    terrainMetrics.finishLoad(trace, result.tiles === 0 ? new Error('Nenhum tile de elevação respondeu; grade sem dados.') : undefined);
    return result;
  } catch (error) {
    terrainMetrics.finishLoad(trace, error);
    throw error;
  } finally {
    if (trace) terrainMetrics.adjust('decodedPixelsBytes', -trace.decodedPixelsBytes);
  }
}

async function montarRelevoAtual(cx: Caixa, qualidade: Qualidade, trace?: LoadTrace, signal?: AbortSignal): Promise<RelevoPronto> {
  const q = QUALIDADES[qualidade] ?? QUALIDADES.medio;
  const n = q.amostras;
  const larguraGraus = cx.lngLeste - cx.lngOeste;
  const z = nivelDoBloco(larguraGraus, n);

  const lista = tilesMercator(cx.lngOeste, cx.latSul, cx.lngLeste, cx.latNorte, z);
  // TETO DE REQUISIÇÕES, por nível de qualidade.
  //
  // O orçamento suporta mesmo o teto do modo detalhe: o limite do projeto para
  // a Mapzen é de 10.000 tiles por dia (¼ do limite gratuito) e o cache do
  // servidor é de 7 dias, porque relevo não muda. Noventa e seis tiles por
  // bloco dão mais de cem recortes distintos por dia, e recorte repetido não
  // custa nada.
  const usar = lista.slice(0, q.tiles);

  const carregados = await Promise.all(usar.map(t => carregarTile(t, trace, signal)));
  signal?.throwIfAborted();
  const tiles = carregados.filter((t): t is TileDecodificado => !!t);

  return montarGrade(cx, qualidade, tiles, lista.length, usar.length, terrainMetrics);
}
