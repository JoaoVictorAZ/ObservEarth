// src/piramideGlobo.ts
// -----------------------------------------------------------------------------
// RESOLUÇÃO QUE ACOMPANHA O ZOOM — agora também no GLOBO.
// -----------------------------------------------------------------------------
// O QUE ESTAVA ERRADO
//
// O mapa plano ganhou pirâmide de tiles e passou a servir 0,30 km por pixel no
// zoom fechado. O globo continuou pedindo UMA imagem do mundo inteiro com 4096
// px de largura — 360° ÷ 4096 ≈ 9,8 km por pixel, FIXO. Aproximar num ciclone
// esticava esses mesmos texels até cada um cobrir vários pixels de tela.
//
// A consequência não era só estética. O globo é o modo padrão do aplicativo, e
// o discurso do projeto é que se aproxima para ver o fenômeno. Trinta e duas
// vezes menos detalhe no modo principal do que no secundário é uma promessa
// que a tela não cumpria.
//
// Nenhum aumento de textura resolve: 8192 adia o problema em um passo de zoom
// e dobra o download de quem olha o planeta inteiro. Só recorte resolve — e o
// recorte já estava escrito e testado em `src/tiles.ts`, que é matemática pura
// e não sabe se quem chama desenha num plano ou numa esfera. Este arquivo é a
// segunda chamada dela.
//
// O QUE MUDA DO PLANO PARA A ESFERA
//
// No plano, um tile é um retângulo. Na esfera, é um SETOR — um pedaço de casca
// com quatro bordas curvas. O `THREE.SphereGeometry` sabe construir setores
// (`phiStart`, `phiLength`, `thetaStart`, `thetaLength`), então a imagem
// equirretangular cola no setor sem reprojeção nenhuma: os dois estão no mesmo
// espaço de coordenada.
//
// E a janela visível deixa de ser um retângulo de tela e vira uma CALOTA. É a
// única conta de verdade nova aqui, e está em `calotaVisivel`.
// -----------------------------------------------------------------------------

import { elevacaoDaPiramide, raioComprimido } from "./globo/cascas.ts";
import * as THREE from "three";
import { planoDeTiles, tilesEm, tilesDeReserva, type Tile, type FonteDeTiles } from "./tiles.ts";
import type { JanelaVista } from "./calota.ts";
import { ordemDoTile } from "./ordemDesenho.ts";

export { calotaVisivel, type JanelaVista } from "./calota.ts";

interface ItemTile {
  z: number;
  malha: THREE.Mesh;
  material: THREE.Material;
  tex: THREE.Texture | null;
  /** 0 a 1: quanto do tile já entrou. Ver `tick`. */
  entrada: number;
  /** o raio relativo com que a malha foi montada (para a compressão das cascas) */
  elev: number;
}

/**
 * Setor de esfera para um tile equirretangular.
 *
 * A CONVENÇÃO DO `SphereGeometry` do three.js não é lat/lng, e a conversão tem
 * um deslocamento de 90° que não é óbvio. Lá dentro,
 *
 *     x = −r·cos(φ)·sen(θ)      y = r·cos(θ)      z = r·sen(φ)·sen(θ)
 *
 * enquanto o globe.gl — e portanto toda a cena — usa
 *
 *     x = r·cos(lat)·sen(lng)   y = r·sen(lat)    z = r·cos(lat)·cos(lng)
 *
 * Igualando as duas no equador sai φ = lng + π/2 e θ = π/2 − lat. Errar esse
 * quarto de volta gira a imagem 90° em relação aos continentes, que é o tipo
 * de defeito que parece "quase certo" e demora a ser notado.
 *
 * O número de segmentos acompanha o TAMANHO ANGULAR do tile: um tile de 180°
 * precisa de muitos para não virar um polígono facetado, e um de 3° fica liso
 * com poucos. Fixar o número gastaria vértices no zoom fechado e mostraria as
 * arestas no afastado.
 */
/**
 * Quantos segmentos um setor recebe, pela largura angular dele.
 *
 * O TETO SUBIU DE 48 PARA 96 em 23/09/2026. Com 48, um tile de 360 graus
 * ficava com segmentos de 7,5 graus -- quase o dobro dos 4 graus da esfera do
 * globo (90 segmentos em 360) -- e o polígono dele afundava 0,21 unidade para
 * dentro da esfera de raio 100. Ver folgaDoSetor.
 */
