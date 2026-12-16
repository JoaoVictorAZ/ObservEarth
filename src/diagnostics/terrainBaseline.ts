import { BlocoCena } from '../bloco/cena.ts';
import { TiledScene } from '../terrain/adapters/tiledScene.ts';
import { montarRelevo, caixaEmVolta } from '../bloco/relevo.ts';
import { terrainMetrics, TERRAIN_CONFIG } from './terrainMetrics.ts';
import { downloadTerrainReport } from './terrainBrowser.ts';
import { TERRAIN_PROTOCOL, TERRAIN_SCENARIOS } from './terrainScenarios.ts';
declare const __TERRAIN_BUILD_ID__: string;

const element = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const status = element('status'), summary = element('summary');
const select = element<HTMLSelectElement>('scenario');
const start = element<HTMLButtonElement>('start'), stop = element<HTMLButtonElement>('stop');
const exportButton = element<HTMLButtonElement>('export');
for (const scenario of TERRAIN_SCENARIOS) {
  const option = document.createElement('option'); option.value = scenario.id; option.textContent = scenario.label;
  select.append(option);
}
let results: unknown[] = [];
let report: Record<string, unknown> = {};
let stopping = false;
let scene: BlocoCena | TiledScene | null = null;
/**
 * Para onde vai o relatório. A E0 é a fotografia histórica do caminho antigo e
 * não se sobrescreve; as medições da E8.2 -- os DOIS caminhos, na mesma sessão
 * -- vão para a pasta da própria etapa (`?evidencia=etapa8`).
 */
const DESTINO = new URLSearchParams(location.search).get('evidencia') === 'etapa8' ? 'etapa8' : 'etapa0';
stop.onclick = () => { stopping = true; stop.disabled = true; status.textContent = 'Encerrando após a passagem atual…'; };
exportButton.onclick = () => downloadTerrainReport(report);

