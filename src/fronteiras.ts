// src/fronteiras.ts
// -----------------------------------------------------------------------------
// AS FRONTEIRAS DO GLOBO — linhas, em pirâmide, uma chamada de desenho por tile.
// -----------------------------------------------------------------------------
// O QUE ESTA CAMADA SUBSTITUI
//
// A anterior mandava a coleção de POLÍGONOS inteira para `polygonsData` do
// three-globe, com o preenchimento e as laterais pintados de transparente. O
// motor triangulava e extrudava 470 feições — 1.132 anéis, 44.652 vértices —
// para que se visse apenas o contorno delas. E reenviava tudo a cada movimento
// de câmera com zoom, o que remontava toda a geometria por quadro.
//
// O que trafega agora, medido: 44 kB para o planeta inteiro no nível 0, contra
// 1.044 kB antes. Numa vista regional são 1,6 kB — e com a fonte de 10m, que é
// onze vezes mais detalhada do que a de 110m que o mapa usava em todo zoom.
//
// Uma fronteira é uma LINHA. A geometria certa para desenhar uma linha é uma
// linha, e todas as linhas de um tile cabem num único `LineSegments`: uma
// chamada de desenho por tile, contra milhares de malhas antes.
//
// -----------------------------------------------------------------------------
// A COR VIAJA NO VÉRTICE
// -----------------------------------------------------------------------------
// Costa, limite internacional e divisa estadual precisam de pesos visuais
// diferentes — senão o planeta vira uma teia cinza em que nada se destaca. Com
// um material por classe seriam três chamadas de desenho por tile; com a cor
// por vértice, continua sendo uma.
//
// A opacidade entra MULTIPLICADA na cor, e não no material. Sobre um fundo
// escuro o efeito é o mesmo, e é o que permite três pesos com um material só.
//
// -----------------------------------------------------------------------------
// A ESPESSURA DA LINHA NÃO É AJUSTÁVEL
// -----------------------------------------------------------------------------
// `linewidth` do `LineBasicMaterial` é ignorado por praticamente todo WebGL:
// a especificação permite implementar só a espessura 1, e é o que os drivers
// fazem. Desenhar linha grossa exige gerar geometria de faixa, com junções e
// pontas, e isso multiplicaria por seis a contagem de vértices para um ganho
// que este mapa não pede. A hierarquia aqui é feita com COR, não com peso.
// -----------------------------------------------------------------------------

import * as THREE from "three";
import { planoDeTiles, tilesEm, type Tile, type FonteDeTiles } from "./tiles.ts";
import type { JanelaVista } from "./calota.ts";
import { ORDEM } from "./ordemDesenho.ts";
import { raioComprimido } from "./globo/cascas.ts";
import { buscarFronteiras, COSTA, PAIS, ESTADO, type Fronteiras } from "./fronteirasBin.ts";

/**
 * Peso de cada classe: [r, g, b] já multiplicado pela opacidade.
 *
 * A costa é a feição mais forte porque é a que orienta — é ela que diz onde se
 * está. O limite internacional vem logo atrás, e a divisa estadual fica no
 * limite do perceptível de propósito: ela existe para responder "qual estado",
 * não para competir com o litoral.
 */
const PESO: Record<number, [number, number, number]> = {
  [COSTA]: [0.86, 0.92, 1.0],
  [PAIS]: [0.72, 0.76, 0.82],
  [ESTADO]: [0.34, 0.40, 0.50],
};

