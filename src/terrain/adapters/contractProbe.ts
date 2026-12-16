import Globe from 'globe.gl';
import { borrowPausedGlobe } from './globeBridge.ts';
import { TerrariumSource } from '../sources/terrarium.ts';
import { SyntheticSource } from '../sources/synthetic.ts';

const button = document.querySelector<HTMLButtonElement>('#run')!;
const output = document.querySelector<HTMLElement>('#result')!;
const frames = async (count: number) => { for (let i = 0; i < count; i++) await new Promise<void>(r => requestAnimationFrame(() => r())); };
button.onclick = async () => {
  button.disabled = true; output.textContent = 'Verificando…';
  const result: Record<string, unknown> = { startedAt: new Date().toISOString(), userAgent: navigator.userAgent };
  let globe: any;
  try {
    globe = new Globe(document.querySelector('#globe'), { animateIn: false, waitForGlobeReady: false });
    globe.width(320).height(240).showAtmosphere(false).enablePointerInteraction(false);
    await frames(3);
    const bridge = borrowPausedGlobe(globe), renderer = bridge.renderer;
    const originalRender = renderer.render; let calls = 0;
    renderer.render = function(scene, camera) { calls++; return originalRender.call(this, scene, camera); };
    try {
      await frames(4);
      const callsWhilePaused = calls;
      for (let i = 0; i < 3; i++) bridge.renderFrame();
      const manualCalls = calls - callsWhilePaused;
      const drawCalls = renderer.info.render.calls;
      const sameHandles = bridge.scene === globe.scene() && bridge.camera === globe.camera() && renderer === globe.renderer();
      bridge.release(true); await frames(3); globe.pauseAnimation();
      const resumed = calls > callsWhilePaused + manualCalls;
      result.globe = { sameHandles, callsWhilePaused, manualCalls, drawCalls, resumed,
        passed: sameHandles && callsWhilePaused === 0 && manualCalls === 3 && drawCalls > 0 && resumed,
        scope: 'Superfície emprestada; não comprova migração dos tweens, picking, composer ou múltiplas vistas.' };
    } finally { renderer.render = originalRender; globe.pauseAnimation(); }
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 30000);
    try {
      const source = new TerrariumSource(); const tile = await source.read({ z: 0, x: 0, y: 0 }, controller.signal);
      result.terrarium = tile.kind === 'data' ? { kind: tile.kind, width: tile.payload.width, height: tile.payload.height,
        bytes: tile.payload.bytes, minHeight: tile.payload.minHeight, maxHeight: tile.payload.maxHeight, validSamples: tile.payload.valid.reduce((a, b) => a + b, 0) } : tile;
      const synthetic = await new SyntheticSource().read({ z: 20, x: 500000, y: 500000 }, controller.signal);
      result.synthetic = synthetic.kind === 'data' ? { kind: synthetic.kind, bytes: synthetic.payload.bytes } : synthetic;
    } finally { clearTimeout(timeout); }
  } catch (error) { result.error = error instanceof Error ? error.message : String(error); }
  finally { globe?.pauseAnimation(); output.textContent = JSON.stringify(result, null, 2); }
};
