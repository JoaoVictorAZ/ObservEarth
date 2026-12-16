// src/areasGlobo.ts
// -----------------------------------------------------------------------------
// A CAMADA DE ÁREA NO GLOBO: preenchimento triangulado + contorno.
// -----------------------------------------------------------------------------
// Irmã de `src/fronteiras.ts`, e com a mesma política de pirâmide — um nível
// por vez, troca atômica, o nível antigo segura a imagem até o novo fechar.
// É uma classe separada em vez de uma opção de `FronteirasGlobo` por uma razão
// de substância: aquela desenha `LineSegments` sem índice e sem furo, e área
// precisa das três coisas (malha indexada, furo, e o byte que diz qual aresta
// pode virar contorno). Generalizar lá teria custado o que o arquivo tem de
// melhor, que é ser uma coisa só.
//
// -----------------------------------------------------------------------------
// DOIS OBJETOS POR TILE, E POR QUE AS POLÍTICAS DE PROFUNDIDADE DIFEREM
// -----------------------------------------------------------------------------
// O PREENCHIMENTO é face, e por isso ele resolve o outro lado do planeta com
// DESCARTE DE FACE TRASEIRA: o triângulo da face oculta tem a normal apontando
// para longe da câmera e é apagado pela placa, sem custo. Com isso ele pode
// desenhar com `depthTest: false`, como todas as cascas de imagem — e isso é o
// que impede a cintilação contra os tiles de satélite, que estão a 10⁻⁵ de raio
// abaixo.
//
// Para o descarte funcionar a orientação dos triângulos tem que ser CONSISTENTE,
// e é o servidor que garante isso: `server/areas.js` normaliza o anel externo
// para sentido anti-horário em (lng, lat) antes de triangular, o que no sistema
// do globe.gl dá normal apontando para FORA. Ver test/areas.mjs, que afirma
// isso com o produto escalar.
//
// O CONTORNO é linha, e linha não tem face: o descarte não a alcança. Sem teste
// de profundidade, o contorno do Pacífico apareceria riscado por cima da
// Amazônia — é literalmente o bug que `src/fronteiras.ts` documenta. Então ele
// liga `depthTest`, e quem o esconde é o buffer de profundidade da esfera do
// globo. A escrita fica desligada nos dois, porque depois deles vêm as
// isóbaras, as correntes e o vento.
// -----------------------------------------------------------------------------

import * as THREE from "three";
import { planoDeTiles, type Tile, type FonteDeTiles } from "./tiles.ts";
import { raioComprimido } from "./globo/cascas.ts";
import type { JanelaVista } from "./calota.ts";
import { ORDEM } from "./ordemDesenho.ts";
import { buscarAreas, lerAreas, TINTA, NOME_DA_CLASSE, areaNoPonto, type Areas } from "./areasBin.ts";

/**
 * A TINTA É DECLARADA EM sRGB E TEM QUE ENTRAR LINEAR. (14/10/2026)
 *
 * O globo desenha com `outputColorSpace = SRGBColorSpace` e tone mapping ACES
 * (ver `tuneRenderer` em src/globe.ts). Três quartos da cadeia já sabem disso:
 * as texturas declaram `colorSpace`, e `camadaSismos.ts` constrói cor com
 * `setRGB(r, g, b, SRGBColorSpace)`. Um atributo `color` de vértice NÃO declara
 * nada — o three.js o assume LINEAR e o manda direto para o shader.
 *
 * O resultado, medido na captura de 14/10/2026 sobre a Serra do Mar: a paleta
 * inteira saiu esbranquiçada. Um verde de 0,42 0,90 0,60 tratado como linear
 * vira 0,68 0,96 0,80 na tela, e o ACES ainda empurra o que é claro na direção
 * do branco. As APAs ficaram com a mesma cor da mancha urbana — ou seja, a
 * distinção por matiz, que é a base inteira desta paleta, deixou de existir.
 *
 * A conversão usa o `THREE.Color` do próprio motor em vez de uma fórmula
 * escrita aqui: se o three mudar a curva, a camada acompanha.
 */
const _cor = new THREE.Color();
export function tintaLinear(c: readonly [number, number, number, number]): [number, number, number, number] {
  _cor.setRGB(c[0], c[1], c[2], THREE.SRGBColorSpace);
  // O alfa não é cor: ele é cobertura, e não passa por transferência nenhuma.
  return [_cor.r, _cor.g, _cor.b, c[3]];
}