export function segmentosDoSetor(graus: number): number {
  return Math.max(4, Math.min(96, Math.round(graus / ALVO_DO_SEGMENTO)));
}

/**
 * O tamanho angular que se quer para cada segmento, em graus.
 *
 * 2,5 e mais fino que os 4 graus da esfera do globo (90 segmentos em 360), o
 * que mantem a sagita do tile abaixo da dela -- ver folgaDoSetor.
 */
const ALVO_DO_SEGMENTO = 2.5;

/**
 * A SAGITA de um setor: quanto o polígono afunda em relação à esfera de
 * verdade, no meio de cada quadrilátero.
 *
 * Uma corda que subtende um ângulo t afasta-se do arco em r·(1 − cos(t/2)),
 * que para ângulos pequenos é r·t²/8. É uma fração do raio, não uma distância
 * absoluta, e por isso a função devolve a fração.
 */
export function sagitaDoSetor(graus: number, segs: number): number {
  const t = ((graus / Math.max(1, segs)) * Math.PI) / 180;
  return (t * t) / 8;
}

/**
 * A ELEVAÇÃO MÍNIMA de um setor para ele não sumir dentro da esfera do globo.
 * (23/09/2026)
 *
 * O relato foi "uma camada de tiles que pisca toda vez que movo o globo, mesmo
 * sem filtro nenhum". A causa não é precisão de profundidade: é que o tile e a
 * esfera aproximam A MESMA superfície com tesselações DIFERENTES. Os vértices
 * de cada um caem sobre a esfera exata; entre eles, cada polígono afunda pela
 * sua própria sagita. Medido, com raio 100 e a elevação de então (0,02):
 *
 *     z=0  segmento 7,50°  sagita 0,214   afunda 0,194 dentro da esfera
 *     z=1  segmento 3,75°  sagita 0,053   afunda 0,032
 *     z=2  segmento 2,50°  sagita 0,024   afunda 0,002
 *     z=5  segmento 1,88°  sagita 0,013   sobra 0,012 -- este já estava bem
 *
 * Nos níveis que a vista de abertura usa, portanto, o tile ficava POR DENTRO
 * da esfera no meio de cada quadrilátero e o teste de profundidade o recusava
 * ali. O resultado é o mosaico triangular que se via, e ele muda com a câmera
 * porque o que muda é qual pedaço de qual polígono ganha cada pixel.
 *
 * Isto só apareceu quando o tile passou a respeitar profundidade (23/09, para
 * a malha 3D voltar a tapá-lo). Antes ele era desenhado por cima de tudo e a
 * geometria não tinha como se manifestar.
 *
 * A GARANTIA: o polígono da esfera nunca passa do raio verdadeiro -- ele só
 * afunda. Então basta o tile ficar acima do raio verdadeiro em todo ponto, e
 * para isso a elevação tem que superar a sagita DELE. O fator 2 é a margem.
 */
export function folgaDoSetor(larguraGraus: number, alturaGraus: number): number {
  // OS DOIS EIXOS, e este foi o furo da primeira tentativa (23/09/2026): a
  // contagem meridional saia de `segs / 2`, o que so vale se o tile for duas
  // vezes mais largo que alto. Nos niveis em que ele nao e -- o de 180x180 do
  // topo, e os de 45x45 -- o segmento em latitude ficava com 5 graus, o dobro
  // do de longitude, e a sagita dele (0,095) passava por cima da folga (0,048).
  // As cunhas escuras sobre o oceano continuaram ali ate isto ser corrigido.
  return 2 * Math.max(
    sagitaDoSetor(larguraGraus, segmentosDoSetor(larguraGraus)),
    sagitaDoSetor(alturaGraus, segmentosDoSetor(alturaGraus)),
  );
}

function geometriaDoTile(t: Tile, raio: number): THREE.SphereGeometry {
  const rad = Math.PI / 180;
  const larguraGraus = t.leste - t.oeste;
  const alturaGraus = t.norte - t.sul;
  return new THREE.SphereGeometry(
    raio,
    segmentosDoSetor(larguraGraus), segmentosDoSetor(alturaGraus),
    (t.oeste + 90) * rad, larguraGraus * rad,
    (90 - t.norte) * rad, alturaGraus * rad,
  );
}