interface ItemTile {
  z: number;
  linha: THREE.LineSegments | null;
  /**
   * O tile DECODIFICADO fica guardado.
   *
   * Antes ele era jogado fora depois de virar geometria, e isso bastava
   * enquanto a fronteira morava num raio fixo. Com a malha 3D no ar ela precisa
   * SUBIR junto — e subir significa recalcular cada vértice a partir das
   * coordenadas originais. Sem elas, a única saída seria baixar o tile de novo
   * a cada arrasto do controle de relevo.
   *
   * O custo é pequeno: são segmentos de linha, não texturas.
   */
  fr: Fronteiras | null;
  vivo: boolean;
  /**
   * O tile terminou de carregar?
   *
   * NÃO é o mesmo que ter geometria: um tile de oceano aberto chega vazio e
   * fica sem `linha`, e ainda assim está pronto. Confundir os dois faria a
   * troca de nível nunca acontecer sobre o Pacífico — a maior parte do
   * planeta — porque um tile sem linha jamais ficaria "carregado".
   */
  pronto: boolean;
}

export interface OpcoesFronteiras {
  raio: number;
  /** quantos tiles ficam vivos ao mesmo tempo */
  tetoVivos?: number;
  /**
   * O MAPA PLANO usa a mesma pirâmide. (26/09/2026)
   *
   * Ele desenhava UMA coleção de países de 110m, baixada uma vez, simplificada
   * a 0,05° -- sem estados e sem nível nenhum. Perto do chão a linha passava
   * quilômetros fora da costa da imagem de 10 m, ou nem aparecia na vista: o
   * relato "as boundaries não renderizam no mapa 2d". Com `plano`, os tiles
   * são os mesmos do globo, projetados em graus (x = lng, y = lat), repetidos
   * nas cópias do mundo do mapa.
   */
  plano?: { copias: readonly number[]; z: number; ordem: number };
  /**
   * OUTRAS LINHAS NA MESMA PIRÂMIDE: as estradas do OpenStreetMap. (27/09/2026)
   *
   * O formato binário é o mesmo (server/estradas.js escreve com o empacotador
   * das fronteiras), então só mudam de onde vem o tile, o peso de cada classe,
   * até que nível a fonte vai e a partir de que nível vale mostrar.
   */
  url?: (t: Tile) => string;
  peso?: Record<number, [number, number, number]>;
  fonte?: FonteDeTiles;
  /** abaixo deste nível a camada não pede nem desenha nada */
  nivelMin?: number;
  /** o nível 0 como piso sempre carregado (fronteiras: sim; estradas: não) */
  piso?: boolean;
  /** raio relativo da linha no globo, por nível do tile; padrão 1,0025 (ver paraCena e globo/cascas.ts) */
  elevacao?: number | ((z: number) => number);
  /** renderOrder base no globo; padrão ORDEM.FRONTEIRAS */
  ordem?: number;
}

export class FronteirasGlobo {
  private grupo = new THREE.Group();
  private tiles = new Map<string, ItemTile>();
  private material: THREE.LineBasicMaterial;
  private raio: number;
  private tetoVivos: number;
  private nivelAtual = -1;
  /**
   * A altura do relevo naquele ponto, em fração do raio. `null` = sem relevo.
   *
   * Vem de fora porque quem sabe do campo é a malha, e a fronteira não tem — e
   * não deve ter — nenhuma noção de campo escalar. Ela só sabe que existe uma
   * função que diz o quanto o chão subiu ali.
   */
  private relevo: ((lat: number, lng: number) => number) | null = null;
  /**
   * O nível que está NA TELA — que não é o mesmo que o nível pedido.
   *
   * Só um nível desenha por vez. Ver `aplicarVisibilidade`.
   */
  private nivelVisivel = -1;
  /** os tiles do nível pedido na última atualização, para reavaliar a troca */
  private pedidoAtual: Tile[] = [];
  private descartada = false;
  private avisoFn: ((msg: string | null) => void) | null = null;
  private falhas = 0;
  // Campo comum, e não parâmetro-propriedade do construtor: `private cena:` na
  // assinatura é açúcar do TypeScript que o modo "strip-only" do Node recusa, e
  // com ele este arquivo não poderia ser carregado por um teste.
  private cena: THREE.Scene;
  private plano: OpcoesFronteiras['plano'] | null;
  private opc: OpcoesFronteiras;
  /** A compressão das cascas perto do chão (globo/cascas.ts): base e fator atuais. */
  private compressao = { eBase: 1, k: 1 };
  /** Classes de linha escondidas pelo painel de referências (src/referencias.ts). */
  private ocultas = new Set<number>();