/** Até onde a fonte vai e a partir de que nível vale desenhar; ver server/areas.js. */
export const FONTE_AREAS: FonteDeTiles = { tilePx: 512, nivelMax: 13 };
export const NIVEL_MIN_AREAS = 6;
export const urlDasAreas = (t: Tile) => `/api/areas/${t.z}/${t.y}/${t.x}`;

/** Um rótulo de área pronto para o sistema de topônimos de globe.ts. */
export interface RotuloDeArea {
  name: string;
  lat: number;
  lng: number;
  /** km², para decidir importância quando dois rótulos disputam o mesmo lugar */
  km2: number;
  classe: number;
}

interface ItemTile {
  z: number;
  /** o tile decodificado fica guardado, para `definirRelevo` reposicionar sem rede */
  ar: Areas | null;
  preenche: THREE.Mesh | null;
  contorno: THREE.LineSegments | null;
  vivo: boolean;
  /** carregado — que NÃO é o mesmo que ter geometria (tile de oceano vem vazio) */
  pronto: boolean;
}

export interface OpcoesAreas {
  raio: number;
  /** raio relativo da casca; ver src/globo/cascas.ts */
  elevacao: number;
  tetoVivos?: number;
  ordem?: number;
  /**
   * O MAPA PLANO usa a MESMA pirâmide, como nas fronteiras.
   *
   * E aqui ele tem uma vantagem que o globo não tem: no plano não existe corda
   * afundando: um triângulo em (lng, lat) é exatamente a área que ele
   * representa. A grade de recorte do servidor continua valendo porque o tile é
   * o mesmo arquivo nos dois motores -- e no plano ela simplesmente não custa
   * nada.
   *
   * O recorte de emenda que as linhas precisam (`cruzaEmenda`) não aparece
   * aqui: do nível 6 para cima o tile tem 2,8° de largura, e nenhum polígono
   * dentro dele atravessa o antimeridiano.
   */
  plano?: { copias: readonly number[]; z: number; ordem: number };
}

export class AreasGlobo {
  private grupo = new THREE.Group();
  private tiles = new Map<string, ItemTile>();
  private matPreenche: THREE.MeshBasicMaterial;
  private matContorno: THREE.LineBasicMaterial;
  private cena: THREE.Scene;
  private opc: OpcoesAreas;
  private tetoVivos: number;
  private nivelAtual = -1;
  private nivelVisivel = -1;
  private pedidoAtual: Tile[] = [];
  private descartada = false;
  private relevo: ((lat: number, lng: number) => number) | null = null;
  private avisoFn: ((msg: string | null) => void) | null = null;
  /**
   * Avisa quem desenha RÓTULO que o conjunto na tela mudou.
   *
   * Sem isto os nomes de área nunca apareciam, e foi assim que o defeito foi
   * encontrado (sonda de 14/10/2026: 0 rótulos na tela com 27 tiles
   * carregados). `applyLOD` do globo só roda quando a CÂMERA muda; os tiles
   * chegam depois, de forma assíncrona, e nada reavaliava a lista. A camada
   * tem que empurrar, porque é ela que sabe quando terminou.
   */
  private mudouFn: (() => void) | null = null;
  private falhas = 0;
  /** Classe escondida pelo painel de referências (src/referencias.ts). */
  private oculta: (classe: number) => boolean = () => false;

  get materiais() { return { preenche: this.matPreenche, contorno: this.matContorno }; }
  get vivos(): number { return this.tiles.size; }
  get nivel(): number { return this.nivelVisivel; }
  get nivelPedido(): number { return this.nivelAtual; }

  constructor(cena: THREE.Scene, opc: OpcoesAreas) {
    this.cena = cena;
    this.opc = opc;
    this.tetoVivos = opc.tetoVivos ?? 70;

    this.matPreenche = new THREE.MeshBasicMaterial({
      vertexColors: true,
      transparent: true,
      // Ver o cabeçalho: a face traseira é o que esconde o outro lado do
      // planeta, e é ela que permite dispensar o teste de profundidade.
      side: THREE.FrontSide,
      depthTest: false,
      depthWrite: false,
    });
    this.matContorno = new THREE.LineBasicMaterial({
      vertexColors: true,
      transparent: true,
      // Linha não tem face; no globo o teste de profundidade é obrigatório —
      // sem ele o contorno do Pacífico risca a Amazônia. No mapa plano não há
      // face oculta, e lá quem ordena é renderOrder, como nas outras camadas.
      depthTest: !opc.plano,
      depthWrite: false,
    });

    this.grupo.renderOrder = 0;
    this.cena.add(this.grupo);
  }