/**
 * Tempo de entrada de um tile, em segundos.
 *
 * 0,28 s: abaixo de ~0,15 o olho lê como corte seco (que é o defeito que isto
 * corrige) e acima de ~0,4 a imagem parece demorar a "assentar" quando se
 * arrasta o mapa. É o mesmo tempo do aparecimento das camadas de imagem.
 */
export const ENTRADA_S = 0.28;

/**
 * `?reserva=desenha` devolve o comportamento antigo: o nível 0 e o nível
 * anterior continuam DESENHANDO por baixo do nível atual completo.
 *
 * Existe para medir o ganho no mesmo build e na mesma janela -- foi assim que
 * as chamadas de desenho foram contadas -- e como rota de volta. Mesmo papel
 * de `?relevoTiles=0` e `?orcamento=tile`.
 */
export const RESERVA_DESENHA = typeof location !== 'undefined'
  && new URLSearchParams(location.search).get('reserva') === 'desenha';

/** Um passo da entrada. Puro, para ser testável sem GPU. */
export function avancarEntrada(entrada: number, dt: number, tempo = ENTRADA_S): number {
  if (!(dt > 0) || !(tempo > 0)) return Math.min(1, Math.max(0, entrada));
  return Math.min(1, Math.max(0, entrada) + dt / tempo);
}

export interface OpcoesPiramide {
  raio: number;
  /** quantos tiles no máximo ficam vivos ao mesmo tempo */
  tetoVivos?: number;
  // ---- O MAPA DE BASE (a outra fonte) -------------------------------------
  // Sem estas opções, a pirâmide é a das camadas de imagem do GIBS, como
  // sempre foi. Com elas, é uma pirâmide FIXA de outra fonte -- o mapa de base
  // -- que não depende de camada escolhida.
  /** URL do tile; presente = pirâmide de base, sempre ligada */
  urlDoTile?: (t: Tile) => string;
  /** tamanho do tile e nível máximo da fonte */
  fonte?: FonteDeTiles;
  /** ordem de desenho por nível (padrão: ordemDoTile) */
  ordem?: (z: number) => number;
  /** raio relativo por nível, >1 (padrão: 1 + 0,0008 + z·0,00002) */
  elevacao?: (z: number) => number;
  /** material do tile, montado quando a textura chega (padrão: MeshBasic) */
  material?: (t: Tile, tex: THREE.Texture) => THREE.Material;
}

export class PiramideGlobo {
  private grupo = new THREE.Group();
  private tiles = new Map<string, ItemTile>();
  private camada: string | null = null;      // "id|data"
  private nivelAtual = -1;
  private nivelAnterior = -1;
  /** o nível atual já está inteiro na tela? decide quem mais desenha */
  private completo = false;
  private opacidade = 1;
  private descartada = false;
  private raio: number;
  private tetoVivos: number;
  private opc: OpcoesPiramide;

  // Campo explícito: parameter property é açúcar que o modo de remoção de
  // tipos do Node recusa, e ela derruba o módulo inteiro em teste. Ver
  // `test/cor-saida.mjs`, que passou a verificar isso.
  private cena: THREE.Scene;

  constructor(cena: THREE.Scene, opc: OpcoesPiramide) {
    this.cena = cena;
    this.raio = opc.raio;
    this.tetoVivos = opc.tetoVivos ?? 120;
    this.opc = opc;
    if (opc.urlDoTile) this.camada = "base";
    // O GRUPO FICA EM ZERO, e isso é a correção de um defeito real.
    //
    // `renderOrder` num Group vira `groupOrder`, que o three.js compara ANTES
    // do renderOrder de cada objeto. Com o grupo em 3, os tiles passavam à
    // frente do vento — que está solto na cena com renderOrder 5 — e a imagem
    // de satélite cobria as partículas ao ligar as duas camadas. Ver
    // `src/ordemDesenho.ts`.
    this.grupo.renderOrder = 0;
    cena.add(this.grupo);
  }

  /** `null` desliga a pirâmide e devolve a vez à textura única do globo. */
  definirCamada(id: string | null, dia: string) {
    if (this.opc.urlDoTile) return; // a pirâmide de base não troca de camada
    const nova = id ? `${id}|${dia}` : null;
    if (nova === this.camada) return;
    this.camada = nova;
    this.limpar();
    this.nivelAtual = -1;
    this.nivelAnterior = -1;
  }

