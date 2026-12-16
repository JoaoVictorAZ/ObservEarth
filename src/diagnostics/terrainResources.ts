import * as THREE from 'three';
import { terrainMetrics } from './terrainMetrics.ts';

/** Estimativa de atributos/índices; não representa VRAM do driver ou framebuffer. */
export function geometryBytes(root: THREE.Object3D) {
  const cpuBuffers = new Set<ArrayBufferLike>();
  const gpuAttributes = new Set<THREE.BufferAttribute | THREE.InterleavedBuffer>();
  const nativeBuffers = new Map<WebGLBuffer,number>();
  let vertices = 0, geometries = 0;
  const seen = new Set<THREE.BufferGeometry>();
  root.traverse(object => {
    const geometry = (object as THREE.Mesh).geometry;
    if (!geometry || seen.has(geometry)) return;
    seen.add(geometry); geometries++;
    vertices += geometry.getAttribute('position')?.count ?? 0;
    for (const attribute of [...Object.values(geometry.attributes), geometry.index].filter(a => a !== null)) {
      if(attribute instanceof THREE.GLBufferAttribute){nativeBuffers.set(attribute.buffer,Math.max(nativeBuffers.get(attribute.buffer)??0,attribute.count*attribute.itemSize*attribute.elementSize));continue;}
      const data = attribute instanceof THREE.InterleavedBufferAttribute ? attribute.data : attribute;
      gpuAttributes.add(data); cpuBuffers.add(data.array.buffer);
    }
  });
  return { cpuGeometryBytes: [...cpuBuffers].reduce((n, b) => n + b.byteLength, 0),
    gpuGeometryBytesEstimate: [...gpuAttributes].reduce((n, a) => n + a.array.byteLength, 0)+[...nativeBuffers.values()].reduce((a,b)=>a+b,0), vertices, geometries };
}

const watched = new WeakSet<THREE.BufferAttribute | THREE.InterleavedBuffer>();
export function observeUploads(root: THREE.Object3D) {
  if (!terrainMetrics.enabled) return;
  root.traverse(object => {
    const geo = (object as THREE.Mesh).geometry;
    if (!geo) return;
    for (const attribute of [...Object.values(geo.attributes), geo.index].filter(a => a !== null)) {
      if(attribute instanceof THREE.GLBufferAttribute)continue;
      const data = attribute instanceof THREE.InterleavedBufferAttribute ? attribute.data : attribute;
      if (watched.has(data)) continue;
      watched.add(data);
      const prior = data.onUploadCallback;
      data.onUpload(() => { prior.call(data); terrainMetrics.count('attributeUploads'); terrainMetrics.count('attributeUploadBytes', data.array.byteLength); });
    }
  });
}