  onAviso(fn: (msg: string | null) => void) { this.avisoFn = fn; }
  onMudanca(fn: () => void) { this.mudouFn = fn; }
  definirVisivel(on: boolean) { this.grupo.visible = on; }

  atualizar(vista: JanelaVista, larguraPx: number, dpr: number) {
    if (this.descartada) return;

    const { z, lista } = planoDeTiles(
      vista.lngOeste, vista.latSul, vista.lngLeste, vista.latNorte,
      vista.larguraGraus, larguraPx, dpr, FONTE_AREAS,
    );

    // Longe demais: nada pedido, nada na tela. Área não tem piso de nível 0 —
    // o polígono de um continente inteiro afundaria pela corda (ver o §
    // "por que a triangulação é cortada numa grade" em server/areas.js), e
    // NIVEL_MIN_AREAS é justamente onde a célula da grade passa a caber.
    if (z < NIVEL_MIN_AREAS) {
      this.pedidoAtual = []; this.nivelAtual = z; this.nivelVisivel = -1;
      for (const chave of [...this.tiles.keys()]) this.descartar(chave);
      return;
    }

    const querido = new Set(lista.map((t) => t.chave));
    this.pedidoAtual = lista;
    for (const t of lista) if (!this.tiles.has(t.chave)) void this.pedir(t);

    this.reavaliarNivel(z);

    const guardar = new Set([z, this.nivelVisivel]);
    for (const [chave, item] of this.tiles) {
      if (querido.has(chave)) continue;
      if (guardar.has(item.z) && item.z !== z) continue;
      this.descartar(chave);
    }

    if (this.tiles.size > this.tetoVivos) {
      const sobrando = [...this.tiles.entries()]
        .filter(([c, i]) => i.z !== z && i.z !== this.nivelVisivel && !querido.has(c))
        .sort((a, b) => a[1].z - b[1].z);
      for (const [chave] of sobrando) {
        if (this.tiles.size <= this.tetoVivos) break;
        this.descartar(chave);
      }
    }

    this.nivelAtual = z;
  }

  /**
   * UM NÍVEL POR VEZ, pelo mesmo motivo das fronteiras — e aqui ele é ainda
   * mais importante.
   *
   * Preenchimento é TRANSLÚCIDO: dois níveis do mesmo parque desenhados juntos
   * somam alfa e a área fica mais escura que as vizinhas, o que lê como se
   * fosse outra classe. Linha duplicada incomoda; cor errada mente.
   */
  private reavaliarNivel(z: number) {
    let completo = this.pedidoAtual.length > 0;
    for (const t of this.pedidoAtual) {
      const item = this.tiles.get(t.chave);
      if (!item || !item.pronto) { completo = false; break; }
    }
    const antes = this.nivelVisivel;
    if (completo) this.nivelVisivel = z;
    this.aplicarVisibilidade();
    // Só no degrau: `reavaliarNivel` roda a cada tile que chega, e avisar em
    // todos refaria a lista de topônimos dezenas de vezes por troca de zoom.
    if (this.nivelVisivel !== antes) this.mudouFn?.();
  }

  private aplicarVisibilidade() {
    for (const item of this.tiles.values()) {
      const on = item.z === this.nivelVisivel;
      if (item.preenche) item.preenche.visible = on;
      if (item.contorno) item.contorno.visible = on;
    }
  }

  private async pedir(t: Tile) {
    const item: ItemTile = { z: t.z, ar: null, preenche: null, contorno: null, vivo: true, pronto: false };
    this.tiles.set(t.chave, item);
    try {
      const ar = await buscarAreas(urlDasAreas(t));
      if (this.descartada || !item.vivo || this.tiles.get(t.chave) !== item) return;
      item.ar = ar;
      this.montar(t, item, ar);
      item.pronto = true;
      this.falhas = 0;
      this.avisoFn?.(null);
      this.reavaliarNivel(this.nivelAtual);
    } catch (e) {
      if (this.tiles.get(t.chave) === item) this.tiles.delete(t.chave);
      this.falhas++;
      if (this.falhas === 4) {
        const msg = e instanceof Error ? e.message : String(e);
        this.avisoFn?.(`áreas indisponíveis (${msg})`);
      }
    }
  }