  definirOpacidade(o: number) {
    this.opacidade = Math.max(0, Math.min(1, o));
    for (const t of this.tiles.values()) this.aplicarOpacidade(t);
  }

  /** quantos tiles do nível pedido já chegaram -- o diagnóstico da base */
  get pintados(): number { let n = 0; for (const t of this.tiles.values()) if (t.tex) n++; return n; }

  definirVisivel(on: boolean) { this.grupo.visible = on; }

  /** Existe algum tile já pintado? A tela usa isto para saber se pode desligar
   *  a textura única sem abrir um buraco preto. */
  get pronta(): boolean {
    for (const t of this.tiles.values()) if (t.tex) return true;
    return false;
  }

  /**
   * A ENTRADA DAS CAMADAS, quadro a quadro.
   *
   * Antes, o tile aparecia inteiro no quadro em que a imagem chegava: durante
   * um zoom a tela virava um mosaico de quadrados nítidos e borrados, com a
   * borda de cada tile visível (captura `zoom-antes-*`). Agora cada tile SOBE
   * de transparente a opaco em ENTRADA_S, por cima do nível grosso que
   * continua embaixo -- o que o olho lê é a imagem ficando nítida, e não
   * peças se encaixando.
   *
   * Devolve `true` enquanto houver alguém entrando, para quem chama manter o
   * laço acordado.
   */
  tick(dt: number): boolean {
    let animando = false;
    for (const item of this.tiles.values()) {
      if (!item.tex || item.entrada >= 1) continue;
      item.entrada = avancarEntrada(item.entrada, dt);
      this.aplicarOpacidade(item);
      animando = true;
    }
    return animando;
  }

  private aplicarOpacidade(item: ItemTile) {
    const o = this.opacidade * item.entrada;
    const m = item.material as THREE.Material & { opacity: number; uniforms?: Record<string, { value: unknown }> };
    if (m.uniforms?.uOpacidadeTile) m.uniforms.uOpacidadeTile.value = o;
    else m.opacity = o;
  }

  /** A compressão das cascas perto do chão (globo/cascas.ts): base e fator atuais. */
  private compressao = { eBase: 1, k: 1 };

  /**
   * Aproxima os tiles da imagem de base quando a câmera desce -- ver
   * fatorDeCasca em globo/cascas.ts. Por tile, porque cada nível foi montado
   * no seu raio. A pirâmide de BASE não chama isto: ela é a referência.
   */
  comprimir(eBase: number, k: number) {
    const c = this.compressao;
    if (Math.abs(eBase - c.eBase) < 1e-9 && Math.abs(k - c.k) < 1e-4) return;
    this.compressao = { eBase, k };
    for (const item of this.tiles.values()) this.aplicarCompressao(item);
  }

  private aplicarCompressao(item: ItemTile) {
    item.malha.scale.setScalar(raioComprimido(item.elev, this.compressao.eBase, this.compressao.k) / item.elev);
  }

  get vivos(): number { return this.tiles.size; }
  /** o tile ainda está vivo? a fila de relevo usa isto para não pedir em vão */
  temTile(chave: string) { return this.tiles.has(chave); }
  /** só para diagnóstico: o grupo com os tiles vivos */
  get grupoDeTiles() { return this.grupo; }
  get nivel(): number { return this.nivelAtual; }

