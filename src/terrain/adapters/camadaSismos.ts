// src/terrain/adapters/camadaSismos.ts
// -----------------------------------------------------------------------------
// OS HIPOCENTROS NO SUBSOLO DO RECORTE. (E9)
// -----------------------------------------------------------------------------
// A ESCALA VERTICAL AQUI É REAL, e isso é a decisão central do arquivo. O
// terreno acima do fundo do bloco é exagerado (14x por padrão); se o subsolo
// fosse exagerado junto, um sismo a 100 km ficaria 1.400 km abaixo e o plano
// da placa viraria uma parede vertical. Com escala real, o ângulo que se vê
// entre os pontos É o ângulo de mergulho da placa -- que é a razão de desenhar.
//
// O ZERO DA PROFUNDIDADE É O FUNDO DO BLOCO, e não o nível do mar. Com o
// terreno exagerado, o nível do mar fica quilômetros acima do fundo na cena;
// um sismo a 5 km, medido do mar, cairia DENTRO do bloco. O painel escreve a
// convenção junto da legenda.
//
// Horizontal em metros de Mercator, como o terreno: 1 m real vale 1/cos(lat) m
// de Mercator, e a profundidade usa o mesmo fator para manter a proporção.
// -----------------------------------------------------------------------------

import * as THREE from 'three';
import { corDaProfundidade, raioRelativo, mercator, type Sismo } from '../../bloco/sismos.ts';

/** marcas do eixo de profundidade, em km, pelo tamanho do que há para marcar */
export function passoDoEixoKm(maxKm: number): number {
  return maxKm > 400 ? 100 : maxKm > 150 ? 50 : maxKm > 40 ? 10 : 5;
}

// Iluminação fixa e simples: as esferas precisam ler como volume, não como
// discos chapados, para se perceber quem está na frente.
const VERT = /* glsl */ `
  varying vec3 vCor; varying vec3 vN;
  void main(){
    #ifdef USE_INSTANCING_COLOR
      vCor = instanceColor;
    #else
      vCor = vec3(1.0);
    #endif
    vN = normalize(normalMatrix * mat3(instanceMatrix) * normal);
    gl_Position = projectionMatrix * modelViewMatrix * instanceMatrix * vec4(position, 1.0);
  }
`;
const FRAG = /* glsl */ `
  varying vec3 vCor; varying vec3 vN;
  void main(){
    float l = 0.42 + 0.58 * max(dot(normalize(vN), normalize(vec3(0.35, 0.45, 0.82))), 0.0);
    gl_FragColor = vec4(vCor * l, 1.0);
    #include <colorspace_fragment>
  }
`;

// AS PAREDES DO FUNDO DO SUBSOLO, como as de um gráfico 3D. (26/09/2026)
//
// A moldura de arame sozinha era "uma caixa vazia" (captura do Missouri de
// lado): pontos no escuro, e a profundidade só nos rótulos da quina. Um
// gráfico 3D resolve com as paredes de TRÁS e o chão, riscadas com a mesma
// escala dos rótulos -- e é exatamente o que BackSide dá de graça: da caixa,
// só as faces viradas para longe da câmera são desenhadas, qualquer que seja
// o ângulo. A de cima (o fundo do bloco) nunca aparece, porque a câmera não
// desce abaixo do horizonte.
//
// Linhas horizontais a cada marca do eixo (as mesmas de passoDoEixoKm) e,
// no chão e nas paredes, verticais a cada passo de quilômetro em planta. O
// preenchimento escurece com a profundidade: o olho lê o fundo como fundo.
const VERT_FUNDO = /* glsl */ `
  varying vec3 vP; varying vec3 vN;
  void main(){
    vP = position; vN = normal;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;
const FRAG_FUNDO = /* glsl */ `
  varying vec3 vP; varying vec3 vN;
  uniform float uPassoZ; uniform float uPassoXY; uniform float uFundo; uniform vec2 uCanto;
  float risco(float v, float passo){
    float s = v / passo, f = fract(s), d = fwidth(s);
    return (1.0 - smoothstep(0.0, d * 1.3, min(f, 1.0 - f))) * (1.0 - smoothstep(0.2, 0.45, d));
  }
  void main(){
    vec3 n = abs(vN);
    float t = clamp(vP.z / uFundo, 0.0, 1.0);
    vec3 cor = mix(vec3(0.13, 0.17, 0.22), vec3(0.07, 0.095, 0.125), t);
    float a = 0.55;
    float l = 0.0;
    vec2 q = vP.xy - uCanto;
    if (n.z > 0.5) l = max(risco(q.x, uPassoXY), risco(q.y, uPassoXY));
    else {
      l = risco(vP.z, uPassoZ);
      l = max(l, 0.45 * risco(n.x > 0.5 ? q.y : q.x, uPassoXY));
    }
    cor = mix(cor, vec3(0.50, 0.64, 0.78), l * 0.70);
    gl_FragColor = vec4(sRGBTransferEOTF(vec4(cor, 1.0)).rgb, a);
    #include <colorspace_fragment>
  }
