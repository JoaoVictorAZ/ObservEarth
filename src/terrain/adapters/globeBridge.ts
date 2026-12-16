import type { Camera, Scene, WebGLRenderer } from 'three';

/** Subconjunto público de globe.gl; os tipos ambientes antigos do app não validam essa API. */
export interface GlobeSurface {
  pauseAnimation(): unknown;
  resumeAnimation(): unknown;
  scene(): Scene;
  camera(): Camera;
  renderer(): WebGLRenderer;
  controls(): { update(): unknown };
}
/** Experimento de E1, sem uso pelo aplicativo. O proprietário dos recursos continua sendo globe.gl. */
export function borrowPausedGlobe(globe: GlobeSurface) {
  const scene = globe.scene(), camera = globe.camera(), renderer = globe.renderer(), controls = globe.controls();
  globe.pauseAnimation(); let released = false;
  return {
    scene, camera, renderer, ownership: 'borrowed' as const,
    renderFrame() {
      if (released) throw new Error('Superfície devolvida ao proprietário');
      // Não substitui tweens, raycasting, composer e extraRenderers do loop original.
      controls.update(); renderer.render(scene, camera);
    },
    release(resumeAnimation: boolean) {
      if (released) return;
      released = true;
      if (resumeAnimation) globe.resumeAnimation();
    },
  };
}