  /** o material, exposto para o teste conferir a política de profundidade */
  get materialDaLinha(): THREE.LineBasicMaterial { return this.material; }

  constructor(cena: THREE.Scene, opc: OpcoesFronteiras) {
    this.cena = cena;
    this.raio = opc.raio;
    this.tetoVivos = opc.tetoVivos ?? 90;
    this.plano = opc.plano ?? null;
    this.opc = opc;

    this.material = new THREE.LineBasicMaterial({
      vertexColors: true,
      transparent: true,

      // -----------------------------------------------------------------
      // O TESTE DE PROFUNDIDADE FICA LIGADO, E ELE É O QUE ESCONDE O OUTRO
      // LADO DO PLANETA.
      // -----------------------------------------------------------------
      // A primeira versão desligava, copiando as camadas de imagem — e nelas
      // desligar é certo, porque são cascas a milésimos de raio umas das
      // outras e o teste ali produz cintilação em vez de sobreposição.
      //
      // A fronteira não é esse caso. Ela é geometria SOLTA no espaço, e sem
      // teste de profundidade o traço da Austrália e do Sudeste Asiático
      // aparecia desenhado por cima do Pacífico — as linhas da face oculta
      // atravessando a esfera inteira. Nada nas camadas de imagem sofria
      // disso porque cada setor delas é uma face única voltada para fora, e
      // o descarte de face traseira já resolve.
      //
      // Com o teste ligado, o buffer de profundidade da própria esfera do
      // globo faz o trabalho: a linha do lado de cá está a 0,25% de raio
      // FORA da superfície e passa; a do lado de lá está atrás dela e é
      // descartada. Não há cintilação porque 0,25% de raio não é coplanar —
      // são 25 unidades de cena num globo de raio 100, com o buffer de
      // profundidade logarítmico que `tuneRenderer` já liga.
      // No mapa plano não há face oculta, e as camadas raster de lá desenham
      // sem teste de profundidade: quem ordena é renderOrder.
      depthTest: !opc.plano,

      // A ESCRITA continua desligada: material transparente que escreve
      // profundidade recorta o que vem depois dele na ordem de desenho, e
      // depois da fronteira vêm as isóbaras, as correntes e o vento.
      depthWrite: false,
    });

    this.grupo.renderOrder = 0;
    this.cena.add(this.grupo);
  }

  onAviso(fn: (msg: string | null) => void) { this.avisoFn = fn; }

  definirVisivel(on: boolean) { this.grupo.visible = on; }

  get vivos(): number { return this.tiles.size; }

  /**
   * O nível que está NA TELA — e não o que a câmera pediu.
   *
   * A diferença importa enquanto o nível novo carrega: durante esse intervalo
   * a câmera já pediu o fino e quem desenha ainda é o anterior. Anunciar o
   * pedido faria a barra de estado afirmar um detalhe que ainda não está lá.
   */
  get nivel(): number { return this.nivelVisivel; }
  /** o nível que a câmera pediu na última atualização */
  get nivelPedido(): number { return this.nivelAtual; }