`;

/** passo "redondo" de quilômetros para a grade em planta */
export function passoEmPlantaKm(ladoKm: number): number {
  const alvo = ladoKm / 6;
  const p = 10 ** Math.floor(Math.log10(Math.max(alvo, 1e-6)));
  for (const m of [1, 2, 5, 10]) if (m * p >= alvo) return m * p;
  return 10 * p;
}

// A PLACA EM SUBDUCÇÃO (Slab2, server/slab2.js). (27/09/2026)
//
// Na MESMA escala e na MESMA convenção dos hipocentros: profundidade real, sem
// exagero, contada a partir do fundo do bloco. As duas vêm do nível do mar
// (o USGS e o Slab2 medem assim) e sofrem o mesmo deslocamento, então a
// distância entre um sismo e a placa na tela É a distância real -- que é a
// leitura que interessa: quem está NA placa (interplaca, intraplaca) e quem
// está fora dela (crosta superior, manto).
//
// Cor pela mesma rampa de profundidade dos pontos, e isóbatas a cada marca do
// eixo. A luz sai das derivadas da posição: a superfície não tem normais
// próprias e não precisa -- é uma folha, e o que importa é ler o mergulho.
const VERT_PLACA = /* glsl */ `
  attribute vec3 cor; attribute float prof;
  varying vec3 vCor; varying float vProf; varying vec3 vP;
  void main(){
    vCor = cor; vProf = prof; vP = position;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;
const FRAG_PLACA = /* glsl */ `
  varying vec3 vCor; varying float vProf; varying vec3 vP;
  uniform float uPassoKm; uniform float uOpacidade;
  void main(){
    vec3 n = normalize(cross(dFdx(vP), dFdy(vP)));
    float luz = 0.55 + 0.45 * abs(dot(n, normalize(vec3(0.35, -0.45, 0.82))));
    vec3 c = vCor * luz;
    float s = vProf / uPassoKm, f = fract(s), d = fwidth(s);
    float linha = (1.0 - smoothstep(0.0, d * 1.4, min(f, 1.0 - f))) * (1.0 - smoothstep(0.25, 0.5, d));
    c = mix(c, vec3(0.94, 0.97, 1.0), linha * 0.55);
    gl_FragColor = vec4(c, uOpacidade);
    #include <colorspace_fragment>
  }
`;

/** Um pedaço de região do Slab2 na caixa do recorte, como a rota /api/slab2 entrega. */
export interface PlacaDoRecorte {
  regiao: string; nome: string; versao: string;
  oeste: number; norte: number; passo: number; nx: number; ny: number;
  /** km para baixo; null fora da placa */
  prof: (number | null)[];
  profMinKm: number; profMaxKm: number; celulas: number;
}

/**
 * A geometria da placa, em unidades da cena do subsolo. Pura, para teste.
 * Células da margem (a rota manda uma a mais) são PRESAS à borda do recorte:
 * a folha chega até a parede em vez de parar uma célula antes.
 */
export function geometriaDaPlaca(placas: readonly PlacaDoRecorte[], origem: readonly number[],
  regiao: { min: readonly number[]; max: readonly number[] }, escalaZ: number) {
  const pos: number[] = [], cor: number[] = [], prof: number[] = [], idx: number[] = [];
  let maxKm = 0;
  for (const p of placas) {
    const base = pos.length / 3, mapa = new Int32Array(p.nx * p.ny).fill(-1);
    for (let j = 0; j < p.ny; j++) for (let i = 0; i < p.nx; i++) {
      const v = p.prof[j * p.nx + i];
      if (v == null || !Number.isFinite(v)) continue;
      const [mx, my] = mercator(p.oeste + i * p.passo, p.norte - j * p.passo);
      const x = Math.max(regiao.min[0], Math.min(regiao.max[0], mx)) - origem[0];
      const y = Math.max(regiao.min[1], Math.min(regiao.max[1], my)) - origem[1];
      mapa[j * p.nx + i] = pos.length / 3 - base;
      pos.push(x, y, -v * escalaZ);
      const [r, g, b] = corDaProfundidade(v);
      // A rampa é sRGB; o shader trabalha em linear e o chunk devolve.
      const lin = new THREE.Color().setRGB(r, g, b, THREE.SRGBColorSpace);
      cor.push(lin.r, lin.g, lin.b);
      prof.push(v);
      if (mx >= regiao.min[0] && mx <= regiao.max[0] && my >= regiao.min[1] && my <= regiao.max[1] && v > maxKm) maxKm = v;
    }
    for (let j = 0; j < p.ny - 1; j++) for (let i = 0; i < p.nx - 1; i++) {
      const a = mapa[j * p.nx + i], b = mapa[j * p.nx + i + 1], c = mapa[(j + 1) * p.nx + i], d = mapa[(j + 1) * p.nx + i + 1];
      // Quatro cantos: dois triângulos. Três: um só, e a borda da placa fica
      // em diagonal em vez de em degrau.
      const ok = [a, b, c, d].filter((k) => k >= 0).length;
      if (ok === 4) idx.push(base + a, base + c, base + b, base + b, base + c, base + d);
      else if (ok === 3) { const t = [a, b, d, c].filter((k) => k >= 0); idx.push(base + t[0], base + t[1], base + t[2]); }
    }
  }
  return { pos, cor, prof, idx, maxKm };
}

export class CamadaDeSismos {
  readonly grupo = new THREE.Group();
  private esferas: THREE.InstancedMesh | null = null;
  private lista: Sismo[] = [];
  private escalaZ = 1;
  private raioBase = 1;
  private selecionado = -1;
  private linhaDoEpicentro: THREE.Line | null = null;
  private altoLocal = 0;
  /** fundo da moldura, em unidades da cena relativas ao fundo do bloco (negativo) */
  fundoLocal = 0;
  private placa: THREE.Mesh | null = null;
  private mostrarPontos = true;
  private mostrarPlaca = true;

  /** Pontos e placa ligam em separado; o grupo aparece se houver o que mostrar. */
  definirVisibilidade(pontos: boolean, placa: boolean) {
    this.mostrarPontos = pontos; this.mostrarPlaca = placa; this.aplicarVisibilidade();
  }
  private aplicarVisibilidade() {
    if (this.esferas) this.esferas.visible = this.mostrarPontos;
    if (this.linhaDoEpicentro) this.linhaDoEpicentro.visible = this.mostrarPontos;
    if (this.placa) this.placa.visible = this.mostrarPlaca;
    this.grupo.visible = (this.mostrarPontos && !!this.esferas) || (this.mostrarPlaca && !!this.placa);
  }
  get temPlaca() { return !!this.placa; }

  /**
   * Monta a camada. `origem` e `regiao` em metros de Mercator, como o terreno;
   * `compensacao` é 1/cos(lat) do centro do recorte.
   */
  construir(lista: Sismo[], origem: readonly number[], regiao: { min: readonly number[]; max: readonly number[] }, compensacao: number,
    placas: readonly PlacaDoRecorte[] = []) {
    this.limpar();
    this.escalaZ = 1000 * compensacao;
    const span = Math.max(regiao.max[0] - regiao.min[0], regiao.max[1] - regiao.min[1]);
    this.raioBase = span * 0.0032;
    // Só o que cai dentro da região: a caixa pedida ao USGS e a região dos
    // tiles não coincidem ao metro.
    const dentro: { s: Sismo; x: number; y: number }[] = [];
    for (const s of lista) {
      const [mx, my] = mercator(s.lng, s.lat);
      if (mx < regiao.min[0] || mx > regiao.max[0] || my < regiao.min[1] || my > regiao.max[1]) continue;
      dentro.push({ s, x: mx - origem[0], y: my - origem[1] });
    }
    this.lista = dentro.map((d) => d.s);
    const gp = placas.length ? geometriaDaPlaca(placas, origem, regiao, this.escalaZ) : null;
    if (gp && gp.idx.length) {
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.Float32BufferAttribute(gp.pos, 3));
      geo.setAttribute('cor', new THREE.Float32BufferAttribute(gp.cor, 3));
      geo.setAttribute('prof', new THREE.Float32BufferAttribute(gp.prof, 1));
      geo.setIndex(gp.idx);
      geo.computeBoundingSphere();
      const maxKmPlaca = Math.max(gp.maxKm, 5);
      this.placa = new THREE.Mesh(geo, new THREE.ShaderMaterial({
        vertexShader: VERT_PLACA, fragmentShader: FRAG_PLACA, side: THREE.DoubleSide, transparent: true,
        uniforms: { uPassoKm: { value: passoDoEixoKm(Math.max(maxKmPlaca, ...this.lista.map((x) => x.profKm))) }, uOpacidade: { value: 0.8 } },
      }));
      // Depois dos pontos (opacos): o ponto atrás da folha aparece através dela.
      this.placa.renderOrder = 1;
      this.grupo.add(this.placa);
    }
    if (!dentro.length && !this.placa) { this.aplicarVisibilidade(); return; }
    // O RAIO TAMBÉM ACOMPANHA A PROFUNDIDADE DA CAIXA. Só pelo lado, um sismo
    // a 5 km num recorte de 30 km era um ponto de 96 m numa caixa de 5 km --
    // um pixel vermelho no chão (captura do Missouri de lado).
    this.raioBase = Math.max(this.raioBase, Math.max(...dentro.map((d) => d.s.profKm), 5) * this.escalaZ * 0.012);

    if (dentro.length) {
    const geo = new THREE.SphereGeometry(1, 12, 8);
    const mat = new THREE.ShaderMaterial({ vertexShader: VERT, fragmentShader: FRAG });
    const inst = new THREE.InstancedMesh(geo, mat, dentro.length);
    const m = new THREE.Matrix4(), cor = new THREE.Color();
    // Os maiores primeiro na lista do USGS; desenhar os menores por cima não
    // importa com teste de profundidade, mas o índice precisa bater com a lista.
    dentro.forEach((d, i) => {
      const r = this.raioBase * raioRelativo(d.s.mag);
      m.makeScale(r, r, r).setPosition(d.x, d.y, -d.s.profKm * this.escalaZ);
      inst.setMatrixAt(i, m);
      const [cr, cg, cb] = corDaProfundidade(d.s.profKm);
      inst.setColorAt(i, cor.setRGB(cr, cg, cb, THREE.SRGBColorSpace));
    });
    inst.instanceMatrix.needsUpdate = true;
    if (inst.instanceColor) inst.instanceColor.needsUpdate = true;
    inst.computeBoundingSphere();
    this.esferas = inst;
    this.grupo.add(inst);
    }

    // O EIXO E A MOLDURA DO SUBSOLO. Sem referência, pontos flutuando no
    // escuro não dizem profundidade nenhuma. A caixa cobre também a placa.
    const maxKm = Math.max(...this.lista.map((s) => s.profKm), gp?.maxKm ?? 0, 5);
    const passo = passoDoEixoKm(maxKm), fundoKm = Math.ceil(maxKm / passo) * passo;
    const zf = -fundoKm * this.escalaZ;
    this.fundoLocal = zf;
    const x0 = regiao.min[0] - origem[0], y0 = regiao.min[1] - origem[1];
    const x1 = regiao.max[0] - origem[0], y1 = regiao.max[1] - origem[1];
    const moldura = [x0, y0, 0, x0, y0, zf, x1, y0, 0, x1, y0, zf, x0, y1, 0, x0, y1, zf, x1, y1, 0, x1, y1, zf,
      x0, y0, zf, x1, y0, zf, x1, y0, zf, x1, y1, zf, x1, y1, zf, x0, y1, zf, x0, y1, zf, x0, y0, zf];
    this.grupo.add(linhas(moldura, 0x7f95ad, 0.22));
    const w = x1 - x0, h = y1 - y0;
    const caixa = new THREE.BoxGeometry(w, h, -zf);
    caixa.translate((x0 + x1) / 2, (y0 + y1) / 2, zf / 2);
    const fundo = new THREE.Mesh(caixa, new THREE.ShaderMaterial({
      vertexShader: VERT_FUNDO, fragmentShader: FRAG_FUNDO, side: THREE.BackSide,
      transparent: true, depthWrite: false,
      uniforms: {
        uPassoZ: { value: passo * this.escalaZ },
        uPassoXY: { value: passoEmPlantaKm(span / this.escalaZ) * this.escalaZ },
        uFundo: { value: zf }, uCanto: { value: new THREE.Vector2(x0, y0) },
      },
    }));
    fundo.renderOrder = -1;   // antes dos pontos e da moldura
    this.grupo.add(fundo);
    const tique = span * 0.015, marcas: number[] = [];
    for (let km = passo; km <= fundoKm; km += passo) {
      const z = -km * this.escalaZ;
      marcas.push(x0, y0, z, x0 - tique, y0 - tique, z);
      const rot = rotulo(`${km} km`, span * 0.028);
      if (rot) { rot.position.set(x0 - tique * 3.2, y0 - tique * 3.2, z); this.grupo.add(rot); }
    }
    this.grupo.add(linhas(marcas, 0x9fc7e8, 0.6));
    this.aplicarVisibilidade();
  }

  /** Posição do fundo do bloco e do topo, em unidades da cena (já exagerados). */
  posicionar(fundoZ: number, topoZ: number) {
    this.grupo.position.z = fundoZ;
    this.altoLocal = topoZ - fundoZ;
    if (this.selecionado >= 0) this.destacar(this.selecionado);
  }

  /** Índice do sismo sob o raio, ou -1. */
  escolher(raio: THREE.Raycaster): number {
    if (!this.esferas || !this.grupo.visible || !this.esferas.visible) return -1;
    const hit = raio.intersectObject(this.esferas, false)[0];
    return hit?.instanceId ?? -1;
  }

  /**
   * O EPICENTRO: uma linha do hipocentro até acima do terreno, no mesmo x,y.
   * É a pergunta "onde foi" respondida no próprio bloco -- a linha fura o
   * terreno exatamente no lugar da superfície sobre o sismo.
   */
  destacar(i: number) {
    if (this.linhaDoEpicentro) { this.grupo.remove(this.linhaDoEpicentro); descartar(this.linhaDoEpicentro); this.linhaDoEpicentro = null; }
    this.selecionado = i;
    if (!this.esferas || i < 0 || i >= this.lista.length) { this.selecionado = -1; return; }
    const m = new THREE.Matrix4(); this.esferas.getMatrixAt(i, m);
    const p = new THREE.Vector3().setFromMatrixPosition(m);
    this.linhaDoEpicentro = linhas([p.x, p.y, p.z, p.x, p.y, this.altoLocal * 1.08], 0xffffff, 0.9) as unknown as THREE.Line;
    this.grupo.add(this.linhaDoEpicentro);
  }

  get eventos(): readonly Sismo[] { return this.lista; }
  get indiceSelecionado() { return this.selecionado; }

  limpar() {
    for (const f of [...this.grupo.children]) { this.grupo.remove(f); descartar(f); }
    this.esferas = null; this.placa = null; this.lista = []; this.selecionado = -1; this.linhaDoEpicentro = null; this.fundoLocal = 0;
  }
}

