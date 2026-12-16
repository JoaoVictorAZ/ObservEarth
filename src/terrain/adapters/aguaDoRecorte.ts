// src/terrain/adapters/aguaDoRecorte.ts
// -----------------------------------------------------------------------------
// A ÁGUA DO RECORTE COMO CORPO, E NÃO COMO FOLHA. (E5.5, revisto em 26/09/2026)
// -----------------------------------------------------------------------------
// Até aqui a água era só a lâmina no zero. Num recorte de fundo oceânico isso
// é fisicamente certo e visualmente errado: em Revillagigedo, com o assoalho a
// −3.800 m e exagero 7, a lâmina fica ~27 km acima do relevo, sem nada que a
// ligue a ele. Na captura ela era um "plano cinza flutuante" sobre metade do
// recorte -- ninguém lê aquilo como mar.
//
// Um diagrama de bloco resolve com o que o geólogo desenha à mão: a água tem
// FACES LATERAIS. Onde a borda do recorte é mar, uma parede azul translúcida
// sobe do fundo até o zero, e uma linha d'água marca o nível. Aí a lâmina
// deixa de flutuar: ela é a tampa de um volume.
//
// A PAREDE DA ÁGUA DESCE ATÉ O PISO, E NÃO ATÉ O FUNDO DO MAR. O fundo do mar
// na borda é detalhe de tile (só a GPU tem), e a máscara é grosseira demais
// para ele. Em vez de aproximar, a parede fica um fio PARA DENTRO da parede
// de rocha: onde há rocha, a rocha opaca está na frente e o teste de
// profundidade esconde a água; acima da rocha, só a água aparece. A linha
// entre as duas é a do terreno de verdade, na resolução do tile.
//
// Geometria em unidades de coluna: a parede vai de z = −1 a 0. O chamador
// escala o grupo em z pela coluna (metros × exagero), e trocar de exagero ou
// de piso não reconstrói nada -- o mesmo princípio da régua.
// -----------------------------------------------------------------------------

import * as THREE from 'three';
import type { MascaraDoMar } from '../core/mar.ts';

/** Um trecho molhado: linha j, colunas de i0 a i1 (exclusivo). */
export interface Corrida { j: number; i0: number; i1: number }

/**
 * As células de mar agrupadas em corridas por linha. Cada corrida vira UM
 * quadrilátero: um oceano aberto de 128 × 128 células sai com 128 quadriláteros
 * em vez de 16.384.
 *
 * A célula inteira, e não o quadrado entre centros: a máscara amostra o CENTRO
 * de cada célula (ver core/mar.ts), e a versão anterior tratava o índice como
 * canto. A lâmina parava uma célula antes da borda leste e da sul -- uma fresta
 * de 1/128 do recorte, visível como degrau na borda.
 */
export function corridasDoMar(m: MascaraDoMar): Corrida[] {
  const out: Corrida[] = [];
  for (let j = 0; j < m.ny; j++) {
    let i = 0;
    while (i < m.nx) {
      if (!m.mar[j * m.nx + i]) { i++; continue; }
      const i0 = i;
      while (i < m.nx && m.mar[j * m.nx + i]) i++;
      out.push({ j, i0, i1: i });
    }
  }
  return out;
}

export type Lado = 'norte' | 'sul' | 'oeste' | 'leste';
/** Trecho da borda que é mar, em fração do lado: 0 = oeste/norte, 1 = leste/sul. */
export interface TrechoMolhado { lado: Lado; de: number; ate: number }

/** Os trechos da BORDA do recorte que são mar -- onde a água tem face lateral. */
export function bordasMolhadas(m: MascaraDoMar): TrechoMolhado[] {
  const out: TrechoMolhado[] = [];
  const varrer = (lado: Lado, n: number, celula: (k: number) => number) => {
    let k = 0;
    while (k < n) {
      if (!m.mar[celula(k)]) { k++; continue; }
      const k0 = k;
      while (k < n && m.mar[celula(k)]) k++;
      out.push({ lado, de: k0 / n, ate: k / n });
    }
  };
  varrer('norte', m.nx, (i) => i);
  varrer('sul', m.nx, (i) => (m.ny - 1) * m.nx + i);
  varrer('oeste', m.ny, (j) => j * m.nx);
  varrer('leste', m.ny, (j) => j * m.nx + m.nx - 1);
  return out;
}