  /**
   * Repõe os tiles para a câmera atual.
   *
   * Mesma política da pirâmide de imagem, e pelo mesmo motivo: o nível 0 fica
   * sempre carregado — são dois tiles e eles são o piso, sem eles cada troca de
   * zoom abriria um planeta sem contorno — e o nível anterior sobrevive até o
   * novo estar completo.
   */
  atualizar(vista: JanelaVista, larguraPx: number, dpr: number) {
    if (this.descartada) return;

    const { z, lista } = planoDeTiles(
      vista.lngOeste, vista.latSul, vista.lngLeste, vista.latNorte,
      vista.larguraGraus, larguraPx, dpr, this.opc.fonte,
    );
    // Longe demais para esta camada: nada pedido, nada na tela.
    if (z < (this.opc.nivelMin ?? 0)) {
      this.pedidoAtual = []; this.nivelAtual = z; this.nivelVisivel = -1;
      for (const chave of [...this.tiles.keys()]) this.descartar(chave);
      return;
    }

    // O NÍVEL 0 CONTINUA CARREGADO, mas não mais VISÍVEL o tempo todo.
    //
    // São dois tiles e 44 kB, e eles cobrem o planeta inteiro — é o piso que
    // garante que a primeira pintura tenha contorno. O que mudou é que ele
    // deixou de ser desenhado por cima dos níveis finos. Ver
    // `aplicarVisibilidade`.
    const piso = this.opc.piso === false ? [] : tilesEm(-180, -90, 180, 90, 0);
    const querido = new Set(lista.map((t) => t.chave));
    this.pedidoAtual = lista;

    for (const t of [...piso, ...lista]) {
      if (!this.tiles.has(t.chave)) void this.pedir(t);
    }

    this.reavaliarNivel(z);

    // Mantém o nível 0, o nível pedido e o nível que está na tela — este
    // último porque ele é o que segura a imagem enquanto o novo não fecha.
    const guardar = new Set([0, z, this.nivelVisivel]);
    for (const [chave, item] of this.tiles) {
      if (querido.has(chave) || item.z === 0) continue;
      if (guardar.has(item.z) && item.z !== z) continue;
      this.descartar(chave);
    }

    if (this.tiles.size > this.tetoVivos) {
      const sobrando = [...this.tiles.entries()]
        .filter(([c, i]) => i.z !== 0 && i.z !== z && i.z !== this.nivelVisivel && !querido.has(c))
        .sort((a, b) => a[1].z - b[1].z);
      for (const [chave] of sobrando) {
        if (this.tiles.size <= this.tetoVivos) break;
        this.descartar(chave);
      }
    }

    this.nivelAtual = z;
  }

  /**
   * UM NÍVEL POR VEZ — e é isto que corrige a linha dupla.
   *
   * A pirâmide de IMAGEM mantém o nível 0 sempre desenhado como piso, e ali
   * está certo: um tile opaco de nível fino COBRE o grosso, então nunca se vê
   * os dois. Copiei essa política para as fronteiras, e para linha ela é
   * errada — uma linha não cobre nada. O traço de 110m e o de 10m apareciam os
   * DOIS, deslocados em vários quilômetros um do outro, e a costa ficava com
   * contorno duplo em todo zoom fechado.
   *
   * A regra certa é de substituição, não de empilhamento: desenha o nível mais
   * fino cujos tiles da vista JÁ CHEGARAM TODOS, e só ele.
   *
   * A troca é atômica de propósito. Desenhar o nível novo parcial junto com o
   * antigo produziria a mesma linha dupla, só que passageira — e trocar tile a
   * tile faria a costa mudar de espessura em pedaços enquanto carrega. Um
   * pequeno atraso na troca é melhor que qualquer uma das duas.
   */
  private reavaliarNivel(z: number) {
    let completo = this.pedidoAtual.length > 0;
    for (const t of this.pedidoAtual) {
      const item = this.tiles.get(t.chave);
      if (!item || !item.pronto) { completo = false; break; }
    }

    if (completo) this.nivelVisivel = z;
    // Primeira pintura: nada fechou ainda, e o piso é o que existe.
    else if (this.nivelVisivel < 0 && this.opc.piso !== false) this.nivelVisivel = 0;

    this.aplicarVisibilidade();
  }

  private aplicarVisibilidade() {
    for (const item of this.tiles.values()) {
      if (item.linha) item.linha.visible = item.z === this.nivelVisivel;
    }
  }