function linhas(pts: number[], cor: number, opacidade: number) {
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(Float32Array.from(pts), 3));
  return new THREE.LineSegments(geo, new THREE.LineBasicMaterial({ color: cor, transparent: true, opacity: opacidade }));
}

/** Rótulo de texto que sempre olha para a câmera. Sem canvas 2D (teste), sem rótulo. */
function rotulo(texto: string, altura: number): THREE.Sprite | null {
  if (typeof document === 'undefined') return null;
  const cv = document.createElement('canvas'); cv.width = 128; cv.height = 40;
  const ctx = cv.getContext('2d'); if (!ctx) return null;
  ctx.font = '600 24px system-ui, sans-serif'; ctx.fillStyle = '#cfe3f5'; ctx.textAlign = 'right'; ctx.textBaseline = 'middle';
  ctx.fillText(texto, 124, 20);
  const tex = new THREE.CanvasTexture(cv); tex.colorSpace = THREE.SRGBColorSpace;
  const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, transparent: true, depthTest: false }));
  s.scale.set(altura * 3.2, altura, 1);
  return s;
}

function descartar(o: THREE.Object3D) {
  const m = o as THREE.Mesh;
  m.geometry?.dispose();
  const mat = m.material as THREE.Material & { map?: THREE.Texture };
  mat?.map?.dispose(); mat?.dispose?.();
}