// Paleta: a mesma da coluna d'água do tile (raso claro, fundo azul-escuro),
// para a face lateral e o fundo visto de cima serem a mesma água.
const VERT = /* glsl */ `
  varying float vFrac;
  void main(){
    // 0 na superficie, 1 no piso: a posicao ja vem em unidades de coluna.
    vFrac = clamp(-position.z, 0.0, 1.0);
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;
const FRAG = /* glsl */ `
  varying float vFrac;
  uniform float uColunaM; uniform float uLateral; uniform float uTopoM;
  void main(){
    // Profundidade em metros, e a mesma lei de Beer-Lambert do fundo do tile,
    // com escala maior: a face lateral e vista de lado, atravessando mais agua.
    // uTopoM e a altitude do topo DESENHADO (0 ou abaixo, se interrompida).
    float prof = -uTopoM + vFrac * uColunaM;
    float t = 1.0 - exp(-prof / 900.0);
    vec3 raso = vec3(0.38, 0.76, 0.86), fundo = vec3(0.03, 0.13, 0.30);
    vec3 c = mix(raso, fundo, uLateral > 0.5 ? t : 0.15);
    float a = uLateral > 0.5 ? mix(0.10, 0.50, t) : 0.16;
    // Coluna interrompida: a face some para cima, como o corte de um perfil.
    if (uTopoM < -0.5) a *= smoothstep(0.0, 0.45, vFrac);
    gl_FragColor = vec4(sRGBTransferEOTF(vec4(c, 1.0)).rgb, a);
    #include <colorspace_fragment>
  }