  private async pedir(t: Tile) {
    const item: ItemTile = { z: t.z, linha: null, fr: null, vivo: true, pronto: false };
    this.tiles.set(t.chave, item);

    try {
      const fr = await buscarFronteiras(this.opc.url ? this.opc.url(t) : `/api/fronteiras/${t.z}/${t.y}/${t.x}`);
      item.fr = fr;
      // Três razões para descartar o que acabou de chegar, e todas acontecem:
      // a camada morreu, o tile foi despejado enquanto baixava, ou ele foi
      // pedido de novo e este é o pedido velho.
      if (this.descartada || !item.vivo || this.tiles.get(t.chave) !== item) return;

      if (this.plano) { this.montarPlano(t, item, fr); return; }
      this.montarGlobo(t.z, item, fr);
      item.pronto = true;

      this.falhas = 0;
      this.avisoFn?.(null);
      // A troca de nível é reavaliada AQUI, e não só no movimento de câmera:
      // sem isto, o último tile a chegar não dispararia a troca e o mapa
      // ficaria no nível grosso até o próximo arrasto.
      this.reavaliarNivel(this.nivelAtual);
    } catch (e) {
      // Tile que não veio sai da lista para a próxima passada tentar de novo,
      // em vez de deixar um vazio permanente.
      if (this.tiles.get(t.chave) === item) this.tiles.delete(t.chave);
      this.falhas++;
      if (this.falhas === 4) {
        const msg = e instanceof Error ? e.message : String(e);
        this.avisoFn?.(`fronteiras indisponíveis (${msg})`);
      }
    }
  }

  /**
   * A geometria do tile no globo. Separada de `pedir` para poder ser REFEITA
   * sem rede: quando uma classe é escondida (definirClassesOcultas) ou o
   * relevo muda (definirRelevo). Tile sem segmento visível fica sem linha --
   * e continua PRONTO: carregado não é o mesmo que ter o que desenhar.
   */
  private montarGlobo(z: number, item: ItemTile, fr: Fronteiras) {
    let segmentos = 0;
    for (let i = 0; i < fr.linhas; i++) {
      if (!this.ocultas.has(fr.classes[i])) segmentos += Math.max(0, fr.comprimentos[i] - 1);
    }
    if (segmentos === 0) return;

    const pos = new Float32Array(segmentos * 6);
    const cor = new Float32Array(segmentos * 6);
    const p = new THREE.Vector3();

    let lido = 0, escrito = 0;
    for (let i = 0; i < fr.linhas; i++) {
      const n = fr.comprimentos[i];
      if (this.ocultas.has(fr.classes[i])) { lido += n; continue; }
      const [cr, cg, cb] = (this.opc.peso ?? PESO)[fr.classes[i]] ?? PESO[PAIS];
      for (let k = 0; k < n - 1; k++) {
        const a = (lido + k) * 2;
        this.paraCena(fr.coordenadas[a + 1], fr.coordenadas[a], p, z);
        pos[escrito] = p.x; pos[escrito + 1] = p.y; pos[escrito + 2] = p.z;
        this.paraCena(fr.coordenadas[a + 3], fr.coordenadas[a + 2], p, z);
        pos[escrito + 3] = p.x; pos[escrito + 4] = p.y; pos[escrito + 5] = p.z;
        cor[escrito] = cr; cor[escrito + 1] = cg; cor[escrito + 2] = cb;
        cor[escrito + 3] = cr; cor[escrito + 4] = cg; cor[escrito + 5] = cb;
        escrito += 6;
      }
      lido += n;
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.BufferAttribute(pos, 3));
    geo.setAttribute("color", new THREE.BufferAttribute(cor, 3));
    geo.computeBoundingSphere();

    const linha = new THREE.LineSegments(geo, this.material);
    // Nível mais fino desenha por cima do mais grosso, como nos tiles de
    // imagem: com o teste de profundidade desligado, a ordem é a única coisa
    // que decide quem fica na frente.
    linha.renderOrder = (this.opc.ordem ?? ORDEM.FRONTEIRAS) + z * 0.01;
    linha.frustumCulled = false;
    // O nível fica no objeto: é por ele que `aplicarVisibilidade` decide, e
    // é por ele que o teste consegue perguntar o que está na tela.
    linha.userData.z = z;
    // Nasce invisível: quem decide o que aparece é `aplicarVisibilidade`,
    // e um tile que se mostra sozinho ao chegar é exatamente a linha dupla
    // que esta camada acabou de deixar de ter.
    linha.visible = false;
    item.linha = linha;
    this.aplicarCompressao(item);
    this.grupo.add(linha);
  }