function waitFrames(scene: { percorrerDiagnostico(s: number): void }, seconds: number, onProgress: (elapsed: number) => void) {
  return new Promise<void>(resolve => {
    const begin = performance.now();
    const tick = (now: number) => {
      const elapsed = (now - begin) / 1000;
      scene.percorrerDiagnostico(elapsed * 60 / seconds);
      onProgress(Math.min(seconds, elapsed));
      if (elapsed >= seconds) resolve(); else requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
}

start.onclick = async () => {
  if (!TERRAIN_CONFIG.enabled) { status.textContent = 'Acrescente ?terrainDiagnostics=1 à URL para medir.'; return; }
  if (!TERRAIN_CONFIG.available) { status.textContent = 'Caminho indisponível. Volte a terrainPath=legacy.'; return; }
  const repetitions = Math.max(1, Math.min(3, Number(element<HTMLInputElement>('repetitions').value) || 3));
  const seconds = Number(element<HTMLSelectElement>('duration').value);
  const cases = TERRAIN_SCENARIOS.filter(c => select.value === 'all' || c.id === select.value);
  results = []; stopping = false; start.disabled = true; stop.disabled = false; exportButton.disabled = true;
  select.disabled = true;
  report = { schemaVersion: 1, destino: DESTINO, startedAt: new Date().toISOString(), protocol: TERRAIN_PROTOCOL,
    run: { repetitions, seconds, baselineEligible: seconds === 60 && repetitions === 3,
      selected: cases.map(c => c.id), requestedPath: TERRAIN_CONFIG.requested, activePath: TERRAIN_CONFIG.active },
    environment: { userAgent: navigator.userAgent, hardwareConcurrency: navigator.hardwareConcurrency,
      devicePixelRatio: devicePixelRatio, visibilityAtStart: document.visibilityState, buildId: __TERRAIN_BUILD_ID__,
      loadedAssets: performance.getEntriesByType('resource').map(e => e.name).filter(name => name.includes('/assets/')) }, results };
  try {
    const build = await fetch('/__terrain-baseline/build').then(r => r.ok ? r.json() : null).catch(() => null);
    report.build = build;
    if (!build || build.id !== __TERRAIN_BUILD_ID__) {
      status.textContent = 'Medição não iniciada: recarregue a página e reinicie o laboratório para usar o mesmo build.';
      return;
    }
    const health = await fetch('/__terrain-baseline/health').then(r => r.json()).catch(() => ({ ok: false, error: 'Laboratório local indisponível. Reinicie npm run terrain:baseline.' }));
    if (!health.ok) { status.textContent = `Medição não iniciada: ${health.error}`; report.preflightError = health; return; }
    for (const scenario of cases) {
      for (let repetition = 1; repetition <= repetitions; repetition++) {
        if (stopping) break;
        scene?.dispose(); scene = null;
        terrainMetrics.reset();
        performance.clearResourceTimings();
        const startedAt = new Date().toISOString();
        status.textContent = `${scenario.label} · ${repetition}/${repetitions} · carregando`;
        try { legado: {
          if (TERRAIN_CONFIG.active === 'tiled') {
            // O CAMINHO POR TILES NO MESMO PROTOCOLO. (E8.2)
            //
            // Mesmos cenários, mesmo exagero declarado, mesma janela, mesma câmera
            // de 42° e o mesmo roteiro de 60 s. Duas diferenças, declaradas no
            // resultado: a medição começa na PRIMEIRA COBERTURA COMPLETA, e não
            // com o recorte inteiro carregado -- o streaming continua durante a
            // passagem, que é o comportamento que se quer medir; e a resolução
            // desenhada é a que o LOD escolhe, não a grade fixa "médio".
            const cx = caixaEmVolta(scenario.lat, scenario.lng, scenario.ladoKm);
            const t = new TiledScene(element('viewport'), { extent: { west: cx.lngOeste, east: cx.lngLeste,
              south: cx.latSul, north: cx.latNorte }, exaggeration: TERRAIN_PROTOCOL.exaggeration });
            scene = t;
            const limite = performance.now() + 120000;
            while (t.snapshot().firstCoverageMs == null && performance.now() < limite) await new Promise(r => setTimeout(r, 100));
            const cobertura = t.snapshot();
            if (cobertura.firstCoverageMs == null) throw new Error('Sem cobertura completa em 120 s; passagem sem terreno não aprova comparação.');
            t.prepararDiagnostico();
            const initialView = t.diagnostico();
            let shown = -1;
            await waitFrames(t, seconds, elapsed => {
              if (Math.floor(elapsed) === shown) return;
              shown = Math.floor(elapsed);
              status.textContent = `${scenario.label} · ${repetition}/${repetitions} · ${shown}/${seconds} s`;
            });
            await new Promise<void>(resolve => setTimeout(resolve, 0));
            const measurements = terrainMetrics.snapshot();
            const fim = t.snapshot();
            results.push({ scenario, repetition, startedAt, status: 'measured', path: 'tiled',
              cacheCondition: repetition === 1 ? 'first-observed-uncontrolled' : 'revisit',
              validVisibility: document.visibilityState === 'visible' && !(measurements.counters.visibilityChanges > 0),
              relief: { firstDrawMs: cobertura.firstDrawMs, firstCoverageMs: cobertura.firstCoverageMs,
                levelAtCoverage: cobertura.procedencia.nivel, levelAtEnd: fim.procedencia.nivel,
                tilesDrawnAtEnd: fim.manager.draw, trianglesAtEnd: fim.triangles, levelSwitches: fim.trocasDeNivel },
              tiled: { manager: { ...fim.manager, selection: undefined }, pipeline: fim.pipeline, gpu: fim.gpu, cpu: fim.cpu,
                selectionMs: fim.selectionMs, frameCpuMs: fim.frameCpuMs },
              initialView, finalView: t.diagnostico(), measurements });
            // Sai do bloco, e não do laço: o relatório é gravado logo abaixo do
            // try, e um continue aqui pularia a gravação.
            break legado;
          }
          scene = new BlocoCena(element('viewport'));
          const relief = await montarRelevo(caixaEmVolta(scenario.lat, scenario.lng, scenario.ladoKm), 'medio');
          if (!relief.tiles) throw new Error('Nenhum tile respondeu; passagem sem terreno não aprova baseline.');
          scene.definirRelevo(relief);
          relief.residency?.release(); // A cena retém sua própria referência.
          scene.definirExagero(TERRAIN_PROTOCOL.exaggeration);
          await scene.aguardarPronto();
          scene.prepararDiagnostico();
          const initialView = scene.diagnostico();
          let displayedSecond = -1;
          await waitFrames(scene, seconds, elapsed => {
            if (Math.floor(elapsed) === displayedSecond) return;
            displayedSecond = Math.floor(elapsed);
            status.textContent = `${scenario.label} · ${repetition}/${repetitions} · ${displayedSecond}/${seconds} s`;
          });
          // Permite que observadores assíncronos entreguem as últimas tarefas antes do snapshot.
          await new Promise<void>(resolve => setTimeout(resolve, 0));
          const measurements = terrainMetrics.snapshot();
          results.push({ scenario, repetition, startedAt, status: 'measured',
            cacheCondition: repetition === 1 ? 'first-observed-uncontrolled' : 'revisit',
            validVisibility: document.visibilityState === 'visible' && !(measurements.counters.visibilityChanges > 0),
            relief: { tiles: relief.tiles, failedTiles: relief.tilesFalhos, tileCap: relief.tetoDeTiles, level: relief.nivel,
              nx: relief.campo.nx, ny: relief.campo.ny, min: relief.minimo, max: relief.maximo, spikesRemoved: relief.picosRemovidos },
            initialView, finalView: scene.diagnostico(), measurements });
        } } catch (error) {
          results.push({ scenario, repetition, startedAt, status: 'failed', error: error instanceof Error ? error.message : String(error), measurements: terrainMetrics.snapshot() });
          stopping = true;
        } finally { scene?.dispose(); scene = null; }
        report.finishedAt = new Date().toISOString();
        summary.textContent = JSON.stringify(results.map(value => {
          const r = value as { scenario: { id: string }; repetition: number; status: string; error?: string; measurements: ReturnType<typeof terrainMetrics.snapshot> };
          return { scenario: r.scenario.id, repetition: r.repetition, status: r.status, error: r.error,
            frameMs: r.measurements.metrics.frameIntervalMs, renderSubmitMs: r.measurements.metrics.renderSubmitMs,
            load: r.measurements.loads, requests: r.measurements.counters.tileRequests };
        }), null, 2);
        // Somente o servidor local do laboratório oferece gravação; aplicação normal não recebe nada.
        const saved = await fetch('/__terrain-baseline/report', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(report) })
          .then(r => r.ok ? r.json() : null).catch(() => null);
        if (saved) report.savedAs = saved.file;
      }
      if (stopping) break;
    }
    status.textContent = `${stopping ? 'Interrompido' : 'Concluído'} · ${results.length} passagem(ns). ${report.savedAs ? `Relatório: ${report.savedAs}` : 'Use Exportar relatório JSON.'}`;
  } finally { start.disabled = false; stop.disabled = true; exportButton.disabled = false; select.disabled = false; }
};