`;

function materialDaAgua(lateral: boolean) {
  return new THREE.ShaderMaterial({
    vertexShader: VERT, fragmentShader: FRAG,
    uniforms: { uColunaM: { value: 1 }, uLateral: { value: lateral ? 1 : 0 }, uTopoM: { value: 0 } },
    // Vidro: sem escrita de profundidade, o fundo do mar continua visível.
    transparent: true, depthWrite: false, side: THREE.DoubleSide,
    // A SUPERFÍCIE GANHA O EMPATE COM O TERRENO NO ZERO. Onde o terreno está
    // no 0 m -- mar costeiro sem batimetria na fonte, que é a HIPÓTESE para o
    // mar escuro e listrado ao lado do mar azul na captura de Cabo Frio
    // (26/09), ainda não conferida com o dado real --, a lâmina no zero é
    // COPLANAR a ele, e quem ganha cada pixel muda com a câmera, em faixas. O
    // deslocamento é de alguns degraus do buffer, invisível onde não há empate.
    polygonOffset: !lateral, polygonOffsetFactor: -1, polygonOffsetUnits: -4,
  });
}

export interface AguaDoRecorte {
  grupo: THREE.Group;
  paredes: THREE.Mesh | null;
  superficie: THREE.Mesh;
  linha: THREE.LineSegments | null;
  /**
   * Piso, topo do relevo e exagero, em metros: só escala, posição e uniform.
   * Devolve a altitude do topo desenhado (0, ou abaixo se interrompida).
   */
  ajustar(pisoM: number, altoM: number, exagero: number): number;
  descartar(): void;
}

/**
 * A COLUNA D'ÁGUA INTERROMPIDA. (26/09/2026)
 *
 * Num recorte todo submerso, a água acima do relevo pode ser muitas vezes a
 * altura do próprio relevo: Revillagigedo com 30 km de lado e exagero 14 tem
 * 3,5 km de água sobre 0,3 km de relevo -- a face lateral subia 50 km e o
 * bloco virava uma parede azul. O perfil geológico resolve interrompendo a
 * coluna: ela sobe até meia altura do bloco acima do topo do relevo e some em
 * degradê, sem tampa. A superfície NÃO é desenhada nesse caso, porque um
 * plano numa altura que não é o zero seria uma afirmação falsa; o nível do mar
 * continua declarado na régua.
 *
 * Interrompe quando a água acima do topo passa de 1,5 vez a altura do bloco.
 */
export function topoDaAgua(pisoM: number, altoM: number): number {
  const bloco = Math.max(1, altoM - pisoM);
  const acima = -altoM;
  if (acima <= 1.5 * bloco) return 0;
  return Math.min(0, altoM + 0.5 * bloco);
}

/**
 * Monta superfície, faces laterais e linha d'água. `regiao` e `origem` em
 * metros de Mercator, como o terreno.
 */
export function montarAgua(m: MascaraDoMar, regiao: { min: readonly number[]; max: readonly number[] },
  origem: readonly number[]): AguaDoRecorte | null {
  const corridas = corridasDoMar(m);
  if (!corridas.length) return null;
  const w = regiao.max[0] - regiao.min[0], h = regiao.max[1] - regiao.min[1];
  const X = (u: number) => regiao.min[0] + w * u - origem[0];
  const Y = (v: number) => regiao.max[1] - h * v - origem[1];
  const grupo = new THREE.Group();
  const materiais: THREE.Material[] = [];

  // SUPERFÍCIE
  const sp: number[] = [], si: number[] = [];
  for (const c of corridas) {
    const b = sp.length / 3, u0 = c.i0 / m.nx, u1 = c.i1 / m.nx, v0 = c.j / m.ny, v1 = (c.j + 1) / m.ny;
    sp.push(X(u0), Y(v0), 0, X(u1), Y(v0), 0, X(u0), Y(v1), 0, X(u1), Y(v1), 0);
    si.push(b, b + 2, b + 1, b + 1, b + 2, b + 3);
  }
  const matSup = materialDaAgua(false); materiais.push(matSup);
  const superficie = new THREE.Mesh(geometria(sp, si), matSup);
  const sup = superficie;
  sup.renderOrder = 2; sup.frustumCulled = false;
  grupo.add(sup);

  // FACES LATERAIS e LINHA D'ÁGUA
  const trechos = bordasMolhadas(m);
  // Um fio para dentro: a rocha opaca fica na frente onde existe.
  const eps = Math.max(w, h) * 0.0015;
  const pp: number[] = [], pi: number[] = [], lp: number[] = [];
  for (const t of trechos) {
    let a: [number, number], b: [number, number];
    if (t.lado === 'norte') { a = [X(t.de), Y(0) - eps]; b = [X(t.ate), Y(0) - eps]; }
    else if (t.lado === 'sul') { a = [X(t.de), Y(1) + eps]; b = [X(t.ate), Y(1) + eps]; }
    else if (t.lado === 'oeste') { a = [X(0) + eps, Y(t.de)]; b = [X(0) + eps, Y(t.ate)]; }
    else { a = [X(1) - eps, Y(t.de)]; b = [X(1) - eps, Y(t.ate)]; }
    const k = pp.length / 3;
    pp.push(a[0], a[1], 0, b[0], b[1], 0, a[0], a[1], -1, b[0], b[1], -1);
    pi.push(k, k + 2, k + 1, k + 1, k + 2, k + 3);
    lp.push(a[0], a[1], 0, b[0], b[1], 0);
  }
  let paredes: THREE.Mesh | null = null, linha: THREE.LineSegments | null = null;
  const matPar = materialDaAgua(true); materiais.push(matPar);
  if (pp.length) {
    paredes = new THREE.Mesh(geometria(pp, pi), matPar);
    paredes.renderOrder = 1; paredes.frustumCulled = false;
    grupo.add(paredes);
    const lg = new THREE.BufferGeometry();
    lg.setAttribute('position', new THREE.BufferAttribute(Float32Array.from(lp), 3));
    const lm = new THREE.LineBasicMaterial({ color: 0x8fd3f0, transparent: true, opacity: 0.75, depthWrite: false });
    materiais.push(lm);
    linha = new THREE.LineSegments(lg, lm);
    linha.renderOrder = 3; linha.frustumCulled = false;
    grupo.add(linha);
  }

  return {
    grupo, paredes, superficie, linha,
    ajustar(pisoM: number, altoM: number, exagero: number) {
      const topo = topoDaAgua(pisoM, altoM);
      const col = Math.max(1, topo - pisoM);
      grupo.position.z = topo * exagero;
      grupo.scale.z = col * exagero;
      for (const m of [matSup, matPar]) { m.uniforms.uColunaM.value = col; m.uniforms.uTopoM.value = topo; }
      const inteira = topo === 0;
      superficie.userData.inteira = inteira;
      if (linha) linha.visible = inteira;
      return topo;
    },
    descartar() {
      grupo.parent?.remove(grupo);
      grupo.traverse((o) => { const g = (o as THREE.Mesh).geometry; g?.dispose(); });
      for (const mat of materiais) mat.dispose();
    },
  };
}

function geometria(pos: number[], idx: number[]) {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(Float32Array.from(pos), 3));
  g.setIndex(new THREE.BufferAttribute(Uint32Array.from(idx), 1));
  g.computeBoundingSphere();
  return g;
}