  /**
   * ESCONDE CLASSES DE LINHA (costa, país, estado; ou as classes de via).
   * Ver src/referencias.ts. Refaz a geometria dos tiles que já chegaram, sem
   * rede -- o dado (fr) fica guardado justamente para isto.
   */
  definirClassesOcultas(ocultas: Set<number>) {
    const iguais = ocultas.size === this.ocultas.size && [...ocultas].every((c) => this.ocultas.has(c));
    if (iguais) return;
    this.ocultas = new Set(ocultas);
    for (const item of this.tiles.values()) this.refazer(item);
    this.aplicarVisibilidade();
  }

  /** Joga fora a geometria do tile e a monta de novo a partir de `fr`. */
  private refazer(item: ItemTile) {
    if (!item.fr) return;
    if (item.linha) {
      this.grupo.remove(item.linha);
      item.linha.geometry.dispose();
      item.linha = null;
    }
    if (this.plano) this.montarPlano({ z: item.z } as Tile, item, item.fr);
    else this.montarGlobo(item.z, item, item.fr);
  }

  /** A geometria do tile no mapa plano: graus, uma vez por cópia do mundo. */
  private montarPlano(t: Tile, item: ItemTile, fr: Fronteiras) {
    const pl = this.plano!;
    const pos: number[] = [], cor: number[] = [];
    let lido = 0;
    for (let i = 0; i < fr.linhas; i++) {
      const n = fr.comprimentos[i];
      if (this.ocultas.has(fr.classes[i])) { lido += n; continue; }
      const [cr, cg, cb] = (this.opc.peso ?? PESO)[fr.classes[i]] ?? PESO[PAIS];
      for (let k = 0; k < n - 1; k++) {
        const a = (lido + k) * 2;
        const lng1 = fr.coordenadas[a], lat1 = fr.coordenadas[a + 1];
        const lng2 = fr.coordenadas[a + 2], lat2 = fr.coordenadas[a + 3];
        // Salto de mais de meio mundo é a linha voltando pela emenda.
        if (Math.abs(lng2 - lng1) > 180) continue;
        for (const dx of pl.copias) {
          pos.push(lng1 + dx, lat1, pl.z, lng2 + dx, lat2, pl.z);
          cor.push(cr, cg, cb, cr, cg, cb);
        }
      }
      lido += n;
    }
    item.pronto = true;
    if (pos.length) {
      const geo = new THREE.BufferGeometry();
      geo.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
      geo.setAttribute("color", new THREE.Float32BufferAttribute(cor, 3));
      const linha = new THREE.LineSegments(geo, this.material);
      linha.renderOrder = pl.ordem + t.z * 0.001;
      linha.frustumCulled = false;
      linha.userData.z = t.z;
      linha.visible = false;
      item.linha = linha;
      this.grupo.add(linha);
    }
    this.falhas = 0;
    this.avisoFn?.(null);
    this.reavaliarNivel(this.nivelAtual);
  }

