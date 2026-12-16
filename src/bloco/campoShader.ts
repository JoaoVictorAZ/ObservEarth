// src/bloco/campoShader.ts
// -----------------------------------------------------------------------------
// A SUPERFÍCIE DO CAMPO METEOROLÓGICO -- a mesma nos dois blocos. (passo 2)
// -----------------------------------------------------------------------------
// Estava inteira dentro de `bloco/cena.ts`. Com o bloco por tiles passando a
// ser o recorte padrão, ele precisa desenhar o MESMO campo, com a mesma cor, as
// mesmas isolinhas e a mesma regra de faixa local. Copiar os 60 linhas de
// shader e a montagem da malha seria criar a segunda cópia que diverge da
// primeira -- o erro que este projeto já pagou algumas vezes.
//
// O que muda entre os dois blocos é só ONDE cada vértice fica: km de cena com
// Y para cima num, metros projetados com Z para cima no outro. Por isso a
// montagem recebe uma função `posicionar`, e o resto é igual.
// -----------------------------------------------------------------------------

import * as THREE from "three";
import { type CampoEscalar, medido } from "../malha/campo.ts";
import { corDoValor, sRGBparaLinear, type Parada, type ModoRampa } from "../malha/rampa.ts";

export interface EscalaCampo {
  lo: number; hi: number; stops: Parada[]; modo: ModoRampa;
}

const CAMPO_VERT = /* glsl */ `
  varying vec3 vCor;
  varying vec3 vN;
  varying float vT;           // valor normalizado 0..1, para as isolinhas
  attribute float t;
  void main() {
    vCor = color;
    vT = t;
    vN = normalize(normalMatrix * normal);
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const CAMPO_FRAG = /* glsl */ `
  precision highp float;
  varying vec3 vCor;
  varying vec3 vN;
  varying float vT;
  uniform float uOpacidade;
  uniform float uIsolinhas;    // quantas isolinhas; 0 desliga
  void main() {
    vec3 luz = normalize(vec3(-0.55, 0.78, 0.30));
    float d = max(dot(normalize(vN), luz), 0.0);
    // A malha do campo é translúcida e vista dos dois lados: o piso de luz é
    // mais alto que o do terreno para ela não sumir vista por baixo.
    vec3 cor = vCor * (0.58 + 0.5 * d);
    float a = uOpacidade;

    // ISOLINHAS DO VALOR -- o equivalente da curva de nivel, para o campo.
    //
    // Sao o que transforma a superficie de uma laje colorida num INSTRUMENTO:
    // a densidade delas e' o gradiente. Onde as linhas se apertam, a grandeza
    // muda depressa naquele trecho do recorte -- e e' essa leitura, e nao a
    // cor, que responde "o que esta' acontecendo aqui".
    //
    // Mesma tecnica da curva de nivel do terreno, e de proposito: quem aprendeu
    // a ler uma ja sabe ler a outra.
    if (uIsolinhas > 0.5) {
      float f = fract(vT * uIsolinhas);
      float larg = fwidth(vT * uIsolinhas);
      float linha = (1.0 - smoothstep(0.0, larg * 1.2, min(f, 1.0 - f)))
                  * (1.0 - smoothstep(0.20, 0.45, larg));
      cor = mix(cor, cor * 1.9 + 0.06, linha * 0.65);
      // A linha e' MENOS transparente que a superficie: ela continua legivel
      // quando a opacidade e' baixa, que e' quando se quer ver o terreno por
      // baixo sem perder a leitura do campo.
      a = mix(a, min(1.0, a + 0.35), linha);
    }

    gl_FragColor = vec4(cor, a);
    #include <colorspace_fragment>
  }
`;


export function materialDoCampo(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    vertexShader: CAMPO_VERT, fragmentShader: CAMPO_FRAG,
    uniforms: { uOpacidade: { value: 0.78 }, uIsolinhas: { value: 12 } },
    vertexColors: true, transparent: true, side: THREE.DoubleSide,
    depthWrite: false,
  });
}

/**
 * A malha do campo, com cor por valor e o valor normalizado em `t`.
 *
 * A ESCALA DO CAMPO É A DO RECORTE quando `local` -- ver a nota longa que
 * estava em `reconstruirCampo`: normalizada pela escala mundial, a pressão
 * sobre 60 km ocupa 0,5% da espessura e a superfície sai plana. Faixa
 * degenerada (campo constante no recorte) volta para a global: esticar um
 * valor único produziria ruído numérico.
 *
 * `posicionar(i, j, t)` devolve a posição do vértice da coluna i, linha j,
 * com t = valor normalizado de 0 a 1.
 */
export function geometriaDoCampo(
  c: CampoEscalar, e: EscalaCampo, local: boolean,
  posicionar: (i: number, j: number, t: number) => [number, number, number],
): { geo: THREE.BufferGeometry; faixa: { lo: number; hi: number } } | null {
  if (c.nx < 2 || c.ny < 2) return null;
  const { nx, ny } = c, n = nx * ny;
  let lo = e.lo, hi = e.hi;
  if (local) {
    let mn = Infinity, mx = -Infinity;
    for (let k = 0; k < n; k++) {
      if (!medido(c, k)) continue;
      const v = c.valores[k];
      if (v < mn) mn = v;
      if (v > mx) mx = v;
    }
    if (Number.isFinite(mn) && mx - mn > 1e-9) { lo = mn; hi = mx; }
  }
  const inv = Math.abs(hi - lo) > 0 ? 1 / (hi - lo) : 0;
  const pos = new Float32Array(n * 3), cor = new Float32Array(n * 3), norm = new Float32Array(n);
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    const k = j * nx + i, tem = medido(c, k);
    const v = tem ? c.valores[k] : lo;
    const t = Math.max(0, Math.min(1, (v - lo) * inv));
    const [x, y, z] = posicionar(i, j, t);
    pos[k * 3] = x; pos[k * 3 + 1] = y; pos[k * 3 + 2] = z;
    norm[k] = t;
    const [cr, cg, cb] = tem ? corDoValor(e.stops, v, e.modo) : [90, 96, 104];
    cor[k * 3] = sRGBparaLinear(cr); cor[k * 3 + 1] = sRGBparaLinear(cg); cor[k * 3 + 2] = sRGBparaLinear(cb);
  }
  const idx: number[] = [];
  for (let j = 0; j < ny - 1; j++) for (let i = 0; i < nx - 1; i++) {
    const a = j * nx + i, b = j * nx + i + 1, cc = (j + 1) * nx + i + 1, d = (j + 1) * nx + i;
    if (!medido(c, a) || !medido(c, b) || !medido(c, cc) || !medido(c, d)) continue;
    idx.push(a, b, cc, a, cc, d);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.BufferAttribute(pos, 3));
  geo.setAttribute("color", new THREE.BufferAttribute(cor, 3));
  geo.setAttribute("t", new THREE.BufferAttribute(norm, 1));
  geo.setIndex(new THREE.BufferAttribute(new Uint32Array(idx), 1));
  geo.computeVertexNormals();
  geo.computeBoundingSphere();
  return { geo, faixa: { lo, hi } };
}
