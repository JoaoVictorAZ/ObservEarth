// src/globo/marcadores.ts
// -----------------------------------------------------------------------------
// OS MARCADORES DE OCORRÊNCIA NO GLOBO -- os mesmos glifos do mapa plano.
// -----------------------------------------------------------------------------
// O QUE ESTA CAMADA SUBSTITUI: os pontos do globe.gl. Eles são cilindros
// desenhados na esfera, com raio em GRAUS -- então um sismo vira um disco que
// encolhe com a perspectiva, e num zoom fechado cobre uma cidade inteira. Pior:
// a aparência era decidida em dois lugares (aqui e no mapa plano), com cores
// diferentes para o mesmo fenômeno.
//
// Agora é a mesma coisa nos dois modos: um sprite por ocorrência, com o glifo
// desenhado em `src/marcadores/glsl.ts` e o tamanho em PIXELS de tela.
//
// TESTE DE PROFUNDIDADE LIGADO, e isso é o que faz o marcador sumir quando a
// ocorrência passa para o outro lado do planeta. Com ele desligado -- como em
// quase toda casca deste projeto -- os sismos da Ásia apareceriam flutuando
// sobre o Atlântico.
// -----------------------------------------------------------------------------

import { CASCA, raioComprimido } from "./cascas.ts";
import * as THREE from 'three';
import { MARCA_VERT, MARCA_FRAG } from '../marcadores/glsl.ts';
import { codigoDoTipo, giroDoCiclone, type Marcador } from '../marcadores/glifos.ts';

export interface OpcoesMarcadores {
  raio: number;
  /** ordem de desenho; acima das cascas de dado */
  ordem: number;
}

export class MarcadoresDoGlobo {
  private pontos: THREE.Points | null = null;
  /**
   * GRUPO, e não objeto solto -- e isso é deliberado. `renderOrder` num Group
   * vira `groupOrder`, que o three compara ANTES do renderOrder de qualquer
   * objeto fora de grupo. É o único jeito de o marcador ficar acima da malha
   * 3D, que também é ordem de grupo (ver src/ordemDesenho.ts).
   */
  private readonly grupo = new THREE.Group();
  private cena: THREE.Scene;
  private raio: number;
  private ordem: number;
  private escala = 1;
  private lista: Marcador[] = [];

  constructor(cena: THREE.Scene, opc: OpcoesMarcadores) {
    this.cena = cena; this.raio = opc.raio; this.ordem = opc.ordem;
    this.grupo.renderOrder = opc.ordem;
    cena.add(this.grupo);
  }

  /**
   * Aproxima os marcadores da imagem quando a câmera desce (fatorDeCasca em
   * globo/cascas.ts). Escala do grupo: o raio de busca de `procurar` usa a
   * matriz de mundo, e acompanha.
   */
  comprimir(eBase: number, k: number) {
    this.grupo.scale.setScalar(raioComprimido(CASCA.marcadores, eBase, k) / CASCA.marcadores);
  }