  /**
   * APROXIMA AS LINHAS DA IMAGEM QUANDO A CÂMERA DESCE. (15/10/2026)
   *
   * Ver fatorDeCasca em globo/cascas.ts: a casca fixa de 765 m deslocava a
   * costa desenhada em até 2,9 vezes a distância ao centro da tela, no chão
   * da câmera. Uma escala radial por tile -- barata, e o dado (fr) não é
   * tocado; o tile que chega depois já nasce na escala vigente.
   */
  comprimir(eBase: number, k: number) {
    if (this.plano) return;
    const c = this.compressao;
    if (Math.abs(eBase - c.eBase) < 1e-9 && Math.abs(k - c.k) < 1e-4) return;
    this.compressao = { eBase, k };
    for (const item of this.tiles.values()) this.aplicarCompressao(item);
  }

  private aplicarCompressao(item: ItemTile) {
    if (!item.linha) return;
    const e0 = this.elevacaoDoNivel(item.z);
    item.linha.scale.setScalar(raioComprimido(e0, this.compressao.eBase, this.compressao.k) / e0);
  }

  private elevacaoDoNivel(z: number): number {
    const e = this.opc.elevacao;
    return typeof e === 'function' ? e(z) : e ?? 1.0025;
  }

  /**
   * lat/lng → posição na cena, na convenção do globe.gl.
   *
   * Precisa bater com `getCoords` do globe.gl, senão a fronteira fica girada em
   * relação aos continentes — o mesmo cuidado de `src/malha/malha3d.ts` e de
   * `src/piramideGlobo.ts`, conferido em `test/malha-geometria.mjs`.
   *
   * O raio sobe 0,25% para a linha ficar ACIMA da imagem. Menos que isso e a
   * fronteira desaparece dentro da textura em algumas placas; mais e ela
   * descola visivelmente do relevo no limbo do globo.
   */
  private paraCena(lat: number, lng: number, alvo: THREE.Vector3, z = 0) {
    const la = (lat * Math.PI) / 180;
    const lo = (lng * Math.PI) / 180;
    // A FRONTEIRA ACOMPANHA O RELEVO. Com a malha 3D levantada e opaca, uma
    // linha no raio da esfera fica enterrada e a referência geográfica some
    // justamente no modo em que ela é mais necessária — a superfície de
    // análise não tem costa nem divisa desenhada.
    //
    // A folga de 0,25% continua valendo POR CIMA da altura do relevo: ela é o
    // que impede a linha de rasar a superfície e sumir por profundidade em
    // algumas placas.
    const h = this.relevo ? this.relevo(lat, lng) : 0;
    const r = this.raio * (1 + h) * this.elevacaoDoNivel(z);
    const c = Math.cos(la);
    alvo.set(r * c * Math.sin(lo), r * Math.sin(la), r * c * Math.cos(lo));
  }

  /**
   * Liga (ou desliga) o acompanhamento do relevo e reposiciona o que já existe.
   *
   * Reposicionar e não reconstruir: o índice, as cores e a divisão em tiles não
   * mudam — só as posições. E os tiles já carregados não voltam à rede, que é
   * a razão de `fr` ficar guardado.
   */
  definirRelevo(fn: ((lat: number, lng: number) => number) | null) {
    if (this.plano) return;   // no mapa plano não há relevo para acompanhar
    this.relevo = fn;
    for (const item of this.tiles.values()) this.reposicionar(item);
  }

  private reposicionar(item: ItemTile) {
    // Refazer, e não mexer nas posições: com classes escondidas a geometria
    // não tem mais um segmento por segmento do dado, e o índice não bate.
    this.refazer(item);
    this.aplicarVisibilidade();
  }

  private descartar(chave: string) {
    const item = this.tiles.get(chave);
    if (!item) return;
    item.vivo = false;
    if (item.linha) {
      this.grupo.remove(item.linha);
      item.linha.geometry.dispose();
    }
    this.tiles.delete(chave);
  }

  dispose() {
    this.descartada = true;
    for (const chave of [...this.tiles.keys()]) this.descartar(chave);
    this.material.dispose();
    this.cena.remove(this.grupo);
  }
}
