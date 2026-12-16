import * as THREE from 'three';
import { montarGrade, type Caixa, type Qualidade, type RelevoPronto, type TileDEM } from '../../bloco/relevoCalculo.ts';
import { malhaDoTerreno, saiaDoBloco, aguaDoBloco, type MalhaBruta, type Saia, type Agua } from '../../bloco/geometria.ts';
import { TerrariumSource } from '../sources/terrarium.ts';
import { decodePng, type EncodedTile } from '../sources/browserIO.ts';
import type { TileCoord, TileResult } from '../core/contracts.ts';
import { buildTileMesh, type TileMeshInput } from './tileMesh.ts';
import { SyntheticSource, type SyntheticOptions } from '../sources/synthetic.ts';
import { derivadas, sombrear, type EntradaDeDerivadas, type Derivadas, type GradienteGuardado, type OpcoesDeDerivadas } from '../analysis/derivadas.ts';

export interface MeshInput { relevo: RelevoPronto; seaThreshold: number }
export interface SphereData { center: [number, number, number]; radius: number }
export interface PreparedMesh { terrain: MalhaBruta; normals: Float32Array; terrainSphere: SphereData;
  walls: Saia; wallsSphere: SphereData; water: Agua | null; waterSphere: SphereData | null;
  /** só no caminho por tiles: a cortina de LOD da borda (E5.1) */
  skirt?: { profundidadeM: number; vertices: number; triangulos: number };
  /** só no caminho por tiles: a parede externa do recorte (E5.5) */
  wall?: { vertices: number; triangulos: number };
  /** só no caminho por tiles: altitude mínima e máxima do tile, em metros */
  alturas?: { minimoM: number; maximoM: number } }
export interface TaskInputs {
  decode: { coord: TileCoord; encoded: EncodedTile };
  grid: { caixa: Caixa; qualidade: Qualidade; tiles: TileDEM[]; planned: number; requested: number };
  mesh: MeshInput;
  tileMesh: TileMeshInput;
  synthetic: { coord:TileCoord; options:SyntheticOptions };
  /**
   * Declividade, orientação e sombreamento. (E7.1)
   *
   * Entra no MESMO escalonador do terreno, e não num caminho paralelo: é o que
   * faz a análise disputar orçamento, cota por vista e cancelamento pelas
   * mesmas regras. Um segundo mecanismo de fila teria os próprios limites e a
   * pergunta "por que travou?" passaria a ter duas respostas.
   */
  derivadas: EntradaDeDerivadas;
  /**
   * Só a luz, sobre um gradiente já pronto. (E7.3)
   *
   * Leve -- uma passada de trigonometria por célula --, e mesmo assim no
   * worker: são 65.536 células por tile, e arrastar o azimute pede isso a
   * cada tile visível. Na linha principal viraria engasgo durante o arrasto.
   */
  sombreamento: { gradiente: GradienteGuardado; opcoes: OpcoesDeDerivadas };
}
export interface TaskOutputs { decode: TileResult; grid: RelevoPronto; mesh: PreparedMesh; tileMesh:PreparedMesh; synthetic:TileResult; derivadas:Derivadas; sombreamento:Float32Array }
export type TaskKind = keyof TaskInputs;
export interface Timed<T> { value: T; timings: Record<string, number> }
export function transferBuffers(value: unknown): ArrayBuffer[] {
  const found = new Set<ArrayBuffer>();
  const visit = (v: unknown) => {
    if (ArrayBuffer.isView(v)) { if (v.buffer instanceof ArrayBuffer) found.add(v.buffer); }
    else if (v && typeof v === 'object') for (const child of Object.values(v)) visit(child);
  };
  visit(value); return [...found];
}
function geometryData(mesh: { posicao: Float32Array; indice?: Uint32Array }, normals = false) {
  const geometry = new THREE.BufferGeometry(); geometry.setAttribute('position', new THREE.BufferAttribute(mesh.posicao, 3));
  if (mesh.indice) geometry.setIndex(new THREE.BufferAttribute(mesh.indice, 1));
  if (normals) geometry.computeVertexNormals();
  geometry.computeBoundingSphere();
  const sphere = geometry.boundingSphere!;
  return { sphere: { center: sphere.center.toArray() as [number, number, number], radius: sphere.radius },
    normals: normals ? geometry.getAttribute('normal').array as Float32Array : null };
}
/** Só chamado em worker no caminho novo. Exportado para testes científicos sem GPU. */
export async function runTask<K extends TaskKind>(kind: K, input: TaskInputs[K]): Promise<Timed<TaskOutputs[K]>> {
  const timings: Record<string, number> = {}, start = performance.now(); let value: unknown;
  if (kind === 'decode') {
    const data = input as TaskInputs['decode'];
    const source = new TerrariumSource({ version: 'unversioned-contract-v1-legacy-alpha', io: {
      acquire: async () => data.encoded,
      decode: async (bytes, signal, size) => {
        const pixels = await decodePng(bytes, signal, size);
        // Adaptador preserva a regra do bloco legado: somente alfa zero significa ausência.
        for (let i = 3; i < pixels.rgba.length; i += 4) if (pixels.rgba[i] > 0) pixels.rgba[i] = 255;
        return pixels;
      },
    } });
    value = await source.read(data.coord, new AbortController().signal);
  } else if (kind === 'grid') {
    const data = input as TaskInputs['grid'];
    value = montarGrade(data.caixa, data.qualidade, data.tiles, data.planned, data.requested, {
      start: () => performance.now(), end: (name, time) => { if (time !== null) timings[name] = performance.now() - time; },
    });
  } else if(kind==='tileMesh') {
    value=buildTileMesh(input as TileMeshInput);
  } else if(kind==='derivadas') {
    value=derivadas(input as EntradaDeDerivadas);
  } else if(kind==='sombreamento') {
    const data=input as TaskInputs['sombreamento'];value=sombrear(data.gradiente,data.opcoes);
  } else if(kind==='synthetic') {
    const data=input as TaskInputs['synthetic'];value=await new SyntheticSource(data.options).read(data.coord,new AbortController().signal);
  } else {
    const { relevo: r, seaThreshold } = input as MeshInput;
    const t = performance.now();
    // SEM EXAGERO (E5.2): a malha e' construida em y = altitude/1000 e o
    // exagero vira uniform no vertice. Assim o controle deixa de disparar
    // pipeline, e o mesmo mesh em cache serve a qualquer exagero.
    const terrain = malhaDoTerreno(r.campo, r.caixa, r.minimo ?? 0);
    timings.terrainMeshMs = performance.now() - t;
    const n = performance.now(), geo = geometryData(terrain, true);
    timings.terrainNormalsAndBoundsMs = performance.now() - n;
    const walls = saiaDoBloco(terrain, r.campo.nx, r.campo.ny, r.minimo ?? 0, r.maximo ?? 0);
    const water = (r.minimo ?? 0) < 0 ? aguaDoBloco(terrain, r.campo.nx, r.campo.ny, seaThreshold, r.campo.valido) : null;
    value = { terrain, normals: geo.normals!, terrainSphere: geo.sphere, walls, wallsSphere: geometryData(walls).sphere,
      water, waterSphere: water?.posicao.length ? geometryData(water).sphere : null } satisfies PreparedMesh;
  }
  timings[`${kind}WorkerMs`] = performance.now() - start;
  return { value: value as TaskOutputs[K], timings };
}