  /**
   * `altura(lat,lng)` devolve a elevação relativa daquele ponto (0 a 1 do
   * raio): com a malha 3D levantada, o marcador tem que subir junto, senão ele
   * afunda no relevo.
   */
  definir(lista: Marcador[], altura: (lat: number, lng: number) => number = () => 0) {
    this.lista = lista;
    this.limpar();
    if (!lista.length) return;

    const pos: number[] = [], cor: number[] = [], tam: number[] = [],
          tipo: number[] = [], fase: number[] = [], fracao: number[] = [], giro: number[] = [];
    const rad = Math.PI / 180;
    for (const m of lista) {
      // A convenção do globe.gl: x para 90°E, y para o norte, z para 0°.
      const la = m.lat * rad, ln = m.lng * rad;
      const r = this.raio * (CASCA.marcadores + altura(m.lat, m.lng));
      pos.push(r * Math.cos(la) * Math.sin(ln), r * Math.sin(la), r * Math.cos(la) * Math.cos(ln));
      cor.push(m.cor[0], m.cor[1], m.cor[2]);
      tam.push(m.tamanhoPx);
      tipo.push(codigoDoTipo(m.tipo));
      fase.push(m.fase);
      fracao.push(m.fracao);
      giro.push(giroDoCiclone(m.lat));
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geo.setAttribute('aCor', new THREE.Float32BufferAttribute(cor, 3));
    geo.setAttribute('aTam', new THREE.Float32BufferAttribute(tam, 1));
    geo.setAttribute('aTipo', new THREE.Float32BufferAttribute(tipo, 1));
    geo.setAttribute('aFase', new THREE.Float32BufferAttribute(fase, 1));
    geo.setAttribute('aFracao', new THREE.Float32BufferAttribute(fracao, 1));
    geo.setAttribute('aGiro', new THREE.Float32BufferAttribute(giro, 1));

    const p = new THREE.Points(geo, new THREE.ShaderMaterial({
      uniforms: { uEscala: { value: this.escala }, uTempo: { value: 0 }, uEsfera: { value: 1 } },
      vertexShader: MARCA_VERT, fragmentShader: MARCA_FRAG,
      // TESTE DE PROFUNDIDADE DESLIGADO, e é isso que conserta o corte: quem
      // decide o que se vê é o ÂNGULO (uEsfera, no vértice), e não o buffer de
      // profundidade. Ver a nota longa em src/marcadores/glsl.ts.
      transparent: true, depthWrite: false, depthTest: false,
    }));
    p.renderOrder = this.ordem;
    p.frustumCulled = false;
    this.pontos = p;
    this.grupo.add(p);
  }

  /**
   * O MARCADOR SOB O PONTEIRO, ou null.
   *
   * Antes, o rótulo de cada ponto vinha do globe.gl (`pointLabel`), e trocar a
   * camada teria levado a informação junto -- um mapa bonito que não diz o que
   * mostra é um retrocesso. O raio de acerto acompanha o TAMANHO do marcador:
   * um sismo M7 é um alvo grande, um hospital é pequeno.
   */
  procurar(raio: THREE.Raycaster): Marcador | null {
    if (!this.pontos || !this.grupo.visible || !this.lista.length) return null;
    // O limiar é em unidades de mundo; 1,2% do raio do globo cobre o sprite
    // médio sem virar "acerta qualquer coisa perto".
    raio.params.Points = { threshold: this.raio * 0.012 };
    // TODOS os acertos, e não só o primeiro: desde que o teste de profundidade
    // saiu (ver glsl.ts), a geometria do lado de LÁ do planeta continua no
    // buffer, e o raio a atravessa. Sem esta conta, passar o mouse sobre o
    // Atlântico mostrava o rótulo de um sismo na Ásia.
    const p = new THREE.Vector3();
    for (const hit of raio.intersectObject(this.pontos, false)) {
      const i = hit.index;
      if (i == null) continue;
      p.fromBufferAttribute(this.pontos.geometry.getAttribute('position') as THREE.BufferAttribute, i);
      const nrm = p.clone().normalize();
      const paraCamera = raio.ray.origin.clone().sub(p).normalize();
      // O MESMO limiar do shader: o que está apagando na borda também não
      // responde ao ponteiro.
      if (nrm.dot(paraCamera) < 0.02) continue;
      return this.lista[i] ?? null;
    }
    return null;
  }

  /** O relógio da cena: o sismo pulsa e o ciclone gira com ele. */
  tick(segundos: number) {
    const m = this.pontos?.material as THREE.ShaderMaterial | undefined;
    if (m) m.uniforms.uTempo.value = segundos;
  }

  /** Densidade de tela: o glifo é medido em pixels de CSS, não de buffer. */
  definirEscala(e: number) {
    this.escala = e;
    const m = this.pontos?.material as THREE.ShaderMaterial | undefined;
    if (m) m.uniforms.uEscala.value = e;
  }

  definirVisivel(on: boolean) { this.grupo.visible = on; }
  get quantidade() { return this.lista.length; }

  limpar() {
    if (!this.pontos) return;
    this.grupo.remove(this.pontos);
    this.pontos.geometry.dispose();
    (this.pontos.material as THREE.Material).dispose();
    this.pontos = null;
  }

  dispose() { this.limpar(); this.lista = []; this.cena.remove(this.grupo); }
}