  /** A geometria do tile: uma malha indexada e um feixe de linhas. */
  private montar(t: Tile, item: ItemTile, ar: Areas) {
    if (ar.poligonos === 0) return;   // tile sem área: pronto, e sem geometria
    if (this.opc.plano) { this.montarPlano(t, item, ar); return; }

    // --- preenchimento ------------------------------------------------------
    const pos = new Float32Array(ar.vertices * 3);
    const cor = new Float32Array(ar.vertices * 4);
    const p = new THREE.Vector3();
    for (let i = 0; i < ar.poligonos; i++) {
      const ini = ar.tabela[i * 6], n = ar.tabela[i * 6 + 1];
      const tinta = this.tintaDe(ar.classes[i], "preenche");
      for (let v = ini; v < ini + n; v++) {
        this.paraCena(ar.coordenadas[v * 2 + 1], ar.coordenadas[v * 2], p);
        pos[v * 3] = p.x; pos[v * 3 + 1] = p.y; pos[v * 3 + 2] = p.z;
        cor[v * 4] = tinta[0]; cor[v * 4 + 1] = tinta[1];
        cor[v * 4 + 2] = tinta[2]; cor[v * 4 + 3] = tinta[3];
      }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.BufferAttribute(pos, 3));
    // itemSize 4: o three.js lê `vColor` como vec4 e o alfa do vértice vale.
    // Com 3 componentes o alfa teria que ir no material, e aí a camada
    // precisaria de um material por classe -- dezessete chamadas de desenho
    // por tile em vez de uma.
    geo.setAttribute("color", new THREE.BufferAttribute(cor, 4));
    geo.setIndex(new THREE.BufferAttribute(ar.indices.slice(), 1));
    geo.computeBoundingSphere();

    const malha = new THREE.Mesh(geo, this.matPreenche);
    malha.renderOrder = (this.opc.ordem ?? ORDEM.AREAS) + t.z * 0.002;
    malha.frustumCulled = false;
    malha.userData.z = t.z;
    malha.visible = false;
    item.preenche = malha;
    this.grupo.add(malha);

    // --- contorno -----------------------------------------------------------
    // Só as arestas REAIS. As de corte são as linhas da grade de recorte, e
    // desenhá-las mostraria uma divisão que não existe no mundo.
    const segs = this.segmentosDoContorno(ar);
    if (segs.posicoes.length) {
      const geoL = new THREE.BufferGeometry();
      geoL.setAttribute("position", new THREE.Float32BufferAttribute(segs.posicoes, 3));
      geoL.setAttribute("color", new THREE.Float32BufferAttribute(segs.cores, 4));
      const linha = new THREE.LineSegments(geoL, this.matContorno);
      linha.renderOrder = (this.opc.ordem ?? ORDEM.AREAS) + 0.03 + t.z * 0.002;
      linha.frustumCulled = false;
      linha.userData.z = t.z;
      linha.visible = false;
      item.contorno = linha;
      this.grupo.add(linha);
    }
  }