  /**
   * Pede os tiles do nível certo para a câmera atual.
   *
   * O NÍVEL 0 FICA SEMPRE CARREGADO — são dois tiles, e eles são o piso. Sem
   * eles, cada troca de zoom abriria buracos até o nível novo chegar. O nível
   * anterior também sobrevive até o novo estar completo: trocar de nível é a
   * operação mais visível de um mapa por tiles, e a diferença entre "carregou"
   * e "piscou" está exatamente aqui. É a mesma política do `mapa2d.ts`, e ela
   * mora nos dois lugares porque a estrutura de cena é diferente — o que se
   * compartilha é a decisão, e ela está em `src/tiles.ts`, testada.
   */
  atualizar(vista: JanelaVista, larguraPx: number, dpr: number) {
    if (this.descartada || !this.camada) return;

    const { z, lista } = planoDeTiles(
      vista.lngOeste, vista.latSul, vista.lngLeste, vista.latNorte,
      vista.larguraGraus, larguraPx, dpr, this.opc.fonte,
    );
    // Piso do planeta (nível 0), DEGRAUS DE RESERVA sobre a vista (ver
    // tilesDeReserva em tiles.ts: é o que segura a borda num arrasto) e o
    // nível da vista. Pedidos nessa ordem: o grosso chega primeiro.
    const reserva = tilesDeReserva(vista.lngOeste, vista.latSul, vista.lngLeste, vista.latNorte, z);
    const alvo = [...tilesEm(-180, -90, 180, 90, 0), ...reserva, ...lista];

    const querido = new Set(alvo.map((t) => t.chave));
    for (const t of alvo) if (!this.tiles.has(t.chave)) this.pedir(t);

    // O NÍVEL GROSSO SÓ SAI DEPOIS QUE O FINO ESTÁ PINTADO E OPACO.
    //
    // Antes bastava o nível novo ter sido PEDIDO: durante o zoom o antigo
    // sumia enquanto o novo ainda baixava, e abria um buraco borrado. Agora a
    // camada de baixo fica até a de cima terminar de entrar -- é ela que
    // sustenta a imagem durante a troca.
    const novoPronto = alvo.filter((t) => t.z === z)
      .every((t) => { const i = this.tiles.get(t.chave); return !!i?.tex && i.entrada >= 1; });
    const guardar = new Set([0, z, this.nivelAnterior]);
    for (const [chave, item] of this.tiles) {
      if (querido.has(chave)) continue;
      if (guardar.has(item.z) && item.z !== z) continue;
      if (!novoPronto && item.z < z) continue;   // segura o grosso durante a troca
      this.descartar(chave);
    }

    // TETO DE MEMÓRIA. Cada tile é uma textura de 512×512 em RGBA: 1 MB na
    // GPU. Sem teto, uma sessão longa girando o planeta acumularia todos os
    // tiles do nível anterior de cada vista já visitada. O corte começa pelos
    // níveis grossos, que são os que menos custam recarregar.
    if (this.tiles.size > this.tetoVivos) {
      const sobrando = [...this.tiles.entries()]
        .filter(([c, i]) => i.z !== 0 && i.z !== z && !querido.has(c))
        .sort((a, b) => a[1].z - b[1].z);
      for (const [chave] of sobrando) {
        if (this.tiles.size <= this.tetoVivos) break;
        this.descartar(chave);
      }
    }

    if (z !== this.nivelAtual) { this.nivelAnterior = this.nivelAtual; this.nivelAtual = z; }
    this.completo = novoPronto;
    this.aplicarVisibilidade();
  }

  /**
   * A RESERVA PARA DE DESENHAR QUANDO O NÍVEL ATUAL ESTÁ INTEIRO. (14/10/2026)
   *
   * A política de "o nível grosso segura a imagem durante a troca" estava
   * certa e continua -- o que estava errado é que ela nunca TERMINAVA: o nível
   * 0 e o nível anterior ficavam vivos E VISÍVEIS para sempre, desenhando por
   * baixo de uma camada que já os cobre inteiros.
   *
   * O custo não era um detalhe. Os dois tiles do nível 0 são setores de 180°:
   * cada um cobre meia tela, com material transparente, sem escrita de
   * profundidade -- ou seja, preenchimento de tela cheia que nenhum teste
   * rejeita, em todo quadro. Somados ao nível anterior, eram cerca de um
   * quarto das chamadas de desenho da pirâmide gastas em pixels invisíveis.
   *
   * Eles continuam VIVOS, e isso é de propósito: a textura fica na GPU e o
   * nível volta a aparecer no quadro seguinte ao início da próxima troca, sem
   * requisição nenhuma. O que se economiza é desenho, não memória.
   */
  private aplicarVisibilidade() {
    const z = this.nivelAtual;
    for (const item of this.tiles.values()) {
      // Sem textura, nada a desenhar -- era o que `malha.visible` já dizia.
      const reserva = item.z !== z;
      item.malha.visible = !!item.tex
        && (!reserva || !this.completo || RESERVA_DESENHA);
    }
  }