  /**
   * A geometria no mapa plano: em graus, uma vez por cópia do mundo.
   *
   * As cópias existem porque o mapa plano repete o mundo na horizontal para
   * poder rolar sem fim. Cada cópia é uma translação em longitude, e os
   * ÍNDICES precisam ser deslocados junto -- um índice de cópia apontando para
   * o vértice de outra produziria um triângulo atravessando o mapa inteiro.
   */
  private montarPlano(t: Tile, item: ItemTile, ar: Areas) {
    const pl = this.opc.plano!;
    const nC = pl.copias.length;
    const pos = new Float32Array(ar.vertices * 3 * nC);
    const cor = new Float32Array(ar.vertices * 4 * nC);
    const idx = new Uint32Array(ar.indices.length * nC);

    for (let c = 0; c < nC; c++) {
      const dx = pl.copias[c];
      const base = c * ar.vertices;
      for (let i = 0; i < ar.poligonos; i++) {
        const ini = ar.tabela[i * 6], n = ar.tabela[i * 6 + 1];
        const tinta = this.tintaDe(ar.classes[i], "preenche");
        for (let v = ini; v < ini + n; v++) {
          const o = (base + v) * 3;
          pos[o] = ar.coordenadas[v * 2] + dx;
          pos[o + 1] = ar.coordenadas[v * 2 + 1];
          pos[o + 2] = pl.z;
          const k = (base + v) * 4;
          cor[k] = tinta[0]; cor[k + 1] = tinta[1]; cor[k + 2] = tinta[2]; cor[k + 3] = tinta[3];
        }
      }
      for (let i = 0; i < ar.indices.length; i++) idx[c * ar.indices.length + i] = base + ar.indices[i];
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.BufferAttribute(pos, 3));
    geo.setAttribute("color", new THREE.BufferAttribute(cor, 4));
    geo.setIndex(new THREE.BufferAttribute(idx, 1));
    const malha = new THREE.Mesh(geo, this.matPreenche);
    malha.renderOrder = pl.ordem + t.z * 0.001;
    malha.frustumCulled = false;
    malha.userData.z = t.z;
    malha.visible = false;
    item.preenche = malha;
    this.grupo.add(malha);

    const posL: number[] = [], corL: number[] = [];
    for (let i = 0; i < ar.poligonos; i++) {
      const anelIni = ar.tabela[i * 6 + 4], anelN = ar.tabela[i * 6 + 5];
      const tinta = this.tintaDe(ar.classes[i], "traco");
      let v = ar.tabela[i * 6];
      for (let k = 0; k < anelN; k++) {
        const n = ar.aneis[anelIni + k];
        for (let j = 0; j < n; j++) {
          if (!ar.arestas[v + j]) continue;
          const a = v + j, b = v + ((j + 1) % n);
          for (const dx of pl.copias) {
            posL.push(ar.coordenadas[a * 2] + dx, ar.coordenadas[a * 2 + 1], pl.z,
                      ar.coordenadas[b * 2] + dx, ar.coordenadas[b * 2 + 1], pl.z);
            corL.push(tinta[0], tinta[1], tinta[2], tinta[3], tinta[0], tinta[1], tinta[2], tinta[3]);
          }
        }
        v += n;
      }
    }
    if (posL.length) {
      const geoL = new THREE.BufferGeometry();
      geoL.setAttribute("position", new THREE.Float32BufferAttribute(posL, 3));
      geoL.setAttribute("color", new THREE.Float32BufferAttribute(corL, 4));
      const linha = new THREE.LineSegments(geoL, this.matContorno);
      linha.renderOrder = pl.ordem + 0.0005 + t.z * 0.001;
      linha.frustumCulled = false;
      linha.userData.z = t.z;
      linha.visible = false;
      item.contorno = linha;
      this.grupo.add(linha);
    }
  }

  private segmentosDoContorno(ar: Areas) {
    const posicoes: number[] = [], cores: number[] = [];
    const p = new THREE.Vector3();
    for (let i = 0; i < ar.poligonos; i++) {
      const anelIni = ar.tabela[i * 6 + 4], anelN = ar.tabela[i * 6 + 5];
      const tinta = this.tintaDe(ar.classes[i], "traco");
      let v = ar.tabela[i * 6];
      for (let k = 0; k < anelN; k++) {
        const n = ar.aneis[anelIni + k];
        for (let j = 0; j < n; j++) {
          if (!ar.arestas[v + j]) continue;
          const a = v + j, b = v + ((j + 1) % n);
          this.paraCena(ar.coordenadas[a * 2 + 1], ar.coordenadas[a * 2], p);
          posicoes.push(p.x, p.y, p.z);
          this.paraCena(ar.coordenadas[b * 2 + 1], ar.coordenadas[b * 2], p);
          posicoes.push(p.x, p.y, p.z);
          cores.push(tinta[0], tinta[1], tinta[2], tinta[3], tinta[0], tinta[1], tinta[2], tinta[3]);
        }
        v += n;
      }
    }
    return { posicoes, cores };
  }

  /**
   * lat/lng → cena, na convenção do globe.gl, acompanhando o relevo.
   *
   * Mesma conta de `src/fronteiras.ts` e de `src/malha/malha3d.ts`; se divergir
   * de uma delas a área fica girada em relação aos continentes.
   */
  private paraCena(lat: number, lng: number, alvo: THREE.Vector3) {
    const la = (lat * Math.PI) / 180;
    const lo = (lng * Math.PI) / 180;
    const h = this.relevo ? this.relevo(lat, lng) : 0;
    const r = this.opc.raio * (1 + h) * this.opc.elevacao;
    const c = Math.cos(la);
    alvo.set(r * c * Math.sin(lo), r * Math.sin(la), r * c * Math.cos(lo));
  }

  /**
   * Aproxima as áreas da imagem quando a câmera desce: uma escala radial do
   * grupo inteiro, porque toda área mora na mesma casca. Ver fatorDeCasca em
   * globo/cascas.ts.
   */
  comprimir(eBase: number, k: number) {
    if (this.opc.plano) return;
    const e = this.opc.elevacao;
    this.grupo.scale.setScalar(raioComprimido(e, eBase, k) / e);
  }

  /** Liga o acompanhamento do relevo e reposiciona o que já existe, sem rede. */
  definirRelevo(fn: ((lat: number, lng: number) => number) | null) {
    if (this.opc.plano) return;   // no plano não há superfície levantada a seguir
    this.relevo = fn;
    for (const item of this.tiles.values()) this.reposicionar(item);
  }

  private reposicionar(item: ItemTile) {
    const ar = item.ar;
    if (!ar) return;
    const p = new THREE.Vector3();
    if (item.preenche) {
      const pos = item.preenche.geometry.getAttribute("position") as THREE.BufferAttribute;
      for (let v = 0; v < ar.vertices; v++) {
        this.paraCena(ar.coordenadas[v * 2 + 1], ar.coordenadas[v * 2], p);
        pos.setXYZ(v, p.x, p.y, p.z);
      }
      pos.needsUpdate = true;
      item.preenche.geometry.computeBoundingSphere();
    }
    if (item.contorno) {
      const segs = this.segmentosDoContorno(ar);
      const pos = item.contorno.geometry.getAttribute("position") as THREE.BufferAttribute;
      for (let i = 0; i * 3 < segs.posicoes.length; i++) {
        pos.setXYZ(i, segs.posicoes[i * 3], segs.posicoes[i * 3 + 1], segs.posicoes[i * 3 + 2]);
      }
      pos.needsUpdate = true;
    }
  }

  /**
   * A tinta da classe -- com alfa ZERO se ela está escondida. Alfa zero e
   * não ausência: os índices dos triângulos apontam para os vértices na ordem
   * do dado, e tirar vértices exigiria refazer a triangulação.
   */
  private tintaDe(classe: number, parte: "preenche" | "traco") {
    const t = tintaLinear(TINTA[classe]?.[parte] ?? (parte === "preenche" ? [0.6, 0.6, 0.6, 0.12] : [0.7, 0.7, 0.7, 0.4]));
    return this.oculta(classe) ? [t[0], t[1], t[2], 0] : t;
  }

  /**
   * ESCONDE CLASSES DE ÁREA (conservação, terra indígena, urbano, cobertura,
   * água). Ver src/referencias.ts. Refaz a geometria do que já chegou, sem
   * rede: o tile decodificado (ar) fica guardado para isto e para o relevo.
   */
  definirClassesOcultas(oculta: (classe: number) => boolean) {
    this.oculta = oculta;
    for (const item of this.tiles.values()) {
      if (!item.ar) continue;
      for (const m of [item.preenche, item.contorno]) {
        if (!m) continue;
        this.grupo.remove(m);
        m.geometry.dispose();
      }
      item.preenche = null; item.contorno = null;
      this.montar({ z: item.z } as Tile, item, item.ar);
    }
    this.aplicarVisibilidade();
    // Os nomes das classes escondidas saem da lista de rótulos.
    this.mudouFn?.();
  }