  private pedir(t: Tile) {
    const camada = this.camada;
    if (!camada) return;
    const [id, dia] = camada.split("|");

    const mat = new THREE.MeshBasicMaterial({
      transparent: true, opacity: this.opacidade,
      // Teste de profundidade LIGADO pela mesma razão do mapa de base (ver
      // materialDoTileDeBase em globo/terra.ts): transparente desenha depois
      // de todo opaco, e sem o teste a imagem de satélite pintava por cima da
      // malha 3D levantada.
      depthWrite: false, depthTest: true,
    });
    // A elevação PEDIDA decide a ordem entre as pirâmides; a folga do setor
    // decide se o tile existe. Quem manda é a maior das duas.
    const pedida = this.opc.elevacao ? this.opc.elevacao(t.z) : elevacaoDaPiramide(t.z);
    const elev = Math.max(pedida, 1 + folgaDoSetor(t.leste - t.oeste, t.norte - t.sul));
    const malha: THREE.Mesh = new THREE.Mesh(geometriaDoTile(t, this.raio * elev), mat);
    // Nível mais fino desenha POR CIMA do mais grosso. Sem esta ordem, o nível
    // 0 poderia cobrir o detalhe que acabou de chegar — e o raio também sobe
    // um fio por nível, porque com `depthTest` desligado a ordem de desenho é
    // a única coisa que decide quem fica na frente.
    malha.renderOrder = (this.opc.ordem ?? ordemDoTile)(t.z);
    malha.visible = false;
    malha.frustumCulled = false;
    this.grupo.add(malha);

    const item: ItemTile = { z: t.z, malha, material: mat, tex: null, entrada: 0, elev };
    this.aplicarCompressao(item);
    this.tiles.set(t.chave, item);

    const url = this.opc.urlDoTile ? this.opc.urlDoTile(t) : `/api/tile/${id}/${t.z}/${t.y}/${t.x}?date=${dia}`;
    new THREE.TextureLoader().load(
      url,
      (tex) => {
        // Três razões para descartar a textura recém-chegada, e todas
        // acontecem de verdade: a pirâmide morreu, o tile foi despejado
        // enquanto baixava, ou o usuário trocou de camada no meio do caminho.
        if (this.descartada || this.tiles.get(t.chave) !== item || camada !== this.camada) {
          tex.dispose();
          return;
        }
        if (!tex.image || tex.image.width <= 0) { tex.dispose(); return; }
        tex.colorSpace = THREE.SRGBColorSpace;
        tex.wrapS = THREE.ClampToEdgeWrapping;
        tex.wrapT = THREE.ClampToEdgeWrapping;
        tex.minFilter = THREE.LinearMipmapLinearFilter;
        tex.magFilter = THREE.LinearFilter;
        tex.generateMipmaps = true;
        item.tex = tex;
        if (this.opc.material) {
          // Material próprio (a luz do globo, no mapa de base): troca o
          // provisório pelo definitivo agora que a textura existe.
          const proprio = this.opc.material(t, tex);
          malha.material = proprio; item.material = proprio; mat.dispose();
        } else {
          mat.map = tex;
          mat.needsUpdate = true;
        }
        // NÃO É `visible = true` DIRETO: um tile de reserva que chega depois
        // do nível atual ficar completo não deve voltar a desenhar. A regra
        // mora num lugar só.
        this.aplicarVisibilidade();
      },
      undefined,
      () => {
        // Tile que não veio some da lista, para a próxima passada tentar de
        // novo em vez de deixar um quadrado vazio para sempre.
        if (this.tiles.get(t.chave) === item) this.descartar(t.chave);
      },
    );
  }

  private descartar(chave: string) {
    const item = this.tiles.get(chave);
    if (!item) return;
    this.grupo.remove(item.malha);
    item.malha.geometry.dispose();
    // Texturas que o material carregou por conta própria (a normal do relevo,
    // no mapa de base). Sem isto elas ficam na GPU depois do tile morrer.
    (item.material.userData?.texturaExtra as THREE.Texture | undefined)?.dispose();
    item.material.dispose();
    item.tex?.dispose();
    this.tiles.delete(chave);
  }

  private limpar() {
    for (const chave of [...this.tiles.keys()]) this.descartar(chave);
  }

  dispose() {
    this.descartada = true;
    this.limpar();
    this.cena.remove(this.grupo);
  }
}