  /**
   * Os rótulos do nível que está NA TELA.
   *
   * Do nível visível, e não do pedido: anunciar o nome de um parque cujo
   * desenho ainda não apareceu poria o texto sozinho sobre a imagem.
   */
  rotulos(): RotuloDeArea[] {
    // UM NOME POR FEIÇÃO, E NO MAIOR PEDAÇO DELA.
    //
    // O servidor já faz essa escolha DENTRO de cada tile, e isso não basta: o
    // Parque Estadual da Serra do Mar atravessa vários tiles, e cada um
    // publicava o nome do seu pedaço. Medido em 14/10/2026 na captura sobre o
    // litoral norte: "Núcleo São Sebastião", "Setor Ypautiba" e "Arquipélago
    // de Alcatrazes" saíram DUAS vezes, a algumas décimas de grau um do outro
    // -- perto demais para o olho ler como dois lugares e longe demais para a
    // regra de separação de topônimos recusar.
    //
    // O servidor não tem como resolver: ele monta um tile de cada vez e não
    // sabe o que há no vizinho. Quem sabe é quem tem todos na mão.
    const porNome = new Map<string, RotuloDeArea>();
    for (const item of this.tiles.values()) {
      if (item.z !== this.nivelVisivel || !item.ar) continue;
      for (const [i, nome] of item.ar.meta.rotulos ?? []) {
        if (i >= item.ar.poligonos) continue;
        if (this.oculta(item.ar.classes[i])) continue;
        const r: RotuloDeArea = {
          name: nome,
          lng: item.ar.ancoras[i * 2],
          lat: item.ar.ancoras[i * 2 + 1],
          km2: item.ar.areas[i],
          classe: item.ar.classes[i],
        };
        const chave = `${r.classe}|${nome}`;
        const antes = porNome.get(chave);
        if (!antes || r.km2 > antes.km2) porNome.set(chave, r);
      }
    }
    return [...porNome.values()];
  }

  /**
   * O que existe neste ponto — a resposta da sonda.
   *
   * Devolve da mais específica para a mais ampla (parque urbano antes da APA
   * que o contém), porque é nessa ordem que a frase faz sentido ao ser lida.
   * É isto que transforma a camada de desenho em informação, e é o papel que o
   * `docs/BIBLIOTECAS-CANDIDATAS.md` dava ao `@turf/boolean-point-in-polygon` —
   * feito aqui sem a dependência, em `areaNoPonto`.
   */
  noPonto(lat: number, lng: number): { classe: number; nome: string | null; km2: number; rotuloDaClasse: string }[] {
    const fora: { classe: number; nome: string | null; km2: number; rotuloDaClasse: string }[] = [];
    for (const item of this.tiles.values()) {
      if (item.z !== this.nivelVisivel || !item.ar) continue;
      const achado = areaNoPonto(item.ar, lng, lat);
      if (!achado || this.oculta(achado.classe)) continue;
      const nome = (item.ar.meta.rotulos ?? []).find(([i]) => i === achado.i)?.[1] ?? null;
      fora.push({
        classe: achado.classe, nome, km2: achado.area,
        rotuloDaClasse: NOME_DA_CLASSE[achado.classe] ?? "área",
      });
    }
    return fora.sort((a, b) => a.km2 - b.km2);
  }

  /**
   * O estado da camada em números, para medir em vez de adivinhar.
   *
   * Existe pela mesma razão de `diagnosticoDaBase` no globo: a pergunta "a
   * camada está na tela?" tem pelo menos cinco respostas possíveis -- o grupo
   * está oculto, o nível pedido não fechou, os tiles não chegaram, chegaram
   * vazios, ou chegaram e a geometria não apareceu -- e sem separá-las a
   * investigação vira tentativa.
   */
  diagnostico() {
    let prontos = 0, tilesVisiveis = 0, poligonos = 0, triangulos = 0, vazios = 0;
    for (const item of this.tiles.values()) {
      if (item.pronto) prontos++;
      if (item.ar && item.ar.poligonos === 0) vazios++;
      if (item.preenche?.visible) {
        tilesVisiveis++;
        poligonos += item.ar?.poligonos ?? 0;
        triangulos += (item.ar?.indices.length ?? 0) / 3;
      }
    }
    return {
      grupoVisivel: this.grupo.visible,
      vivos: this.tiles.size, prontos, vazios,
      pedidos: this.pedidoAtual.length,
      nivelPedido: this.nivelAtual, nivelVisivel: this.nivelVisivel,
      tilesVisiveis, poligonos, triangulos, rotulos: this.rotulos().length,
    };
  }

  private descartar(chave: string) {
    const item = this.tiles.get(chave);
    if (!item) return;
    item.vivo = false;
    if (item.preenche) { this.grupo.remove(item.preenche); item.preenche.geometry.dispose(); }
    if (item.contorno) { this.grupo.remove(item.contorno); item.contorno.geometry.dispose(); }
    this.tiles.delete(chave);
  }

  dispose() {
    this.descartada = true;
    for (const chave of [...this.tiles.keys()]) this.descartar(chave);
    this.matPreenche.dispose();
    this.matContorno.dispose();
    this.cena.remove(this.grupo);
  }
}

/** Reexportado para o teste montar um tile sem rede. */
export { lerAreas };
