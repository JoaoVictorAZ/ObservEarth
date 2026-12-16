// src/globe.ts
// -----------------------------------------------------------------------------
// Motor visual 3D do globo (Three.js / globe.gl integration).
// -----------------------------------------------------------------------------

import { alvoDaRoda, deltaEmPixels, passoDoZoom, puxarParaOCursor } from "./globo/zoomSuave";
import { TEXTURAS_DA_TERRA } from "./texturasDaTerra";
import { CASCA, elevacaoDaBase, elevacaoDeLinha, fatorDeCasca, alturaDoRotulo } from "./globo/cascas";
import { ouvinteCom } from "./ouvintes";
import { FONTE_CAMPO, lerUrlDeCampo, chaveDoCampo, urlDoTileDeCampo } from "./campoTiles";
import {
  REFERENCIAS_PADRAO, fronteirasOcultas, viasOcultas, areasOcultas, rotuloOculto,
  type EstadoDeReferencias,
} from "./referencias";
import { urlDasEstradas, PESO_ESTRADAS, FONTE_ESTRADAS, NIVEL_MIN_ESTRADAS } from "./estradas";
import Globe from "globe.gl";
import { telaDaSuperficie, contarEmprestimo } from "./render/contextos.ts";
import * as THREE from "three";
import { WindGPU } from "./windGPU";
import { type Janela } from "./projecao.ts";
import { fatorDeResolucao } from "./globo/vento.ts";
import { PerfMonitor, TIERS, type QualityTier, type FrameStats } from "./perf";
import { EstadoAnimacao } from "./pausa";
import { PiramideGlobo } from "./piramideGlobo";
import { BASE_FONTE, BASE_TETO_VIVOS, urlDaBase, pedirNormal, NIVEL_MINIMO_DA_NORMAL } from "./mapaBase";
import { MarcadoresDoGlobo } from "./globo/marcadores.ts";
import { marcadorDeSismo, marcadorDeFoco, marcadorDeAr, marcadorDeCiclone, marcadorDeEstacao,
  marcadorDeHospital, type Marcador } from "./marcadores/glifos";
import { FronteirasGlobo } from "./fronteiras";
import { AreasGlobo } from "./areasGlobo";
import { calotaVisivel, type JanelaVista } from "./calota";
import { janelaDeSimulacao, MUNDO_INTEIRO } from "./globo/janelaVento.ts";

/**
 * A JANELA DE SIMULACAO DO VENTO ESTA DESLIGADA NO GLOBO. (23/09/2026)
 *
 * Ela existe para devolver resolucao ao rastro no zoom proximo, e no MAPA
 * PLANO faz exatamente isso, sem efeito colateral: la a vista e um retangulo,
 * a janela e o mesmo retangulo, e a textura cobre um plano.
 *
 * Na esfera ela produziu quatro regressoes visuais distintas, relatadas em
 * capturas no mesmo dia:
 *
 *   1. metade do planeta sem vento, porque o criterio de troca era o do plano;
 *   2. reticulado regular de particulas paradas, porque a janela encolhe o
 *      passo da particula ate abaixo do representavel;
 *   3. blocos retangulares piscando ao arrastar, porque cada troca apagava o
 *      rastro acumulado;
 *   4. uma camada tingida transbordando o disco do planeta.
 *
 * As tres primeiras tem conserto e estao consertadas. A quarta nao foi
 * reproduzida aqui, e esse e o ponto: TRES rodadas de conserto sem conseguir
 * olhar o resultado ja foram duas a mais do que se justifica. O comportamento
 * conhecido-bom -- rastro do mundo inteiro, sempre -- volta a valer, e a
 * decisao inteira continua testada em globo/janelaVento.ts para quando alguem
 * puder verificar no navegador.
 *
 * Para reexaminar: trocar para `true`, abrir o globo, aproximar ate ~0,3 raio
 * e arrastar. O que se espera e nitidez maior no rastro e nenhum bloco.
 */
const JANELA_NO_GLOBO = false;
import { ORDEM, ordemDoMapaBase } from "./ordemDesenho";
import { MalhaEscalar, type Escala as EscalaMalha } from "./malha/malha3d";
import { materialTerra, materialDoTileDeBase,
  texelDaNoiteEmPixels, fatorDeLuzes, TEXELS_DO_HALO } from "./globo/terra.ts";
import { vetorSolar } from "./globo/sol.ts";
import { criarAtmosfera, ALTURA as ALTURA_DA_ATMOSFERA, type Atmosfera } from "./globo/atmosfera.ts";
import { planoDeCorte } from "./globo/profundidade.ts";
import { alvoDaOrbita, empurrarParaFora, geoDoAlvo, pisoAbsoluto, limitesDeDolly } from "./globo/camera.ts";
import {
  intersecaoComEsfera, quaternioEntre, eixoEAngulo, deEixoEAngulo, TAU_INERCIA_S,
  ALTITUDE_DO_ARRASTO_NO_CHAO, ROTACAO_LOCAL,
} from "./globo/arrastoDoChao.ts";
import { marcadoresDaVista } from "./marcadores/agrupamento.ts";
import { criarVoo, deveAnimar, fadeDoVento, PARTIDA, CHEGADA, type Voo } from "./globo/entrada.ts";
import { intersectarRelevo } from "./malha/picking.ts";
import type { CampoEscalar } from "./malha/campo";
import type { PontoCritico } from "./malha/extremos";

// Locais, e não do unpkg: ver src/texturasDaTerra.ts.
const TEX = TEXTURAS_DA_TERRA;

// Os tipos de dado moram em `./tipos` desde que o motor 2D nasceu — assim o
// mapa plano não precisa importar globe.gl só para saber o que é um WindGrid.
// A reexportação mantém funcionando tudo que já importava daqui.
import type {
  Quake, WindGrid, PlaceLabel, LabelSets, IsobarSet, Fire,
} from "./tipos";
export type { Quake, WindGrid, PlaceLabel, LabelSets, IsobarSet, Fire };

/** rotulo pronto para o DOM: `tier` escolhe o estilo em index.css */
type LabelDatum = PlaceLabel & {
  tier: "country" | "country-dim" | "state" | "state-dim" | "city" | "area";
  alt: number;
  /** opacidade por centralidade: 1 no centro da vista, ~0,3 na borda do foco */
  op: number;
};

/**
 * NIVEIS DE ZOOM
 */
const LOD = {
  regional: 1.15,
  local: 0.45,
} as const;



function llToVec3(lat: number, lng: number, r: number) {
  const la = (lat * Math.PI) / 180;
  const lo = (lng * Math.PI) / 180;
  const c = Math.cos(la);
  return new THREE.Vector3(r * c * Math.sin(lo), r * Math.sin(la), r * c * Math.cos(lo));
}


/**
 * FOCOS DE CALOR
 *
 * A rampa de brasa saiu daqui: ela agora é `BRASA` em
 * `src/marcadores/glifos.ts`, com a escala logarítmica, o tamanho e a legenda
 * juntos -- e valendo igual no globo e no mapa plano.
 */

const FIRE = {
  // O TETO DE ANÉIS saiu em 23/09/2026: cada foco virou um glifo animado (um
  // sprite, desenhado por distância), e não há mais malha de anel para limitar.
  // O que sobrou é o orçamento por altitude, que é o que impede a região
  // aproximada de ficar vazia -- ver `selectFires` e test/fires.mjs.
  budget: { planetary: 600, regional: 1800, local: 4000 },
  norm: (frp: number) => Math.min(1, Math.log10(1 + Math.max(0, frp)) / 3.2),
};

/** interpola a rampa de brasa; devolve [r,g,b] em 0..255 */
// A rampa de brasa e o rótulo do foco moram agora em `src/marcadores/glifos.ts`:
// uma tabela só para o globo, o mapa plano e a legenda.

/** anel pulsante. `rgb` ausente = laranja padrão dos sismos */
interface RingDatum {
  lat: number; lng: number;
  maxR: number; speed: number; period: number; strength: number;
  /** altura sobre a esfera: acompanha o relevo quando a malha 3D está no ar */
  alt: number;
  rgb?: string;
}

// ---------------------------------------------------------------- imagery
const IMG_VERT = /* glsl */ `
  varying vec3 vPos;
  varying vec3 vN;
  void main() {
    vPos = normalize(position);
    vN = normalize(normalMatrix * normal);
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const IMG_FRAG = /* glsl */ `
  precision highp float;
  uniform sampler2D uMap;
  uniform float uOpacity;
  uniform float uFade;
  varying vec3 vPos;
  varying vec3 vN;
  const float PI = 3.14159265359;

  void main() {
    float lat = asin(clamp(vPos.y, -1.0, 1.0));
    float lng = atan(vPos.x, vPos.z);
    vec2 uv = vec2(lng / (2.0 * PI) + 0.5, 0.5 - lat / PI);

    vec4 c = texture2D(uMap, uv);
    if (c.a < 0.05) discard;

    vec3 col = c.rgb;
    float rim = pow(1.0 - abs(vN.z), 3.0);
    col += vec3(0.08, 0.12, 0.18) * rim * 0.35;

    // saida: direta -- a amostra vem da textura de satelite e sai quase como entrou.
    // Este arquivo nao usa sRGBparaLinear: nada aqui foi para o espaco linear,
    // entao nao ha conversao a desfazer. A imagem aparece como o PNG da NASA,
    // que e' o comportamento certo para observacao. Ver test/cor-saida.mjs.
    gl_FragColor = vec4(col, c.a * uOpacity * uFade);
  }
`;

const WIND_FRAG = /* glsl */ `
  precision highp float;
  uniform sampler2D uMap;
  uniform float uOpacity;
  // A JANELA DE SIMULACAO em UV global: x0, y0, largura, altura. O mundo
  // inteiro e (0,0,1,1) e entao esta conta nao muda nada. Ver janelaDaCalota
  // em src/projecao.ts, e setJanela em src/windGPU.ts.
  uniform vec4 uJanela;
  varying vec3 vPos;
  varying vec3 vN;
  const float PI = 3.14159265359;

  void main() {
    float lat = asin(clamp(vPos.y, -1.0, 1.0));
    float lng = atan(vPos.x, vPos.z);
    vec2 uv = vec2(lng / (2.0 * PI) + 0.5, 0.5 - lat / PI);

    // fract em x porque a janela atravessa o antimeridiano quando se olha o
    // Pacifico; em y nao, que ai nao ha volta -- o polo e o fim.
    vec2 uvj = vec2(fract(uv.x - uJanela.x) / uJanela.z, (uv.y - uJanela.y) / uJanela.w);
    if (uvj.x > 1.0 || uvj.y < 0.0 || uvj.y > 1.0) discard;

    vec4 c = texture2D(uMap, uvj);
    if (c.a < 0.015) discard;

    // vN.z ~ 1 de frente para a camera, ~ 0 no limbo
    float facing = abs(vN.z);
    float limb = smoothstep(0.16, 0.42, facing);
    if (limb <= 0.001) discard;

    // Perto dos polos a projecao equiretangular comprime longitude ao extremo e
    // o rastro vira leque. Reduzimos ali em vez de exibir o artefato.
    float polar = 1.0 - smoothstep(0.86, 0.985, abs(vPos.y));

    // saida: direta -- repassa o alvo de rastro do vento, que ja foi composto
    // no espaco de exibicao pelo DRAW_FRAG de windGPU.ts. Converter de novo
    // clarearia o rastro inteiro.
    gl_FragColor = vec4(c.rgb, c.a * uOpacity * limb * polar);
  }
`;

export class GlobeEngine {
  private g: any = null;
  private raf = 0;
  // (o tempo de quadro agora vive no loop; ver PerfMonitor)
  private onResize: (() => void) | null = null;
  private ro: ResizeObserver | null = null;
  private disposed = false;

  private time = new Date();
  private dayNight = true;

  // imagery
  // A PIRÂMIDE é a resolução que acompanha o zoom; ver src/piramideGlobo.ts.
  // A textura única continua existindo como PISO: ela cobre o planeta inteiro
  // de uma vez e segura a imagem enquanto os tiles do nível novo não chegam.
  //
  // Quem sabe qual camada está escolhida é a própria pirâmide. Havia uma cópia
  // do dia aqui (`imgDia`) só para uma guarda que deixou de existir quando as
  // fronteiras passaram a usar esta mesma atualização de câmera.
  private piramide: PiramideGlobo | null = null;
  /**
   * O CAMPO DO GFS EM TILES (src/campoTiles.ts, server/campoTiles.js): uma
   * pirâmide por campo, data e hora. Substitui a esfera de imagem única para
   * os campos -- ela afundava 1,9 km pela corda de cada segmento e não
   * acompanhava o zoom.
   */
  private piramideCampo: PiramideGlobo | null = null;
  private chaveCampo: string | null = null;
  // O MAPA DE BASE POR TILES: Sentinel-2 sem nuvens até ~10 m, com a luz do
  // globo. Nasce quando o material da superfície existe (os tiles emprestam
  // os uniformes dele). Ver server/index.js, /api/base.
  private mapaBase: PiramideGlobo | null = null;
  /** os marcadores de ocorrência, com glifo por fenômeno (src/marcadores) */
  private marcadores: MarcadoresDoGlobo | null = null;
  private rawCiclones: any[] = [];
  private imgMesh: THREE.Mesh | null = null;
  private imgMat: THREE.ShaderMaterial | null = null;
  private imgTex: THREE.Texture | null = null;
  private imgFade = 0;
  private imgToken = 0;

  // vento — agora inteiramente em GPU (ver src/windGPU.ts)
  private windGPU: WindGPU | null = null;
  // correntes oceânicas: sistema SEPARADO do vento (ver setCurrents)
  private currentGPU: WindGPU | null = null;
  private currentMesh: THREE.Mesh | null = null;
  private currentMat: THREE.ShaderMaterial | null = null;
  private currentGrid: WindGrid | null = null;
  private currentsOn = false;
  private windMesh: THREE.Mesh | null = null;
  private windMat: THREE.ShaderMaterial | null = null;
  private windGrid: WindGrid | null = null;
  private windOn = false;

  // isóbaras: uma única malha de segmentos para todas as curvas
  private isobarLines: THREE.LineSegments | null = null;
  private isobarData: IsobarSet | null = null;
  private isobarsOn = false;

  // malha 3D do campo escalar: a camada de análise (ver src/malha/malha3d.ts)
  private malha: MalhaEscalar | null = null;
  private malhaOn = false;

  private clickFn: ((lat: number, lng: number) => void) | null = null;

  // rotulos e fronteiras com nivel de detalhe
  private labelData: LabelSets | null = null;
  private labelRaf = 0;
  private viewKey = "";
  /** A janela de simulacao do vento em vigor. Mundo inteiro ate o zoom pedir. */
  private janelaVento: Janela = MUNDO_INTEIRO;
  /** Largura da vista em graus, para o vento saber ate onde tem o que dizer. */
  private larguraDaVista = 360;
  // vetores unitarios pre-calculados: sem isso cada atualizacao de camera
  // refazia seno e cosseno para milhares de rotulos
  private lblVec = new Map<PlaceLabel, [number, number, number]>();
  /**
   * As fronteiras deixaram de ser polígonos do three-globe.
   *
   * Eram 470 feições trianguladas e extrudadas para desenhar apenas o
   * contorno — as duas faces preenchidas eram pintadas de transparente. Agora
   * são linhas numa pirâmide de tiles, com resolução que acompanha o zoom.
   * Ver `src/fronteiras.ts`.
   */
  private fronteiras: FronteirasGlobo | null = null;
  /** as estradas do OpenStreetMap; ver src/estradas.ts */
  private estradas: FronteirasGlobo | null = null;
  /** a última janela pedida às pirâmides; só diagnóstico (window.obsVista) */
  private ultimaVista: { larguraGraus: number; larguraPx: number; dpr: number; aspecto: number } | null = null;
  /** as ÁREAS do OpenStreetMap: conservação, terra indígena, uso e cobertura */
  private areas: AreasGlobo | null = null;
  private areasOn = true;
  /** O que o painel de referências deixou na tela (src/referencias.ts). */
  private referencias: EstadoDeReferencias = REFERENCIAS_PADRAO;
  private noticeFn: ((msg: string | null) => void) | null = null;

  // desempenho
  readonly perf = new PerfMonitor();
  /** fração de partículas escolhida pelo usuário; sobrevive à troca de degrau */
  private densidadeVento = 1;
  /**
   * Dormir, acordar e ceder a GPU — em `./pausa`, com teste próprio.
   *
   * Eram três booleanos soltos aqui, e a ordem entre eles derrubou a aplicação
   * inteira com estouro de pilha: `resumeAnimation` do globe.gl reentra pelo
   * evento "change" do OrbitControls. O mesmo defeito existia em DOIS lugares
   * deste arquivo, escrito de duas formas diferentes.
   */
  private readonly anim = new EstadoAnimacao({
    retomar: () => this.g?.resumeAnimation?.(),
    pausar: () => this.g?.pauseAnimation?.(),
  });
  private interacting = false;
  private hoverFn: ((p: { lat: number; lng: number } | null) => void) | null = null;
  private hoverRaf = 0;
  private hoverXY: { x: number; y: number } | null = null;
  private baseDpr = 1;
  private statsFn: ((s: FrameStats) => void) | null = null;
  private rawFiresAll: Fire[] = [];
  /** o material da superfície; null enquanto as texturas não chegam */
  private terra: THREE.ShaderMaterial | null = null;
  private atmosfera: Atmosfera | null = null;
  /** o voo de abertura; null quando não há ou já acabou */
  private voo: Voo | null = null;
  /** o zoom da roda em curso: altitude-alvo e o ponto sob o cursor (ver src/globo/zoomSuave.ts) */
  private zoomRoda: { alvo: number; cursor: { lat: number; lng: number } | null } | null = null;
  /** O lugar em torno do qual a câmera gira. Nulo = refazer no próximo quadro. */
  private alvoAncorado: THREE.Vector3 | null = null;
  /**
   * Até quando a âncora é refeita a cada quadro (ms de performance.now). Um voo
   * do globe.gl translada a câmera em 900 ms; ancorar no primeiro quadro
   * deixava o alvo no lugar de PARTIDA, e a vista chegava olhando para trás.
   */
  private reancorarAte = 0;
  /** Abaixo de ALTITUDE_DO_ARRASTO_NO_CHAO o esquerdo pega o chão (globo/arrastoDoChao.ts). */
  private modoLocal = false;
  /** O arrasto do chão em curso: o ponto agarrado e a última velocidade angular. */
  private arrastoChao: { id: number; agarrado: THREE.Vector3; t: number; eixo: THREE.Vector3 | null; w: number } | null = null;
  /** A inércia depois de soltar: giro em torno do centro da Terra, em rad/s. */
  private inerciaChao: { eixo: THREE.Vector3; w: number; w0: number } | null = null;
  /** Ponteiros apertados agora: dois ou mais é pinça, e a pinça é dos controles. */
  private ponteirosAtivos = new Set<number>();
  /** Tudo o que existe; o que vai para a tela sai daqui por zoom. */
  private marcasBrutas: Marcador[] = [];
  /** todos os ouvintes deste motor; ver src/ouvintes.ts */
  private ouvintes = new AbortController();
  /** opacidade pedida pela interface, para o fade de entrada não sobrescrevê-la */
  private opacidadeVento = 1;
  /** com a malha 3D levantada, tudo que não é ela recua */
  private modoAnalise = false;

  // ------------------------------------------------------------- ciclo
  /** o elemento que hospeda a tela; o cartão do marcador vive nele */
  private palco: HTMLElement | null = null;

  mount(container: HTMLElement) {
    const ouvir = ouvinteCom(container, this.ouvintes.signal);
    this.palco = container;
    // O CANVAS É PERMANENTE, O RENDERER NÃO. (E6.1)
    //
    // A D1 apurou que `three-render-objects` constrói o próprio
    // `WebGLRenderer` e que `rendererConfig` são parâmetros de construção, e
    // não injeção. Continua verdade. Mas quem é dono do CONTEXTO é o canvas:
    // um canvas tem no máximo um, `getContext` repetido devolve o mesmo, e
    // `rendererConfig` é repassado inteiro ao construtor do renderer -- onde
    // `canvas` é uma opção aceita.
    //
    // Então o globe.gl constrói um renderer novo a cada montagem, o que é
    // barato, sobre um contexto que já existe. Conferido na biblioteca: o
    // `_destructor` chama `renderer.dispose()` e NÃO chama
    // `forceContextLoss()`, então o contexto sobrevive à desmontagem.
    //
    // Sem isto, alternar entre globo e mapa gastava um contexto por troca --
    // `GlobeViewport` constrói um motor novo a cada modo -- e o navegador nega
    // por volta do décimo sexto.
    contarEmprestimo('globo');
    this.g = (Globe as any)({ rendererConfig: { canvas: telaDaSuperficie('globo'), antialias: true } })(container)
      .globeImageUrl(TEX.day)
      .bumpImageUrl(TEX.bump)
      .backgroundImageUrl(TEX.stars)
      // O HALO DO THREE-GLOBE FICA DESLIGADO. Ele é cor única e opacidade
      // constante: igual no meio-dia, na meia-noite e em cima do terminador,
      // que é justamente onde a atmosfera é mais visível de verdade. O que
      // entra no lugar está em ./globo/atmosfera.ts.
      .showAtmosphere(false)
      .pointLat("lat").pointLng("lng").pointColor("color")
      .pointAltitude("alt").pointRadius("radius").pointLabel("label")
      .ringLat("lat").ringLng("lng").ringMaxRadius("maxR").ringAltitude("alt")
      .ringPropagationSpeed("speed").ringRepeatPeriod("period")
      // `d.rgb` deixa cada anel herdar a cor do que ele marca: brasa para foco
      // de calor, laranja padrão para sismo. Sem isso todo anel sairia laranja
      // e um foco branco-incandescente ganharia um halo de outra temperatura.
      .ringColor((d: RingDatum) => (t: number) =>
        `rgba(${d.rgb ?? "249,115,22"},${(1 - t) * d.strength})`)
;

    // O CLIQUE NÃO PODE SER O DO globe.gl.
    //
    // `onGlobeClick` intersecta a ESFERA — foi assim que ele nasceu, e é o
    // certo enquanto não há nada em cima dela. Com o relevo levantado ele
    // devolve a coordenada errada, e a correção de `geoNoPonto` não chegaria
    // ao clique se ele continuasse vindo de lá.
    //
    // O limiar de arrasto é o mesmo cuidado que o mapa plano já toma: sem ele,
    // todo giro do planeta terminaria abrindo a sonda num ponto que ninguém
    // escolheu.
    {
      let px = 0, py = 0, andou = 0, apertado = false;
      // SÓ O CANVAS CONTA COMO "O PLANETA".
      //
      // O cartão ancorado mora DENTRO do palco — precisa morar, porque a
      // posição que `projetar` devolve é relativa a este contêiner. Sem esta
      // guarda, clicar no botão "Análise completa" do cartão borbulharia até
      // aqui e sondaria o ponto que está por baixo dele. Os topônimos não dão
      // problema porque já são `pointer-events: none`.
      const noPlaneta = (e: Event) => e.target instanceof HTMLCanvasElement;

      ouvir("pointerdown", (e: PointerEvent) => {
        if (e.button !== 0 || !noPlaneta(e)) return;
        apertado = true; andou = 0; px = e.clientX; py = e.clientY;
      });
      ouvir("pointermove", (e: PointerEvent) => {
        if (!apertado) return;
        andou += Math.abs(e.clientX - px) + Math.abs(e.clientY - py);
        px = e.clientX; py = e.clientY;
      });
      ouvir("pointerup", (e: PointerEvent) => {
        if (!apertado) return;
        apertado = false;
        if (andou > 5) return;
        const p = this.geoNoPonto(container, e.clientX, e.clientY);
        if (p) this.clickFn?.(p.lat, p.lng);
      });
      ouvir("pointercancel", () => { apertado = false; });
    }

    // ---- ARRASTAR DE PERTO É PEGAR O CHÃO ---------------------------------
    //
    // Ver src/globo/arrastoDoChao.ts. De perto (modoLocal) o esquerdo dos
    // controles é PAN com o pan desligado -- ou seja, não faz nada -- e este
    // bloco é quem anda: o ponto do chão agarrado fica sob o cursor. O
    // direito, e Ctrl/Shift + esquerdo, giram e inclinam pelos controles.
    {
      const noPlaneta = (e: Event) => e.target instanceof HTMLCanvasElement;
      ouvir("pointerdown", (e: PointerEvent) => {
        // Primeiro dedo de um gesto novo: o que sobrou de um gesto anterior
        // (um pointerup perdido) não pode virar uma pinça fantasma.
        if (e.isPrimary) this.ponteirosAtivos.clear();
        this.ponteirosAtivos.add(e.pointerId);
        if (this.ponteirosAtivos.size > 1) { this.soltarChao(false); return; }
        if (!this.modoLocal || !noPlaneta(e)) return;
        if (e.pointerType === "mouse" && (e.button !== 0 || e.ctrlKey || e.shiftKey || e.metaKey || e.altKey)) return;
        const p = this.pontoDoChaoNaTela(container, e.clientX, e.clientY);
        if (!p) return;   // fora do disco: não há chão para pegar
        this.cancelarEntrada();
        this.zoomRoda = null;
        this.inerciaChao = null;
        this.arrastoChao = { id: e.pointerId, agarrado: p, t: performance.now(), eixo: null, w: 0 };
        this.interacting = true;
        this.wake();
      });
      ouvir("pointermove", (e: PointerEvent) => {
        const a = this.arrastoChao;
        if (!a || e.pointerId !== a.id) return;
        const p = this.pontoDoChaoNaTela(container, e.clientX, e.clientY);
        if (!p) return;   // cursor saiu do disco: espera ele voltar
        const q = quaternioEntre(p, a.agarrado);
        const { eixo, angulo } = eixoEAngulo(q);
        const agora = performance.now();
        const dt = Math.max(0.004, (agora - a.t) / 1000);
        a.t = agora;
        if (!(angulo > 0)) return;
        this.girarCamera(q);
        // Velocidade suavizada: um evento isolado mais rápido não pode virar
        // o arremesso inteiro na hora de soltar.
        a.eixo = new THREE.Vector3(eixo.x, eixo.y, eixo.z);
        a.w = a.w ? 0.5 * a.w + 0.5 * (angulo / dt) : angulo / dt;
      });
      const soltar = (e: PointerEvent) => {
        this.ponteirosAtivos.delete(e.pointerId);
        const a = this.arrastoChao;
        if (!a || e.pointerId !== a.id) return;
        // Só há arremesso se a mão ainda andava ao soltar (80 ms).
        this.soltarChao(performance.now() - a.t < 80);
      };
      ouvir("pointerup", soltar);
      ouvir("pointercancel", soltar);
    }

    // ---- COORDENADA SOB O PONTEIRO ----------------------------------------
    //
    // O globe.gl expõe clique e não expõe hover, então o raio é lançado à mão.
    // Contra uma ESFERA ANALÍTICA, e não contra a malha: a interseção
    // raio–esfera é uma equação de segundo grau, custa nanossegundos e não
    // depende da resolução da geometria — enquanto um raycast na malha
    // percorreria os milhares de triângulos do globo a cada movimento.
    //
    // Coalescido por quadro. O ponteiro dispara dezenas de eventos por
    // segundo e a régua só é redesenhada uma vez por quadro; processar todos
    // seria trabalho jogado fora.
    const geoNoPonteiro = () => {
      this.hoverRaf = 0;
      const xy = this.hoverXY;
      if (!xy || !this.hoverFn) return;
      const p = this.geoNoPonto(container, xy.x, xy.y);
      // FORA DO DISCO NÃO EXISTE COORDENADA. Manter a última faria a leitura
      // mostrar um valor de um lugar onde o cursor não está.
      this.hoverFn(p);
      container.style.cursor = p ? "crosshair" : "";
    };

    ouvir("pointermove", (e: PointerEvent) => {
      if (!this.hoverFn) return;
      // Sobre o cartão, a leitura contínua PARA em vez de reportar o ponto que
      // está escondido atrás dele. Um número que muda enquanto você lê o
      // cartão é pior que um número que espera.
      if (!(e.target instanceof HTMLCanvasElement)) { this.hoverFn(null); return; }
      this.hoverXY = { x: e.clientX, y: e.clientY };
      if (!this.hoverRaf) this.hoverRaf = requestAnimationFrame(geoNoPonteiro);
    });
    ouvir("pointerleave", () => {
      this.hoverXY = null;
      this.hoverFn?.(null);
      this.mostrarRotulo(null);
      container.style.cursor = "";
    });

    // O RÓTULO DO MARCADOR, que antes vinha do `pointLabel` do globe.gl.
    //
    // Trocar os pontos por glifos teria levado a informação junto: um mapa
    // bonito que não diz o que mostra é um retrocesso. O acerto é feito na
    // própria camada (`procurar`), com raio proporcional ao tamanho do
    // símbolo, e o cartão é um div sobre a tela -- sem dependência nova.
    ouvir("pointermove", (e: PointerEvent) => {
      if (!this.marcadores || !this.g || !(e.target instanceof HTMLCanvasElement)) { this.mostrarRotulo(null); return; }
      const r = (e.target as HTMLCanvasElement).getBoundingClientRect();
      const ndc = new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
      const cam = this.g.camera?.();
      if (!cam) return;
      const raio = new THREE.Raycaster();
      raio.setFromCamera(ndc, cam);
      const m = this.marcadores.procurar(raio);
      this.mostrarRotulo(m ? { texto: m.rotulo, x: e.clientX - r.left, y: e.clientY - r.top } : null);
    });

    // ---- AFORDÂNCIA E SEGUNDO VERBO ---------------------------------------
    //
    // O globo tinha UM verbo: clicar. Nada na tela dizia que ele era clicável,
    // e não havia como se aproximar de um ponto sem arrastar e rolar até
    // acertar. Duas adições pequenas, e as duas são convenção de mapa:
    //
    //   cursor        muda sobre o planeta e volta ao normal fora dele
    //   clique duplo  aproxima no ponto, como em qualquer mapa
    //
    // O cursor sai do MESMO cálculo do hover, então ele custa zero: a
    // coordenada já foi resolvida para a leitura contínua da régua.
    ouvir("dblclick", (e: MouseEvent) => {
      if (!(e.target instanceof HTMLCanvasElement)) return;
      const p = this.geoNoPonto(container, e.clientX, e.clientY);
      if (!p) return;
      // Metade da altitude por vez, com piso: pular direto para o chão a cada
      // duplo clique tira a noção de onde se estava. `flyTo` já interpola.
      const alt = this.g?.pointOfView?.()?.altitude ?? 1.7;
      this.flyTo(p.lat, p.lng, Math.max(0.14, alt * 0.5));
    });


    // `onPolygonClick` foi removido junto com os polígonos. Ele existia porque
    // as feições cobriam a esfera e engoliam o clique antes de `onGlobeClick`
    // ver — de brinde, sondar um ponto no meio do oceano nunca funcionou como
    // sondar um ponto em terra. Sem polígonos, todo clique chega ao globo.

    const size = () => {
      if (!this.g || this.disposed) return;
      const w = container.clientWidth || window.innerWidth;
      const h = container.clientHeight || window.innerHeight;
      if (w > 0 && h > 0) this.g.width(w).height(h);
    };
    size();
    requestAnimationFrame(size);
    this.ro = new ResizeObserver(size);
    this.ro.observe(container);
    this.onResize = size;
    window.addEventListener("resize", size);

    // A PRIMEIRA VISTA. Ver ./globo/entrada.ts: a câmera nasce longe, com o
    // planeta inteiro contra as estrelas, e desce até a altitude de trabalho.
    // Qualquer interação cancela; `prefers-reduced-motion` nem começa.
    const reduzido = typeof matchMedia === "function"
      && matchMedia("(prefers-reduced-motion: reduce)").matches;
    const jaViu = (() => {
      try { return sessionStorage.getItem("obs:entrada") === "1"; } catch { return false; }
    })();

    if (deveAnimar({ reduzido, jaViu })) {
      this.g.pointOfView(PARTIDA);
      this.voo = criarVoo(performance.now());
      try { sessionStorage.setItem("obs:entrada", "1"); } catch { /* sem persistência, segue */ }
    } else {
      this.g.pointOfView(CHEGADA);
    }

    const c = this.g.controls();
    // A RODA É NOSSA, E NÃO DO OrbitControls. Ver src/globo/zoomSuave.ts: o
    // globe.gl reescreve zoomSpeed a cada movimento, e o dolly dele anda pela
    // distância ao centro da Terra -- perto do chão, 80% da altitude por clique.
    // Captura no contêiner: chega antes do ouvinte do canvas, que nem vê o
    // evento. O pinça do toque continua com os controles.
    const naRoda = (e: WheelEvent) => {
      if (this.disposed || !this.g) return;
      e.preventDefault(); e.stopPropagation();
      this.cancelarEntrada();
      this.inerciaChao = null;
      const ctl = this.g.controls(), raio = this.g.getGlobeRadius();
      const min = ctl.minDistance / raio - 1, max = Math.min(12, ctl.maxDistance / raio - 1);
      const base = this.zoomRoda?.alvo ?? this.g.pointOfView().altitude;
      const alvo = alvoDaRoda(base, deltaEmPixels(e.deltaY, e.deltaMode), min, max);
      this.zoomRoda = { alvo, cursor: this.geoNoPonto(container, e.clientX, e.clientY) };
      this.wake();
    };
    ouvir("wheel", naRoda, { capture: true, passive: false });
    c.autoRotate = false;
    c.autoRotateSpeed = 0.35;
    c.enableDamping = true;

    // Este ouvinte roda DEPOIS do do globe.gl, que zera o alvo e reescreve
    // rotateSpeed a cada movimento (ver globo/arrastoDoChao.ts). O alvo volta
    // para a âncora aqui, no mesmo evento, antes que um update o leia zerado.
    c.addEventListener("change", () => { this.restaurarAlvo(); this.wake(); this.scheduleLOD(); });
    c.addEventListener("start", () => {
      // O PRIMEIRO TOQUE MANDA. Uma abertura que ignora a pessoa por dois
      // segundos e meio é indistinguível de uma tela travada.
      this.cancelarEntrada();
      // ARRASTAR CANCELA O ZOOM DA RODA. (15/10/2026) O zoom da roda puxa o
      // centro da vista para o ponto que estava sob o cursor, quadro a quadro,
      // até a altitude chegar ao alvo (~1 s). Arrastando nesse meio tempo, cada
      // quadro desfazia um pedaço do arrasto -- o "volta para o tile" do relato.
      this.zoomRoda = null;
      this.inerciaChao = null;
      this.interacting = true;
      // A DENSIDADE NÃO CAI MAIS AO ARRASTAR. Ela descia para 0,7 no começo de
      // todo gesto e voltava no fim: `setPixelRatio` realoca o canvas, e de
      // perto -- com a imagem de 10 m na tela -- cada arrasto começava e
      // terminava com um quadro borrado. Era a outra metade do "pisca". Quem
      // baixa a densidade por desempenho é o degrau de qualidade (perf.ts),
      // medindo os quadros, e não o gesto.
      this.wake();
    });
    c.addEventListener("end", () => {
      this.interacting = false;
    });

    this.tuneRenderer();
    const raio = this.g.getGlobeRadius();
    this.piramide = new PiramideGlobo(this.g.scene(), { raio });
    // ACIMA DE TUDO, inclusive da malha 3D: ocorrência tapada por casca é
    // ocorrência que não existe para quem olha. Ver src/ordemDesenho.ts.
    this.marcadores = new MarcadoresDoGlobo(this.g.scene(), { raio, ordem: ORDEM.MALHA + 1 });
    // Raio por nível: ver elevacaoDeLinha em globo/cascas.ts.
    this.fronteiras = new FronteirasGlobo(this.g.scene(), { raio, elevacao: (z) => elevacaoDeLinha(CASCA.fronteiras, z) });
    this.fronteiras.onAviso((m) => this.noticeFn?.(m));
    // AS ESTRADAS, na mesma pirâmide, na casca delas (globo/cascas.ts).
    this.estradas = new FronteirasGlobo(this.g.scene(), { raio, url: urlDasEstradas, peso: PESO_ESTRADAS,
      fonte: FONTE_ESTRADAS, nivelMin: NIVEL_MIN_ESTRADAS, piso: false, elevacao: (z) => elevacaoDeLinha(CASCA.estradas, z),
      ordem: ORDEM.FRONTEIRAS - 0.05, tetoVivos: 60 });
    this.estradas.onAviso((m) => this.noticeFn?.(m ? `estradas: ${m}` : null));
    // AS ÁREAS, na mesma pirâmide, na casca delas. Casca FIXA e não por nível
    // como as linhas: o afundamento da corda aqui é resolvido pela grade de
    // recorte do servidor, não pela altura. Ver server/areas.js.
    this.areas = new AreasGlobo(this.g.scene(), { raio, elevacao: CASCA.areas, ordem: ORDEM.AREAS });
    this.areas.onAviso((m) => this.noticeFn?.(m ? `áreas: ${m}` : null));
    // Os tiles de área chegam DEPOIS do movimento de câmera que os pediu, e os
    // rótulos deles saem de `applyLOD`. Sem este aviso eles nunca apareceriam.
    this.areas.onMudanca(() => this.applyLOD(true));
    this.areas.definirVisivel(this.areasOn);
    // As referências podem ter chegado antes das camadas existirem.
    this.aplicarReferencias();
    // Gancho de leitura para as sondas de navegador, como o do mapa de base.
    (window as unknown as Record<string, unknown>).obsAreas = () => this.areas?.diagnostico() ?? null;
    (window as unknown as Record<string, unknown>).obsMapaBase = () => this.diagnosticoDaBase();
    // A JANELA REAL, que não é a do navegador: o painel lateral tira largura,
    // e o orçamento de tiles sai dela. Sem este gancho, a sonda do zoom media
    // com uma largura inventada e a medição não reproduzia o relato.
    (window as unknown as Record<string, unknown>).obsVista = () => this.ultimaVista;
    // O CUSTO DE DESENHO DO QUADRO. Sem isto, "otimizei o render" é opinião:
    // chamadas de desenho e triângulos são o que de fato se paga por quadro.
    // O renderizador em si, para a sonda poder zerar o contador por quadro.
    (window as unknown as Record<string, unknown>).obsRenderer = () => this.g?.renderer?.() ?? null;
    (window as unknown as Record<string, unknown>).obsRender = () => {
      const r = this.g?.renderer?.();
      if (!r) return null;
      const i = r.info;
      return { chamadas: i.render.calls, triangulos: i.render.triangles,
        pontos: i.render.points, linhas: i.render.lines,
        geometrias: i.memory.geometries, texturas: i.memory.textures,
        programas: i.programs?.length ?? 0 };
    };
    this.malha = new MalhaEscalar(this.g.scene(), { raio });
    this.atmosfera = criarAtmosfera({ raio });
    this.g.scene().add(this.atmosfera.mesh);

    this.applySuperficie();
    this.applySun();
    this.loop();
    // As fronteiras entram pela pirâmide, junto com a câmera. Ver atualizarPiramide.
    this.atualizarPiramide(true);
    this.loadLabels();
  }

  private tuneRenderer() {
    const rnd = this.g?.renderer?.();
    if (!rnd) return;
    rnd.sortObjects = true;
    rnd.logarithmicDepthBuffer = true;

    // TONE MAPPING — a peça que faltava no fim do pipeline.
    //
    // Sem ela o renderizador CORTA tudo que passa de 1,0. O glint do mar, as
    // luzes de cidade e os topos das rampas de cor não ficavam "brilhantes":
    // ficavam BRANCOS CHAPADOS, sem forma, porque três canais saturados são
    // sempre a mesma cor. É por isso que o reflexo no oceano parecia uma
    // mancha e não um reflexo.
    //
    // ACES faz o ombro da curva: o realce comprime em vez de cortar, e volta a
    // ter desenho. A exposição em 1,05 compensa o leve escurecimento que a
    // própria curva introduz nos tons médios.
    //
    // ISTO MUDA A APARÊNCIA DE TODAS AS RAMPAS DE COR, e não só dos realces.
    // Uma escala calibrada por contraste medido precisa ser reconferida — a
    // curva é aplicada depois do shader, sobre o resultado de qualquer camada.
    rnd.toneMapping = THREE.ACESFilmicToneMapping;
    rnd.toneMappingExposure = 1.05;
    this.baseDpr = window.devicePixelRatio || 1;
    rnd.setPixelRatio(Math.min(this.baseDpr, TIERS[this.perf.tier].dpr));
    this.perf.onTierChange((t) => this.applyTier(t));
    const maxA = rnd.capabilities?.getMaxAnisotropy?.() ?? 1;
    const globeMat = this.g?.globeMaterial?.();
    if (globeMat?.map) globeMat.map.anisotropy = Math.min(8, maxA);
  }

  /**
   * A SUPERFÍCIE.
   *
   * Substitui o MeshPhong padrão do three-globe por um shader que mistura dia e
   * noite pelo ângulo solar, acende as luzes de cidade no lado escuro e dá
   * glint ao mar. Ver `./globo/terra.ts` para o porquê de cada parte.
   *
   * SE ALGUMA TEXTURA FALHAR, NADA ACONTECE: o material antigo continua no
   * lugar e o globo fica com a aparência anterior. Uma tela preta porque um
   * PNG não veio seria pior que uma tela sem crepúsculo.
   */
  private applySuperficie() {
    const carregar = (url: string, srgb: boolean) =>
      new Promise<THREE.Texture>((ok, erro) => {
        new THREE.TextureLoader().load(url, (tex) => {
          if (!tex.image || tex.image.width <= 0) { tex.dispose(); erro(new Error(`textura vazia: ${url}`)); return; }
          // As máscaras (água, relevo) são DADO e não cor: passá-las por sRGB
          // aplicaria uma curva gama a um número que não é luminância.
          tex.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
          tex.anisotropy = 8;
          // REPETIR EM LONGITUDE. (15/10/2026) O tile de base que atravessa o
          // antimeridiano e desenhado fora de -180..180 de proposito (ver
          // tilesEm em tiles.ts: o tile ao leste de 179 e desenhado em 181), e
          // a coordenada global dele sai de 0..1. Com o padrao do three
          // (borda esticada), noite, agua e relevo desses tiles eram a coluna
          // de 180 graus repetida. Na bancada, camera em 35N -172 as 08 UTC:
          // doze tiles com faixa fora de -180..180, e o Japao do outro lado
          // da linha aparecia SEM luz de cidade nenhuma no crepusculo; com a
          // repeticao, as luzes de Hokkaido e Honshu voltam (cap/am_diff.png).
          // So em u: em v a textura acaba nos polos, e repetir em v poria a
          // Antartida acima do polo norte.
          tex.wrapS = THREE.RepeatWrapping;
          ok(tex);
        }, undefined, () => erro(new Error(`falha ao carregar ${url}`)));
      });

    // A NOITE NÃO SEGURA MAIS A ABERTURA. (15/10/2026)
    //
    // Este `Promise.all` esperava as QUATRO texturas, e só então criava o
    // material, o MAPA DE BASE, o sol e o primeiro pedido de tile. A de noite
    // é a mais cara da lista -- 4096x2048, que são 32 MB de RGBA para a GPU
    // engolir -- e é a única que o primeiro quadro pode não mostrar: com o
    // lado iluminado virado para a câmera ela não aparece em pixel nenhum.
    //
    // Medido no perfil de CPU da abertura (tools/sonda-perfil.mjs): envio de
    // textura era o maior item da linha principal, com `onFirstUse` em 442 ms
    // e `texSubImage2D` em 287 ms de ~1.100 ms de bloqueio. Segurar a
    // pirâmide de satélite atrás de uma textura invisível é o pior dos dois
    // mundos: a tela congela E demora mais para ficar nítida.
    //
    // Agora ela entra DEPOIS, trocando o uniform. Nenhum pixel muda de valor;
    // muda quando ele chega. Até lá o lado noturno usa um preto de 1x1, que é
    // o que ele já seria sem as luzes de cidade.
    Promise.all([
      carregar(TEX.day, true),
      carregar(TEX.water, false),
      carregar(TEX.bump, false),
    ]).then(([dia, agua, relevo]) => {
      if (this.disposed || !this.g) {
        for (const t of [dia, agua, relevo]) t.dispose();
        return;
      }
      // 1x1 preto: o lado noturno sem luzes de cidade, que é o estado honesto
      // enquanto elas não chegaram.
      const noite = new THREE.DataTexture(new Uint8Array([0, 0, 0, 255]), 1, 1);
      noite.colorSpace = THREE.SRGBColorSpace;
      noite.needsUpdate = true;
      const mat = materialTerra({ dia, noite, agua, relevo });
      this.terra = mat;
      // ------------------------------------------------------------------
      // INSTRUMENTO: os uniforms da Terra, alcançáveis do console.
      // ------------------------------------------------------------------
      // Isto existe porque em 23/09/2026 apareceu um artefato -- manchas
      // escuras que mudam de desenho a cada movimento da câmera -- e quatro
      // tentativas de identificá-lo POR CAPTURA erraram a camada. Ler pixels
      // numa imagem não distingue qual termo do shader os produziu; desligar
      // um termo de cada vez distingue em segundos.
      //
      // Não é código de depuração esquecido: é o mesmo princípio dos
      // instantâneos de contexto e de quadro (src/render/). Custa uma
      // referência e devolve a diferença entre medir e supor.
      (window as unknown as { __terra?: unknown }).__terra = mat.uniforms;
      this.g.globeMaterial(mat);
      this.criarMapaBase();
      this.applySun();
      this.atualizarPiramide(true);
      this.wake();

      // As luzes de cidade, fora do caminho da primeira pintura. A falha aqui
      // é de UMA camada: o globo continua inteiro, só sem luzes à noite.
      carregar(TEX.night, true).then((luzes) => {
        if (this.disposed || this.terra !== mat) { luzes.dispose(); return; }
        const antiga = mat.uniforms.uNoite.value as THREE.Texture | null;
        mat.uniforms.uNoite.value = luzes;
        antiga?.dispose();
        this.wake();
      }).catch((e) => console.warn("[globe] sem luzes de cidade:", e.message));
    }).catch((e) => {
      // Declarado, não silencioso: sem isto a Terra volta a ser uma bola de
      // bilhar e ninguém sabe por quê.
      console.warn("[globe] superfície em modo simples:", e.message);
      this.applyOceanSimples();
    });
  }

  /**
   * O caminho antigo, mantido como rede: especular no Phong padrão.
   */
  private applyOceanSimples() {
    const mat = this.g?.globeMaterial?.() as any;
    if (!mat || mat.isShaderMaterial) return;
    new THREE.TextureLoader().load(TEX.water, (tex) => {
      if (this.disposed) { tex.dispose(); return; }
      if (!tex.image || tex.image.width <= 0 || tex.image.height <= 0) {
        console.warn("[globe] máscara de água com dimensões inválidas, ignorando");
        tex.dispose(); return;
      }
      tex.colorSpace = THREE.NoColorSpace;
      mat.specularMap = tex;
      mat.specular = new THREE.Color(0x2a4a63);
      mat.shininess = 12;
      mat.bumpScale = 6;
      mat.needsUpdate = true;
    }, undefined, (err) => {
      console.warn("[globe] falha ao carregar máscara de água:", err);
    });
  }

  private loop() {
    let prev = 0;
    const step = (t: number) => {
      if (this.disposed) return;
      this.perf.begin();
      const dt = prev ? Math.min((t - prev) / 1000, 0.05) : 0;
      prev = t;

      // GPU cedida ao modelo de linguagem: nada de partículas, e o globe.gl
      // fica com a própria animação suspensa. Ver `setPausado` em tipos.ts.
      if (this.anim.cedendoGpu) {
        this.perf.end(t, this.g?.renderer?.());
        this.raf = requestAnimationFrame(step);
        return;
      }

      // A CÂMERA ENTRA NO SHADER: o glint do mar é especular, e especular
      // depende de onde se olha. Sem isto o reflexo fica cravado num ponto e
      // parece uma mancha na textura.
      const cam = (this.terra || this.atmosfera) ? this.g?.camera?.() : null;
      if (cam) {
        this.terra?.uniforms.uCamera.value.copy(cam.position);
        this.atmosfera?.material.uniforms.uCamera.value.copy(cam.position);
      }

      this.tickEntrada(t);
      this.tickZoom(dt);
      this.tickChao(dt);
      // A CÂMERA SOLTA DO NÚCLEO vem antes de tudo o que lê a câmera.
      this.tickCamera();
      // Os glifos animam: o sismo pulsa, o ciclone gira, o fogo tremula.
      this.marcadores?.tick(t / 1000);
      this.tickImagery(dt);
      this.tickWind(dt);
      this.tickCurrents(dt);

      // A ENTRADA DOS TILES é animação como qualquer outra: enquanto houver
      // tile subindo de transparente a opaco, o laço não pode dormir.
      // Sem atalho de ||: cada pirâmide precisa do próprio passo de entrada.
      const tb = this.mapaBase?.tick(dt) ?? false, ti = this.piramide?.tick(dt) ?? false;
      const tc = this.piramideCampo?.tick(dt) ?? false;
      const entrando = tb || ti || tc;
      // Marcador na tela é animação: o laço não pode dormir enquanto houver um.
      const marcando = (this.marcadores?.quantidade ?? 0) > 0;
      const animating = this.windOn || this.currentsOn || this.imgFade < 1 || this.interacting
        || entrando || marcando || !!this.voo || !!this.zoomRoda || !!this.inerciaChao || !!this.arrastoChao;
      if (animating) this.anim.animando();
      else this.anim.ocioseou(90);

      this.perf.end(t, this.g?.renderer?.());
      if (this.statsFn) this.statsFn(this.perf.stats);
      this.raf = requestAnimationFrame(step);
    };
    this.raf = requestAnimationFrame(step);
  }

  /**
   * O cartão do marcador. Nasce só quando o primeiro rótulo aparece -- quem
   * nunca passa o mouse não paga um nó a mais no documento.
   */
  private cartao: HTMLDivElement | null = null;
  private mostrarRotulo(r: { texto: string; x: number; y: number } | null) {
    if (!r) { if (this.cartao) this.cartao.style.display = "none"; return; }
    if (!this.cartao) {
      const d = document.createElement("div");
      d.className = "marcador-cartao";
      this.palco?.appendChild(d);
      this.cartao = d;
    }
    this.cartao.textContent = r.texto;
    this.cartao.style.display = "block";
    // 14 px à direita e acima do cursor: fora da ponta da seta e fora do
    // próprio símbolo, que é o que se está tentando ler.
    this.cartao.style.left = `${r.x + 14}px`;
    this.cartao.style.top = `${r.y - 12}px`;
  }

  /** Dormir e acordar moram em `./pausa`, com teste próprio. */
  private wake() { this.anim.despertar(); }

  onStats(fn: (s: FrameStats) => void) { this.statsFn = fn; }

  setPausado(on: boolean) { this.anim.cederGpu(on); }

  /** null volta ao automatico */
  setQuality(t: QualityTier | null) { this.perf.lock(t); }

  /**
   * Aplica um degrau de qualidade. Os tres parametros que realmente pesam:
   * resolucao de render (quadratica no custo), tamanho do alvo de rastro do
   * vento e numero de particulas.
   */
  private applyTier(t: QualityTier) {
    const q = TIERS[t];
    if (!q) { console.warn(`[globe] tier inválido: ${t}`); return; }
    const rnd = this.g?.renderer?.();
    if (rnd) rnd.setPixelRatio(Math.min(this.baseDpr, q.dpr));
    // Respeita a densidade escolhida: o degrau muda o TETO, não a escolha.
    this.windGPU?.resize(q.trail, this.particulasAlvo(q.particles), q.fadeEvery);
    if (this.rawFiresAll.length) this.setFires(this.rawFiresAll);
    this.wake();
  }

  // ------------------------------------------------ fronteiras e rotulos

  private vecOf(lat: number, lng: number): [number, number, number] {
    const la = (lat * Math.PI) / 180, ln = (lng * Math.PI) / 180;
    return [Math.cos(la) * Math.cos(ln), Math.sin(la), Math.cos(la) * Math.sin(ln)];
  }

  /** canal para a barra de status contar o que deu errado no globo */
  onNotice(fn: (msg: string | null) => void) { this.noticeFn = fn; }

  private async loadLabels() {
    try {
      const r = await fetch("/api/labels");
      if (!r.ok || this.disposed) return;
      const sets: LabelSets = await r.json();
      if (this.disposed) return;
      this.labelData = sets;
      for (const g of [sets.countries, sets.states, sets.cities]) {
        for (const p of g) this.lblVec.set(p, this.vecOf(p.lat, p.lng));
      }


      this.g
        ?.htmlLat("lat").htmlLng("lng").htmlAltitude("alt")
        .htmlTransitionDuration(0)
        .htmlElement((d: LabelDatum) => {
          const el = document.createElement("div");
          el.className = `geo-label geo-label--${d.tier}`;
          el.textContent = d.name;       // textContent: nunca interpreta HTML
          el.style.opacity = String(d.op);
          return el;
        });

      this.applyLOD(true);
    } catch { /* sem rotulos o globo continua utilizavel */ }
  }

  private scheduleLOD = () => {
    if (this.disposed || !this.g) return;
    if (this.labelRaf) return;
    this.labelRaf = requestAnimationFrame(() => {
      this.labelRaf = 0;
      if (this.disposed || !this.g) return;
      this.applyLOD(false);
    });
  };

  /**
   * Recalcula rótulos e fronteiras para a câmera atual.
   */
  private applyLOD = (force: boolean) => {
    if (!this.g || this.disposed) return;
    const pov = this.g.pointOfView();
    const alt: number = pov?.altitude ?? 2;
    const lat: number = pov?.lat ?? 0;
    const lng: number = pov?.lng ?? 0;

    this.ajustarCamera(alt);

    // A PIRÂMIDE VEM ANTES DO CORTE POR `viewKey`. Aquela chave é quantizada em
    // 6° de latitude e longitude, granularidade pensada para rótulo — que não
    // muda com um arrasto pequeno. Tile muda: no nível 7 um tile tem 1,4° de
    // lado, e esperar 6° de movimento deixaria metade da tela sem imagem.
    this.atualizarPiramide();

    // A CHAVE ACOMPANHA A ALTITUDE. (15/10/2026) Era 6 graus de lat/lng e
    // degraus de 0,05 R de altitude: abaixo de 0,025 R a chave nunca mudava --
    // nem andando 600 km, nem descendo de 160 km a 1 km --, e os rótulos
    // ficavam com a altura e a seleção de onde a vista ESTAVA. Agora o passo
    // em graus é proporcional à altitude (6 graus no planeta inteiro, ~0,1 a
    // 20 km) e a altitude entra em terços de oitava.
    const passo = Math.min(6, Math.max(0.05, alt * 30));
    const key = `${Math.round(lat / passo)}:${Math.round(lng / passo)}:${passo.toFixed(2)}:${Math.round(alt * 20)}:${Math.round(Math.log2(Math.max(alt, 1e-5)) * 3)}`;
    if (!force && key === this.viewKey) return;
    this.viewKey = key;

    const [cx, cy, cz] = this.vecOf(lat, lng);
    const eBase = this.eBaseAtual();

    // ---- focos de calor ---------------------------------------------------
    if (this.rawFiresAll.length) {
      this.selectFires();
      this.refreshPointsAndRings();
    }

    // ---- rotulos ----------------------------------------------------------
    if (!this.labelData) return;

    const out: LabelDatum[] = [];
    type Cand = { p: PlaceLabel; tier: LabelDatum["tier"]; alt: number; imp: number; v: [number, number, number]; dot: number };
    const cand: Cand[] = [];

    // raio do cone de foco: mais fechado quanto mais perto, porque a area visivel encolhe e a densidade de rotulos por pixel cresce
    const focusDot = alt > 1.5 ? 0.42 : alt > 0.7 ? 0.66 : 0.86;

    const consider = (p: PlaceLabel, tier: LabelDatum["tier"], a: number, imp: number) => {
      if (rotuloOculto(this.referencias, tier)) return;
      const v = this.lblVec.get(p);
      if (!v) return;
      const d = v[0] * cx + v[1] * cy + v[2] * cz;
      if (d < focusDot) return;                 // fora do cone de foco
      cand.push({ p, tier, alt: a, imp, v, dot: d });
    };

    if (alt > LOD.local) {
      const regional = alt <= LOD.regional;
      for (const c of this.labelData.countries) {
        if (regional && (c.rank ?? 5) > 3) continue;
        consider(c, regional ? "country-dim" : "country", 0.008, (c.rank ?? 5) * 0.4);
      }
    }
    if (alt <= LOD.regional) {
      for (const st of this.labelData.states) {
        consider(st, alt <= LOD.local ? "state-dim" : "state", 0.006, 3);
      }
    }
    if (alt <= LOD.local) {
      const maxRank = alt < 0.18 ? 8 : alt < 0.3 ? 6 : 4;
      for (const c of this.labelData.cities) {
        if ((c.rank ?? 10) > maxRank) continue;
        consider(c, "city", 0.004, (c.rank ?? 10) * 0.25);
      }
    }

    // ---- rotulos de AREA -------------------------------------------------
    // Eles entram na MESMA lista de candidatos dos toponimos, e nao numa
    // camada propria, porque o que eles disputam e o mesmo recurso: pixel
    // livre perto do centro da vista. Duas listas independentes voltariam a
    // produzir o atropelo que a regra de separacao abaixo existe para impedir.
    //
    // `imp` e INVERSO -- a ordenacao poe o MENOR na frente --, entao area
    // grande recebe imp pequeno. A escala de 4.000 km2 e a ordem de grandeza
    // de uma unidade de conservacao federal brasileira: o Jau tem 22.700, uma
    // APA metropolitana tem algumas centenas.
    //
    // A FAIXA 0,10 a 0,35 foi MEDIDA, e a primeira (1,25 a 0,30) estava errada.
    // Com ela, nenhum nome de area aparecia no zoom fechado: numa vista de 2
    // graus cabem ~16 rotulos pela regra de separacao, e as cidades de rank 1 a
    // 8 -- que tem imp 0,25 a 2,0 -- tomavam todas as vagas. Medido em
    // 14/10/2026 sobre Sao Paulo: 20 nomes de area disponiveis, 0 na tela.
    // Nesta faixa, a maior area fica logo acima da capital e a menor logo
    // abaixo dela, que e a ordem que se quer: o parque que ocupa a vista ganha
    // da cidade pequena, e nunca da grande.
    if (this.areasOn && !rotuloOculto(this.referencias, "area")) {
      for (const r of this.areas?.rotulos() ?? []) {
        const v = this.vecOf(r.lat, r.lng);
        const d = v[0] * cx + v[1] * cy + v[2] * cz;
        if (d < focusDot) continue;
        cand.push({
          p: { name: r.name, lat: r.lat, lng: r.lng }, tier: "area",
          alt: 0.005, imp: 0.35 - 0.25 * Math.min(1, r.km2 / 4000), v, dot: d,
        });
      }
    }

    // centralidade pesa mais que importancia: o pedido e destacar o centro
    cand.sort((a, b) => (b.dot * 3 - b.imp) - (a.dot * 3 - a.imp));

    // separacao minima em graus, proporcional a altitude: de longe o globo inteiro cabe na tela e 1 grau e quase nada; de perto, 1 grau e enorme
    // Separação MAIOR e teto MENOR do que antes, e os dois números vieram de
    // olhar a tela: com 3,2 e 90 o hemisfério africano inteiro aparecia
    // rotulado de uma vez, e os nomes longos — "República Democrática do
    // Congo" — atravessavam o disco por cima do campo de vento.
    //
    // Topônimo é REFERÊNCIA, não dado. Ele existe para dizer onde a pessoa
    // está olhando, e um mapa em que a referência disputa atenção com a medida
    // trocou o assunto de lugar.
    const sepDeg = Math.max(0.45, alt * (this.modoAnalise ? 7.0 : 4.6));
    const minSep = Math.cos((sepDeg * Math.PI) / 180);
    // SEPARACAO PROPRIA PARA NOME DE AREA.
    //
    // O piso de 0,45 grau foi medido para TOPONIMO, que e um ponto: dois
    // nomes de cidade a menos disso se tocam. Nome de area e outra coisa --
    // ele marca uma REGIAO, e numa vista de 2 graus (altitude 0,02) o piso de
    // 0,45 deixava passar um nome e matava todos os outros. Medido em
    // 14/10/2026: zero rotulos de area na captura sobre Sao Paulo, com 20
    // disponiveis.
    //
    // O piso menor vale so entre AREAS. Contra um toponimo continua valendo o
    // de cima: nome de parque por cima de nome de cidade seria trocar uma
    // falta por outra.
    const minSepArea = Math.cos((Math.max(0.10, alt * 2.0) * Math.PI) / 180);

    const kept: Cand[] = [];
    for (const c of cand) {
      let clash = false;
      for (const k of kept) {
        const limite = c.tier === "area" && k.tier === "area" ? minSepArea : minSep;
        if (c.v[0] * k.v[0] + c.v[1] * k.v[1] + c.v[2] * k.v[2] > limite) { clash = true; break; }
      }
      if (clash) continue;
      kept.push(c);
      if (kept.length >= (this.modoAnalise ? 24 : 55)) break;   // teto duro no DOM
    }

    for (const c of kept) {
      // desbota em direcao a borda do cone: o centro fica nitido, a periferia
      const t = (c.dot - focusDot) / (1 - focusDot);
      const op = 0.30 + 0.70 * Math.min(1, Math.max(0, t)) ** 0.65;
      // O RÓTULO SOBE PARA O RELEVO. Com a malha levantada, um topônimo na
      // altitude da esfera fica ENTERRADO debaixo de uma superfície opaca — e
      // era exatamente essa a queixa: "os nomes ficam atrás".
      //
      // A altura própria do rótulo (`c.alt`) continua somando: ela é o
      // afastamento que impede o texto de rasar a superfície e sumir por
      // profundidade em algumas placas.
      out.push({
        ...c.p, tier: c.tier,
        // Na imagem de base, mais um fio proporcional à altitude: ver
        // alturaDoRotulo em globo/cascas.ts. Era c.alt fixo (25 a 51 km),
        // acima da câmera em qualquer vista local.
        alt: alturaDoRotulo(c.alt, alt, eBase) + this.alturaRelevoEm(c.p.lat, c.p.lng),
        op: +op.toFixed(2),
      });
    }

    if (this.isobarsOn) {
      const pov = this.g?.pointOfView?.();
      if (pov) {
        const [cx, cy, cz] = this.vecOf(pov.lat ?? 0, pov.lng ?? 0);
        let count = 0;
        for (const c of this.isobarData?.centers ?? []) {
          const [x, y, z] = this.vecOf(c.lat, c.lng);
          const dot = x * cx + y * cy + z * cz;
          if (dot > 0.65 && count < 8) {
            count++;
            out.push({
              name: `${c.kind === "L" ? "B" : "A"} ${Math.round(c.hPa)}`,
              lat: c.lat, lng: c.lng,
              tier: c.kind === "L" ? "iso-low" : "iso-high",
              alt: alturaDoRotulo(0.014, alt, eBase) + this.alturaRelevoEm(c.lat, c.lng),
              op: 1,
            } as unknown as LabelDatum & { alt: number; op: number });
          }
        }
      }
    }

    this.g.htmlElementsData(out);
  }

  /**
   * A coordenada sob um ponto da tela, ou `null` fora do disco do planeta.
   *
   * Contra uma ESFERA ANALÍTICA, e não contra a malha: a interseção
   * raio–esfera é uma equação de segundo grau, custa nanossegundos e não
   * depende da resolução da geometria — enquanto um raycast na malha
   * percorreria os milhares de triângulos do globo a cada movimento.
   */
  private geoNoPonto(el: HTMLElement, cx: number, cy: number): { lat: number; lng: number } | null {
    if (!this.g || this.disposed) return null;
    const cam = this.g.camera?.();
    if (!cam) return null;
    const r = el.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) return null;

    const ndc = new THREE.Vector2(
      ((cx - r.left) / r.width) * 2 - 1,
      -(((cy - r.top) / r.height) * 2 - 1),
    );
    const raio = new THREE.Raycaster();
    raio.setFromCamera(ndc, cam);

    const R = this.g.getGlobeRadius();

    // O RELEVO VEM PRIMEIRO, e é por isso que este método existe.
    //
    // Com a malha 3D levantada, o raio atravessava o pico que a pessoa estava
    // mirando e ia bater na esfera lá atrás — que naquela direção é outro
    // lugar do planeta. Mirando uma alta sobre a Argentina em vista oblíqua, a
    // sonda abria no Atlântico. Ver `src/malha/picking.ts` para por que a
    // solução é marcha no raio e não `Raycaster` na malha.
    if (this.malhaOn && this.malha) {
      const acerto = intersectarRelevo(
        {
          o: [raio.ray.origin.x, raio.ray.origin.y, raio.ray.origin.z],
          d: [raio.ray.direction.x, raio.ray.direction.y, raio.ray.direction.z],
        },
        {
          raio: R,
          exagero: this.malha.exageroAtual,
          alturaEm: (lat, lng) => this.malha!.alturaEm(lat, lng),
        },
      );
      if (acerto) return { lat: acerto.lat, lng: acerto.lng };
    }

    // Plano B: a esfera lisa. Vale quando a malha está desligada, quando o
    // raio passa por cima de todo o relevo, e quando o trecho que ele
    // atravessa não tem dado — os três casos em que não existe superfície de
    // análise para acertar.
    const esfera = new THREE.Sphere(new THREE.Vector3(0, 0, 0), R);
    const ponto = new THREE.Vector3();
    if (!raio.ray.intersectSphere(esfera, ponto)) return null;
    const g = this.g.toGeoCoords(ponto);
    return { lat: g.lat, lng: g.lng };
  }

  /**
   * A ALTURA DO RELEVO NUM PONTO, em fração do raio. Zero com a malha desligada.
   *
   * ---------------------------------------------------------------------------
   * POR QUE ISTO EXISTE, E O QUE ELE CONSERTA
   * ---------------------------------------------------------------------------
   * Com a malha 3D levantada, TUDO que mora no raio da esfera fica enterrado
   * debaixo dela: os topônimos, as fronteiras, o marcador do clique, os anéis
   * de sismo, os focos. A superfície de análise é opaca, então o que está por
   * baixo simplesmente some — e o sintoma é o pior possível, porque o rótulo
   * continua "existindo" e ninguém entende por que não aparece.
   *
   * Uma função só, consultada por todo mundo que precisa marcar um LUGAR. Duas
   * cópias dessa conta em lugares diferentes seria como o rótulo passa a flutuar
   * um pouco acima ou abaixo da superfície que ele deveria tocar.
   *
   * NÃO se aplica a camadas de CAMPO — vento, correntes, imagem. Elas
   * descrevem o que acontece na superfície do planeta, não na altura de uma
   * isóbara desenhada; levantá-las seria afirmar uma geometria que o dado não
   * tem. Ver o inventário no cabeçalho de `src/malha/picking.ts`.
   */
  alturaRelevoEm(lat: number, lng: number): number {
    if (!this.malhaOn || !this.malha) return 0;
    const h = this.malha.alturaEm(lat, lng);
    if (h == null || !Number.isFinite(h)) return 0;
    return Math.max(0, Math.min(1, h)) * this.malha.exageroAtual;
  }

  onClick(fn: (lat: number, lng: number) => void) { this.clickFn = fn; }
  onHover(fn: (p: { lat: number; lng: number } | null) => void) { this.hoverFn = fn; }

  /**
   * Projeção de coordenada para pixel, com teste de horizonte.
   *
   * A VISIBILIDADE NÃO É `z < 1` DO NDC. Um ponto do outro lado do planeta
   * projeta dentro da tela e passa no teste de profundidade do clip — ele só
   * não é visto porque a Terra é opaca, e o clip não sabe disso.
   *
   * A condição certa é geométrica: com a câmera a distância `d` do centro e o
   * planeta de raio `R`, um ponto da superfície está do lado de cá do horizonte
   * quando `p̂ · ĉ > R / d`. É o cosseno do ângulo em que a linha de visada
   * tangencia a esfera.
   */
  projetar(lat: number, lng: number) {
    if (!this.g || this.disposed) return null;
    const cam = this.g.camera?.();
    const el = this.g.renderer?.()?.domElement as HTMLCanvasElement | undefined;
    if (!cam || !el) return null;
    const w = el.clientWidth, h = el.clientHeight;
    if (w <= 0 || h <= 0) return null;

    const R = this.g.getGlobeRadius();
    // O CARTÃO ANCORADO TEM QUE POUSAR NO RELEVO, e não na esfera abaixo dele.
    // Sem isto, marcar um pico deixava o cartão flutuando deslocado — visível
    // em vista oblíqua, que é justamente quando o relevo importa.
    const Rp = R * (1 + this.alturaRelevoEm(lat, lng));
    const p = llToVec3(lat, lng, Rp);
    const d = cam.position.length();
    // O horizonte continua sendo o da ESFERA: é ela que oclui. Um ponto
    // levantado pode estar visível além do horizonte geométrico do planeta, e
    // por isso o teste usa o raio do ponto e não o da esfera.
    const visivel = d > R && p.dot(cam.position) / (Rp * d) > R / d;

    const ndc = p.clone().project(cam);
    return {
      x: (ndc.x * 0.5 + 0.5) * w,
      y: (-ndc.y * 0.5 + 0.5) * h,
      visivel,
    };
  }
  setAutoRotate(on: boolean) { if (this.g) this.g.controls().autoRotate = on; }
  flyTo(lat: number, lng: number, altitude = 1.6) {
    // VOO: a âncora é refeita a cada quadro enquanto a câmera translada. Só
    // anulá-la aqui a refazia no PRIMEIRO quadro -- no lugar de partida -- e a
    // vista chegava olhando para trás, girando em torno de onde estava.
    this.alvoAncorado = null;
    this.inerciaChao = null;
    this.reancorarAte = performance.now() + 900 + 100;
    this.g?.pointOfView({ lat, lng, altitude }, 900);
  }

  /**
   * A vista em PNG. Redesenha antes de ler — ver `src/captura.ts`.
   *
   * O `render` explícito é o ponto inteiro do método. Sem ele a leitura pega o
   * buffer que o compositor já descartou, e o arquivo sai vazio sem erro nenhum.
   */
  capturar(): string | null {
    const r = this.g?.renderer?.();
    const cena = this.g?.scene?.();
    const cam = this.g?.camera?.();
    if (!r || !cena || !cam) return null;
    try {
      r.render(cena, cam);
      return r.domElement.toDataURL("image/png");
    } catch {
      // `toDataURL` lança em canvas contaminado por textura de outra origem sem
      // CORS. As texturas do app são carregadas com `crossOrigin`, então isto
      // não deveria acontecer — mas se acontecer, devolver null faz o botão
      // avisar em vez de baixar lixo.
      return null;
    }
  }

  // --------------------------------------------------------- dia e noite
  setTime = (d: Date) => { this.time = d; this.applySun(); };
  setDayNight = (on: boolean) => { this.dayNight = on; this.applySun(); };

  private applySun = () => {
    if (!this.g || this.disposed) return;

    // A CONTA DO SOL MORA EM `./globo/sol.ts`, com teste próprio contra os
    // solstícios e os equinócios. Estava aqui dentro, escrita à mão, e por isso
    // nunca tinha sido verificada contra o calendário.
    const [sx, sy, sz] = vetorSolar(this.time);

    // Caminho novo: o terminador é do shader.
    if (this.terra) {
      const u = this.terra.uniforms;
      u.uSol.value.set(sx, sy, sz);
      u.uCiclo.value = this.dayNight ? 1 : 0;
      // Sem ciclo dia/noite não há lado noturno, e luzes de cidade acesas sobre
      // um planeta inteiramente iluminado seriam sujeira, não informação.
      u.uCidades.value = this.dayNight ? 1 : 0;
      if (this.atmosfera) {
        this.atmosfera.material.uniforms.uSol.value.set(sx, sy, sz);
        this.atmosfera.material.uniforms.uCiclo.value = this.dayNight ? 1 : 0;
      }

      // As luzes do three-globe continuam existindo para as OUTRAS cascas —
      // marcadores, malha, imagens. Neutraliza-se a direcional para que ela não
      // sombreie duas vezes o que o shader já resolveu.
      const lights: any[] = this.g.lights ? this.g.lights() : [];
      for (const l of lights) {
        if (l.type === "DirectionalLight") l.intensity = 0.35;
        if (l.type === "AmbientLight") l.intensity = 0.9;
      }
      this.wake();
      return;
    }

    // Caminho antigo, enquanto as texturas não chegam ou se elas falharem.
    const lights: any[] = this.g.lights ? this.g.lights() : [];
    const dir = lights.find((l) => l.type === "DirectionalLight");
    const amb = lights.find((l) => l.type === "AmbientLight");

    if (!this.dayNight) {
      if (dir) dir.intensity = 0.55;
      if (amb) amb.intensity = 1.35;
      return;
    }
    const R = this.g.getGlobeRadius() * 2;
    if (dir) { dir.position.set(sx * R, sy * R, sz * R); dir.intensity = 1.5; }
    if (amb) amb.intensity = 0.12;
  };

  /**
   * Base clara ou escura.
   *
   * Com o shader instalado isto deixou de trocar a textura do planeta inteiro
   * — o que apagava o dia do outro lado do mundo — e passou a mexer só na
   * intensidade das luzes de cidade.
   */
  setBase(style: "day" | "night") {
    if (this.terra) {
      this.terra.uniforms.uCidades.value = style === "night" ? 1.6 : 1;
      this.wake();
      return;
    }
    this.g?.globeImageUrl(style === "night" ? TEX.night : TEX.day);
  }

  // ------------------------------------------------------------ imagery
  setImagery(id: string | null, date: Date, opacity = 0.9) {
    this.imgToken++;
    if (!id) { this.clearImagery(); return; }
    if (!this.g) return;

    // CAMPO DO GFS: pirâmide de tiles, e não a esfera de imagem única. Ver
    // src/campoTiles.ts. A esfera fica para as camadas de imagem do GIBS.
    const campo = lerUrlDeCampo(id);
    if (campo) {
      if (this.imgMesh) this.imgMesh.visible = false;
      this.piramide?.definirCamada(null, "");
      const chave = chaveDoCampo(campo);
      if (chave !== this.chaveCampo || !this.piramideCampo) {
        this.piramideCampo?.dispose();
        this.chaveCampo = chave;
        this.piramideCampo = new PiramideGlobo(this.g.scene(), {
          raio: this.g.getGlobeRadius(),
          urlDoTile: (t) => urlDoTileDeCampo(campo, t),
          fonte: FONTE_CAMPO,
          tetoVivos: 120,
        });
      }
      this.piramideCampo.definirOpacidade(opacity);
      this.atualizarPiramide(true);
      this.wake();
      return;
    }
    this.descartarCampo();

    if (!this.imgMesh) {
      this.imgMat = new THREE.ShaderMaterial({
        vertexShader: IMG_VERT,
        fragmentShader: IMG_FRAG,
        uniforms: {
          uMap: { value: null },
          uOpacity: { value: opacity },
          uFade: { value: 0 },
        },
        transparent: true,
        depthWrite: false,
        depthTest: false,
      });
      const geo = new THREE.SphereGeometry(this.g.getGlobeRadius() * CASCA.imagem, 128, 64);
      this.imgMesh = new THREE.Mesh(geo, this.imgMat);
      this.imgMesh.renderOrder = ORDEM.IMAGEM;
      this.imgMesh.visible = false;
      this.g.scene().add(this.imgMesh);
    }
    if (this.imgMat) this.imgMat.uniforms.uOpacity.value = opacity;

    const my = this.imgToken;
    const day = date.toISOString().slice(0, 10);

    // A PIRÂMIDE SÓ VALE PARA IMAGEM DE SATÉLITE, e a distinção é de dado, não
    // de conveniência. O MODIS tem 250 m nativos e o VIIRS 375 m: uma textura
    // global de 4096 px joga fora 97% desse detalhe, e recortar recupera. Um
    // campo do GFS tem 0,25°, ou seja 1440 colunas — a textura de 4096 já
    // amostra o campo quase três vezes acima da resolução dele. Pedir tiles
    // ali seria ampliar pixel inventado e gastar cota para isso.
    //
    // `id` começando com "/" é uma URL pronta de campo; ver o comentário acima.
    this.piramide?.definirCamada(id.startsWith("/") ? null : id, day);
    this.piramide?.definirOpacidade(opacity);
    this.atualizarPiramide(true);
    // `id` pode ser um identificador de camada OU uma URL pronta. Campos do GFS
    // dependem de data E HORA e vêm de outra rota; carregar a textura é
    // idêntico nos dois casos, então quem sabe montar o endereço é o chamador.
    const url = id.startsWith("/")
      ? id
      : `/api/imagery/${id}?date=${day}&width=4096`;
    new THREE.TextureLoader().load(
      url,
      (tex) => {
        if (this.disposed || my !== this.imgToken || !this.imgMat || !this.imgMesh) { tex.dispose(); return; }
        // DEFESA: rejeita texturas com dimensões inválidas (imagem vazia/quebrada)
        if (!tex.image || tex.image.width <= 0 || tex.image.height <= 0) {
          console.warn("[globe] imagem com dimensões inválidas:", tex.image);
          tex.dispose();
          if (my === this.imgToken) this.clearImagery();
          return;
        }
        tex.flipY = false;
        tex.colorSpace = THREE.SRGBColorSpace;
        tex.wrapS = THREE.RepeatWrapping;
        tex.wrapT = THREE.ClampToEdgeWrapping;
        tex.generateMipmaps = true;
        tex.minFilter = THREE.LinearMipmapLinearFilter;
        tex.magFilter = THREE.LinearFilter;

        const rnd = this.g?.renderer?.();
        if (rnd?.capabilities) {
          tex.anisotropy = Math.min(8, rnd.capabilities.getMaxAnisotropy());
        }

        // Só a textura ANTERIOR desta camada é descartada aqui.
        //
        // Havia neste ponto, coladas por uma substituição em bloco que errou o
        // alvo, as linhas que destroem a pirâmide de tiles, as fronteiras e a
        // malha — o conteúdo do `dispose()`. Elas rodavam a CADA imagem de
        // satélite carregada: ligar uma camada de imagem apagava os tiles de
        // detalhe e as fronteiras, e como tudo virava `null` sem erro, o
        // sintoma era "as fronteiras somem quando eu ligo o MODIS". Foram
        // devolvidas para o `dispose()`, que era de onde tinham saído.
        this.imgTex?.dispose();
        this.imgTex = tex;
        this.imgMat.uniforms.uMap.value = tex;
        this.imgMesh.visible = true;
        this.imgFade = 0;
      },
      undefined,
      () => { if (my === this.imgToken) this.clearImagery(); }
    );
  }

  // ------------------------------------------------------------- malha 3D
  // A camada de análise. Ver `src/malha/malha3d.ts` para o porquê de altura E
  // cor, e `src/malha/extremos.ts` para o que os pinos marcam.

  setMalha(campo: CampoEscalar | null, escala: EscalaMalha | null) {
    this.malha?.definirCampo(campo, escala);
    this.malha?.definirVisivel(this.malhaOn && !!campo);
    // Campo novo é relevo novo: trocar de variável ou de hora muda a altura de
    // cada ponto do planeta, e quem já está desenhado precisa acompanhar.
    this.sincronizarRelevo();
    this.wake();
  }

  setMalhaVisivel(on: boolean) {
    this.malhaOn = on;
    this.malha?.definirVisivel(on);
    this.aplicarModoAnalise(on);
    this.sincronizarRelevo();
    this.wake();
  }

  /**
   * MODO ANÁLISE — o que fazer quando existe uma superfície levantada.
   *
   * Com a malha 3D no ar, a tela passa a ter DUAS superfícies a poucos
   * milésimos de raio uma da outra, mais um campo de partículas entre elas,
   * mais os topônimos por cima de tudo. É informação demais no mesmo lugar, e
   * o sintoma é exatamente o que se sente ao girar: não dá para saber o que
   * está na frente.
   *
   * A saída não é apagar coisas — é DECIDIR QUEM É O ASSUNTO. Levantada a
   * malha, ela é. A superfície do planeta recua para cinza escuro e continua
   * dando referência geográfica; o vento quase some, porque um campo de
   * partículas atrás de um relevo translúcido é ruído puro; e os topônimos
   * ficam pela metade.
   *
   * Nada é desligado de fato: baixar a malha devolve tudo como estava, e a
   * preferência de quem mexeu nos controles sobrevive à ida e à volta.
   */
  /**
   * Reapresenta o relevo a quem desenha LINHAS sobre a esfera.
   *
   * Pontos e rótulos consultam `alturaRelevoEm` na hora de serem montados, e
   * por isso se corrigem sozinhos na próxima atualização. As fronteiras são
   * geometria persistida: elas precisam ser AVISADAS, senão continuam no raio
   * antigo até o próximo recarregamento de tile.
   */
  private sincronizarRelevo() {
    const seguir = this.malhaOn && this.malha ? (lat: number, lng: number) => this.alturaRelevoEm(lat, lng) : null;
    this.fronteiras?.definirRelevo(seguir);
    // As estradas e as áreas são geometria persistida pelo mesmo motivo das
    // fronteiras, e por isso precisam do mesmo aviso. As estradas faltavam
    // aqui desde que a malha 3D passou a levantar: com a superfície de análise
    // no ar elas ficavam enterradas nela.
    this.estradas?.definirRelevo(seguir);
    this.areas?.definirRelevo(seguir);
    // Isóbaras são geometria persistida como as fronteiras, mas sem caminho de
    // reposicionamento incremental: refazê-las é uma passada sobre alguns
    // milhares de pontos, e acontece só quando o relevo muda — não por quadro.
    if (this.isobarsOn && this.isobarData) this.setIsobars(this.isobarData);
    this.refreshPointsAndRings();
    this.applyLOD(true);
  }

  /**
   * AS REFERÊNCIAS DO MAPA, uma a uma: costa, países, estados, cidades,
   * vias e classes de área. Ver src/referencias.ts -- a tabela é a mesma do
   * mapa plano.
   */
  setReferencias(e: EstadoDeReferencias) {
    this.referencias = e;
    this.aplicarReferencias();
    this.applyLOD(true);
    this.wake();
  }

  private aplicarReferencias() {
    const e = this.referencias;
    this.fronteiras?.definirClassesOcultas(fronteirasOcultas(e));
    this.estradas?.definirClassesOcultas(viasOcultas(e));
    this.areas?.definirClassesOcultas(areasOcultas(e));
  }

  /**
   * Liga ou desliga a camada de área.
   *
   * Desligar tambem para de PEDIR tile: uma camada invisivel que continua
   * baixando gasta cota para nada, e a regra do CLAUDE.md e de 1/4 do limite.
   */
  setAreas(on: boolean) {
    this.areasOn = on;
    this.areas?.definirVisivel(on);
    this.applyLOD(true);
  }

  /**
   * O que existe neste ponto, segundo a camada de area.
   *
   * Da mais especifica para a mais ampla. E a pergunta que transforma o
   * desenho em informacao: "voce esta na APA Capivari-Monos, dentro da mancha
   * urbana de Sao Paulo".
   */
  areaNoPonto(lat: number, lng: number) {
    return this.areas?.noPonto(lat, lng) ?? [];
  }

  private aplicarModoAnalise(on: boolean) {
    if (this.modoAnalise === on) return;
    this.modoAnalise = on;
    if (this.terra) this.terra.uniforms.uAtenuar.value = on ? 1 : 0;
    this.aplicarOpacidadeVento();
    this.applyLOD(true);
  }

  /** altura máxima como fração do raio; 0 achata a malha sobre a esfera */
  setMalhaExagero(x: number) {
    this.malha?.definirExagero(x);
    // Tudo que marca lugar sobe junto: arrastar o controle de relevo sem isto
    // deixaria fronteiras e rótulos parados enquanto a superfície se afasta.
    this.sincronizarRelevo();
    this.wake();
  }
  setMalhaArame(on: boolean) { this.malha?.definirArame(on); this.wake(); }
  setMalhaOpacidade(o: number) { this.malha?.definirOpacidade(o); this.wake(); }

  /** pinos de mínimo, máximo e sela, no ponto refinado sub-célula */
  setExtremos(pontos: PontoCritico[]) { this.malha?.marcarExtremos(pontos); this.wake(); }

  // ------------------------------------------------- sobreposicao termica
  setThermalOverlay(on: boolean, date: Date) {
    if (!on) { this.clearImagery(); return; }
    this.setImagery("temperature", date, 0.85);
  }

  setImageryOpacity(o: number) {
    if (this.imgMat) this.imgMat.uniforms.uOpacity.value = o;
    this.piramide?.definirOpacidade(o);
    this.piramideCampo?.definirOpacidade(o);
  }

  private clearImagery() {
    if (this.imgMesh) this.imgMesh.visible = false;
    this.imgFade = 0;
    this.piramide?.definirCamada(null, "");
    this.descartarCampo();
  }

  private descartarCampo() {
    this.piramideCampo?.dispose();
    this.piramideCampo = null;
    this.chaveCampo = null;
  }

  /**
   * Repõe os tiles para a câmera atual.
   *
   * Chamado a cada mudança de câmera, e por isso precisa ser barato quando não
   * há nada a fazer: a `PiramideGlobo` sai na primeira linha se não houver
   * camada, e `planoDeTiles` é aritmética sobre meia dúzia de números.
   */
  /**
   * Diagnóstico do mapa de base, para medir sem adivinhar: quantos tiles
   * vivos, quantos já com relevo próprio, e o nível desenhado.
   * Exposto em `window.obsMapaBase` (só leitura).
   */
  diagnosticoDaBase() {
    const p = this.mapaBase;
    if (!p) return null;
    let comNormal = 0, total = 0;
    p.grupoDeTiles.traverse((o) => {
      const m = (o as THREE.Mesh).material as THREE.ShaderMaterial | undefined;
      if (!m?.uniforms?.uTemNormalTile) return;
      total++;
      if (m.uniforms.uTemNormalTile.value > 0.5) comNormal++;
    });
    // VISIVEIS, e nao so vivos: desde 14/10/2026 os niveis de reserva param
    // de desenhar quando o nivel atual esta completo, e sem este numero nao
    // da para distinguir 'a base sumiu' de 'a reserva foi escondida'.
    let visiveis = 0;
    for (const o of p.grupoDeTiles.children) if ((o as THREE.Mesh).visible) visiveis++;
    return { vivos: p.vivos, pintados: p.pintados, visiveis, grupo: p.grupoDeTiles.visible,
      nivel: p.nivel, comMaterialProprio: total, comRelevo: comNormal };
  }

  /** só para diagnóstico: o grupo de tiles do mapa de base */
  diagnosticoDaBaseGrupo() { return this.mapaBase?.grupoDeTiles ?? null; }

  /**
   * O CHÃO E A VELOCIDADE DA APROXIMAÇÃO.
   *
   * Duas correções de 23/09/2026, e as duas vêm do mesmo relato: "a
   * aproximação deveria ser mais lenta perto do chão, e não deixar ir para
   * debaixo da camada da Terra".
   *
   * 1. O CHÃO. `minDistance` do globe.gl para logo acima da esfera. Com a
   *    malha 3D levantada, porém, o teto do dado está ACIMA disso: a câmera
   *    entrava por baixo da casca e via o avesso da superfície de análise.
   *    Agora o piso acompanha o teto da malha, com uma folga.
   *
   * 2. A VELOCIDADE. O globe.gl já reduz o passo da roda com a altitude, mas
   *    linearmente: medido, de 0,30 a 3.500 km ele ainda dava 0,036 a 33 km --
   *    e a essa altura cada passo é um salto grande em relação ao que se vê.
   *    A curva aqui é quadrática na altitude, com piso: perto do chão o
   *    movimento vira ajuste fino, longe continua ágil.
   */
  private ajustarCamera(altitude: number) {
    const ctl = this.g?.controls?.();
    if (!ctl) return;
    const raio = this.g.getGlobeRadius();
    // O piso SEM malha é o do globe.gl: logo acima da superfície (~3,5 km), e
    // é ele que permite chegar perto o bastante para a base de 10 m valer a
    // pena. Subir esse piso "por segurança" tiraria o zoom que acabamos de
    // ganhar -- medido: 0,4% do raio já são 25 km de altitude mínima.
    //
    // A FRACAO E FIXA (o near deixou de ser constante em 23/09, ver
    // planoDeCorte), e desde 27/09 sai de globo/cascas.ts: ~1 km, com TODAS
    // as cascas das camadas abaixo dele -- antes o chão era 3,5 km e vento,
    // imagem, fronteiras e marcadores ficavam ACIMA da câmera perto do chão.
    // O PISO MUDOU DE DONO em 14/10/2026: quem escreve `minDistance` agora é
    // `tickCamera`, porque esse limite é medido a partir do ALVO e o alvo
    // deixou de ser a origem. O número é o mesmo -- `pisoAbsoluto` usa o
    // CHAO_DA_CAMERA das cascas.

    // A VELOCIDADE DA RODA.
    //
    // A do globe.gl foi MEDIDA antes de ser trocada: 0,296 a 0,35 raio, 0,122 a
    // 0,06 e 0,036 a 0,005 -- ou seja, ~0,5·raiz(altitude). Ela já afina perto
    // do chão, mas devagar demais para o que a base de 10 m agora mostra: a
    // 33 km de altura cada passo ainda saltava.
    //
    // Expoente 0,75 em vez de 0,5: longe fica praticamente igual (0,23 contra
    // 0,30 a 0,35 raio), e perto vira ajuste fino (0,009 contra 0,036 a
    // 0,005 raio -- quatro vezes mais lento). Uma primeira tentativa com curva
    // quadrática ficou lenta no MEIO do caminho, que é onde ninguém pediu.
    const a = Math.max(1e-4, altitude);
    ctl.zoomSpeed = Math.min(0.5, Math.max(0.008, 0.5 * Math.pow(a, 0.75)));

    this.ajustarProfundidade(altitude, raio, this.malha?.raioDoTeto ?? raio);
  }

  /**
   * OS PLANOS DE CORTE, que piscavam o planeta inteiro.
   *
   * O globe.gl deixa near em 0,05 e far em 125.000 para sempre -- razao de
   * 2,5 milhoes num buffer de 24 bits. Na vista de abertura (1,6 raio) o menor
   * degrau que ele distingue e 0,031, e o tile do mapa de base flutua 0,021
   * acima da esfera: o buffer nao os separa, e qual dos dois ganha cada pixel
   * muda a cada movimento. Era essa a cintilacao.
   *
   * Nada deixa de ser desenhado aqui -- o far continua alcancando o fundo da
   * cena. O que muda e ONDE a precisao e gasta. Medido depois: folga de 1033x
   * na vista de abertura e 427x a 4 raios, contra 0,68x e 0,11x antes. Ver
   * src/globo/profundidade.ts e test/profundidade.mjs.
   */
  private ajustarProfundidade(altitude: number, raio: number, tetoDaMalha: number) {
    const cam = this.g?.camera?.();
    if (!cam) return;
    // A coisa mais PROXIMA que a camera pode ver: a casca da atmosfera, ou o
    // teto da malha 3D quando ela esta levantada.
    const teto = Math.max(raio * (1 + ALTURA_DA_ATMOSFERA), tetoDaMalha);
    const { near, far } = planoDeCorte(raio * (1 + altitude), raio, teto, raio * CASCA.marcadores);
    if (cam.near === near && cam.far === far) return;
    cam.near = near; cam.far = far;
    cam.updateProjectionMatrix();
  }

  private criarMapaBase() {
    if (!this.g || !this.terra || this.mapaBase) return;
    const terra = this.terra;
    this.mapaBase = new PiramideGlobo(this.g.scene(), {
      raio: this.g.getGlobeRadius(),
      // Derivado do orçamento de texeis da base, e não escolhido: ver
      // BASE_TETO_VIVOS em src/mapaBase.ts. Com 160 fixo, uma vista nítida
      // pediria mais tiles do que a pirâmide pode manter vivos, e ela
      // despejaria tile que acabou de pedir.
      tetoVivos: BASE_TETO_VIVOS,
      // A mesma fonte do mapa plano: ver src/mapaBase.ts.
      urlDoTile: urlDaBase,
      fonte: BASE_FONTE,
      ordem: ordemDoMapaBase,
      // A casca mais baixa: a base é o chão. Ver globo/cascas.ts.
      elevacao: elevacaoDaBase,
      material: (t, tex) => {
        const mat = materialDoTileDeBase(terra, tex,
          { oeste: t.oeste, sul: t.sul, largura: t.leste - t.oeste, altura: t.norte - t.sul });
        // A NORMAL CHEGA DEPOIS, e o tile já desenha sem ela: o relevo é
        // melhoria, não pré-requisito. Se falhar, o tile fica sem sombra
        // própria em vez de não aparecer.
        // SÓ DO NÍVEL 6 PARA BAIXO (tiles de ~2,8° ou menores). Acima disso o
        // tile cobre um continente, a normal sai de um terreno reamostrado
        // grosso, e o gradiente da textura global já resolve -- não paga o
        // custo de calcular.
        if (t.z >= NIVEL_MINIMO_DA_NORMAL)
        pedirNormal(t, () => !this.disposed && !!this.mapaBase?.temTile(t.chave), (nm) => {
          mat.uniforms.uNormalTile.value = nm;
          mat.uniforms.uTemNormalTile.value = 1;
          // A pirâmide descarta isto junto com o material (ver descartar).
          mat.userData.texturaExtra = nm;
          this.wake();
        });
        return mat;
      },
    });
  }

  private atualizarPiramide(force = false) {
    if (!this.g || this.disposed || !this.piramide) return;
    // SEM GUARDA DE CAMADA AQUI, e isso mudou.
    //
    // Antes esta função saía cedo quando não havia imagem escolhida. As
    // fronteiras existem SEMPRE, inclusive sobre o globo nu, e a guarda as
    // congelaria no nível em que estivessem. Quem sabe se tem o que pedir é
    // cada pirâmide: a de imagem sai na primeira linha do `atualizar` dela.

    const pov = this.g.pointOfView?.();
    const cam = this.g.camera?.();
    if (!pov || !cam) return;

    // O CENTRO DA CALOTA É PARA ONDE SE OLHA, e não onde se está.
    //
    // Enquanto o alvo era a origem, os dois coincidiam -- o ponto na vertical
    // da câmera. Com o alvo no chão a câmera se inclina, e pedir os tiles de
    // baixo dela deixaria a FRENTE da vista sem imagem, que é justamente para
    // onde se está olhando. Ver geoDoAlvo em src/globo/camera.ts.
    const ctl = this.g.controls?.();
    const olhar = ctl ? geoDoAlvo(ctl.target, cam.position) : { lat: pov.lat ?? 0, lng: pov.lng ?? 0 };
    const vista = calotaVisivel(
      olhar.lat, olhar.lng, pov.altitude ?? 2,
      cam.fov ?? 50, cam.aspect ?? 16 / 9,
    );
    const rnd = this.g.renderer?.();
    const larguraPx = rnd?.domElement?.clientWidth || window.innerWidth;
    const dpr = rnd?.getPixelRatio?.() ?? 1;
    this.ultimaVista = { larguraGraus: vista.larguraGraus, larguraPx, dpr, aspecto: cam.aspect ?? 16 / 9 };
    this.piramide.atualizar(vista, larguraPx, dpr);
    this.piramideCampo?.atualizar(vista, larguraPx, dpr);
    this.mapaBase?.atualizar(vista, larguraPx, dpr);
    // As fronteiras usam a MESMA janela e o MESMO plano de tiles da imagem.
    // Duas pirâmides desalinhadas pediriam níveis diferentes para a mesma
    // vista, e a linha ficaria mais grossa ou mais fina que o mapa embaixo.
    this.fronteiras?.atualizar(vista, larguraPx, dpr);
    this.estradas?.atualizar(vista, larguraPx, dpr);
    if (this.areasOn) this.areas?.atualizar(vista, larguraPx, dpr);

    this.larguraDaVista = vista.larguraGraus;
    // Os marcadores são da VISTA: mudou a câmera, muda o conjunto.
    this.publicarMarcadores();
    this.aplicarOpacidadeVento();
    this.atualizarJanelaDoVento(vista);
    this.atualizarNitidezDasLuzes(vista.larguraGraus, larguraPx);
  }

  /**
   * As luzes de cidade recuam quando a textura delas acaba.
   *
   * Os uniformes sao OS MESMOS OBJETOS dos tiles do mapa de base (ver
   * materialDoTileDeBase), entao escrever aqui move a esfera e os tiles de
   * uma vez -- que e o que se quer: o borrao aparecia justamente sobre eles.
   */
  private atualizarNitidezDasLuzes(larguraGraus: number, larguraPx: number) {
    if (!this.terra) return;
    const px = texelDaNoiteEmPixels(larguraGraus, larguraPx);
    this.terra.uniforms.uNitidezLuzes.value = fatorDeLuzes(px);
    this.terra.uniforms.uNitidezHalo.value = fatorDeLuzes(px, TEXELS_DO_HALO);
  }

  /**
   * A JANELA DE SIMULACAO SEGUE A VISTA -- ou some, quando nao serve.
   *
   * Reescrito em 23/09/2026. A versao anterior usava `mudouBastante`, herdado
   * do mapa plano, e o resultado foi metade do planeta sem vento: numa esfera,
   * girar alguns graus muda QUAL metade se ve muito mais do que muda os numeros
   * da janela, e dava para girar 59 graus antes de ela se mexer.
   *
   * As duas regras agora estao em `globo/janelaVento.ts`, testadas sem GPU: a
   * janela so existe enquanto o rastro do mundo inteiro estiver esticado, e
   * enquanto existe tem que CONTER a calota visivel. Devolver a mesma
   * referencia e o sinal de "nao troque" -- e nao trocar e o que preserva o
   * rastro acumulado.
   */
  private atualizarJanelaDoVento(vista: JanelaVista) {
    const rnd = this.g?.renderer?.();
    const cam = this.g?.camera?.();
    const nova = janelaDeSimulacao(vista, {
      larguraGraus: vista.larguraGraus,
      altitude: this.g?.pointOfView?.()?.altitude ?? 2,
      fovGraus: cam?.fov ?? 50,
      alturaPx: rnd?.domElement?.clientHeight || window.innerHeight,
      dpr: rnd?.getPixelRatio?.() ?? 1,
      trailW: TIERS[this.perf.tier].trail,
      posicaoEmFloat: this.windGPU?.posicaoEmFloat ?? true,
      permitirJanela: JANELA_NO_GLOBO,
    }, this.janelaVento);
    if (nova === this.janelaVento) return;
    this.janelaVento = nova;

    for (const par of [
      [this.windGPU, this.windMat] as const,
      [this.currentGPU, this.currentMat] as const,
    ]) {
      const [gpu, mat] = par;
      if (!gpu) continue;
      gpu.setJanela(nova.x, nova.y, nova.w, nova.h);
      // O PONTO VOLTA AO PADRAO quando a janela e o mundo inteiro.
      //
      // 1 e o valor de fabrica do uniform (uPonto em windGPU), e era o que
      // valia no globo antes de a janela existir -- nao um numero escolhido
      // aqui. Com janela, um texel do rastro ja vale perto de um pixel de
      // tela, e o ponto fica do tamanho de uma particula: tambem 1. Os dois
      // casos coincidem hoje; a linha fica para que a diferenca, se um dia
      // existir, tenha onde morar.
      gpu.escalaPonto = 1;
      if (mat) (mat.uniforms.uJanela.value as THREE.Vector4).set(nova.x, nova.y, nova.w, nova.h);
    }
  }

  private tickImagery(dt: number) {
    if (!this.imgMat || !this.imgMesh?.visible || this.imgFade >= 1) return;
    this.imgFade = Math.min(1, this.imgFade + dt * 2.5);
    this.imgMat.uniforms.uFade.value = this.imgFade;
  }

  // ---------------------------------------------------------------- vento

  setWind(grid: WindGrid | null, key = "único") {
    this.windGrid = grid;
    this.windGPU?.setField(grid, key);
    // sem campo, esconde a malha: melhor nada do que um rastro congelado do
    // dia anterior fingindo ser o dia pedido
    if (this.windMesh) this.windMesh.visible = this.windOn && !!grid;
    this.wake();
  }

  setWindFrames(
    a: { key: string; grid: WindGrid } | null,
    b: { key: string; grid: WindGrid } | null,
    mix: number
  ) {
    this.windGrid = a?.grid ?? null;
    this.windGPU?.setFrames(
      a ? { key: a.key, field: a.grid } : null,
      b ? { key: b.key, field: b.grid } : null,
      mix
    );
    if (this.windMesh) this.windMesh.visible = this.windOn && !!a;
    this.wake();
  }

  /** so move a fracao entre os dois quadros ja carregados */
  setWindMix(mix: number) {
    this.windGPU?.setMix(mix);
    this.wake();
  }

  // -------------------------------------------------------------- isóbaras
  setIsobars(data: IsobarSet | null) {
    this.isobarData = data;

    if (this.isobarLines) {
      this.g?.scene().remove(this.isobarLines);
      this.isobarLines.geometry.dispose();
      (this.isobarLines.material as THREE.Material).dispose();
      this.isobarLines = null;
    }
    if (!data?.contours?.length || !this.g || !this.isobarsOn) { this.wake(); return; }

    const R0 = this.g.getGlobeRadius() * CASCA.isobaras;   // ver globo/cascas.ts
    const Rbase = this.g.getGlobeRadius();
    const pos: number[] = [];
    const col: number[] = [];

    // AS ISÓBARAS TAMBÉM SOBEM. Elas são linhas de estrutura como as
    // fronteiras: com a malha 3D no ar e opaca, uma isóbara no raio da esfera
    // fica enterrada. E há um bônus quando o campo levantado é a própria
    // pressão — a isóbara passa a correr SOBRE o relevo que ela descreve, e
    // uma baixa vira uma cratera com as linhas contornando a parede.
    const raioEm = (lat: number, lng: number) =>
      R0 + Rbase * this.alturaRelevoEm(lat, lng);
    const R = R0;   // usado só no corte de emenda, que é uma distância relativa

    for (const c of data.contours) {
      const forte = c.major;
      const [r, g, b] = forte ? [0.36, 0.88, 0.69] : [0.62, 0.70, 0.78];
      const a = forte ? 1 : 0.55;

      for (let i = 0; i < c.points.length - 1; i++) {
        const p1 = llToVec3(c.points[i][1], c.points[i][0], raioEm(c.points[i][1], c.points[i][0]));
        const p2 = llToVec3(c.points[i + 1][1], c.points[i + 1][0], raioEm(c.points[i + 1][1], c.points[i + 1][0]));

        if (p1.distanceToSquared(p2) > (R * 0.5) ** 2) continue;

        pos.push(p1.x, p1.y, p1.z, p2.x, p2.y, p2.z);
        col.push(r, g, b, a, r, g, b, a);
      }
    }

    if (!pos.length) { this.refreshIsobarLabels(); this.wake(); return; }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
    geo.setAttribute("color", new THREE.Float32BufferAttribute(col, 4));

    const mat = new THREE.LineBasicMaterial({
      vertexColors: true,
      transparent: true,
      depthWrite: false,
      depthTest: true,
    });

    this.isobarLines = new THREE.LineSegments(geo, mat);
    this.isobarLines.renderOrder = ORDEM.ISOBARAS;
    this.g.scene().add(this.isobarLines);

    this.refreshIsobarLabels();
    this.wake();
  }

  setIsobarsVisible(on: boolean) {
    this.isobarsOn = on;
    if (!on) {
      if (this.isobarLines) this.isobarLines.visible = false;
      this.refreshIsobarLabels();
    } else if (this.isobarData) {
      this.setIsobars(this.isobarData);
    }
    this.wake();
  }


  private refreshIsobarLabels = () => {
    if (this.disposed || !this.g) return;
    this.applyLOD(true);
  };

  setWindVisible(on: boolean) {
    this.windOn = on;
    if (!on) {
      if (this.windMesh) this.windMesh.visible = false;
      return;
    }
    if (!this.g) return;

    if (!this.windMesh) {
      const rnd = this.g.renderer?.();
      if (!rnd) return;

      this.windGPU = new WindGPU(rnd, 131072);
      if (this.windGrid) this.windGPU.setField(this.windGrid);

      this.windMat = new THREE.ShaderMaterial({
        uniforms: {
          uMap: { value: this.windGPU.texture },
          uOpacity: { value: 0.85 },
          uJanela: { value: new THREE.Vector4(0, 0, 1, 1) },
        },
        vertexShader: IMG_VERT,
        fragmentShader: WIND_FRAG,
        transparent: true,
        depthWrite: false,
        depthTest: false,
      });
      const geo = new THREE.SphereGeometry(this.g.getGlobeRadius() * CASCA.vento, 128, 64);
      this.windMesh = new THREE.Mesh(geo, this.windMat);
      this.windMesh.renderOrder = ORDEM.VENTO;
      this.g.scene().add(this.windMesh);
    }
    this.windMesh.visible = !!this.windGrid;
  }

  // ------------------------------------------------------ correntes oceânicas
 
  setCurrents(grid: WindGrid | null) {
    this.currentGrid = grid;
    if (!grid) {
      if (this.currentMesh) this.currentMesh.visible = false;
      this.wake();
      return;
    }
    this.ensureCurrentMesh();
    this.currentGPU?.setField(grid, "hycom");
    if (this.currentMesh) this.currentMesh.visible = this.currentsOn;
    this.wake();
  }

  setCurrentsVisible(on: boolean) {
    this.currentsOn = on;
    if (!on) {
      if (this.currentMesh) this.currentMesh.visible = false;
      this.wake();
      return;
    }
    this.ensureCurrentMesh();
    if (this.currentMesh) this.currentMesh.visible = !!this.currentGrid;
    this.wake();
  }

  private ensureCurrentMesh() {
    if (this.currentMesh || !this.g) return;
    const rnd = this.g.renderer?.();
    if (!rnd) return;


    this.currentGPU = new WindGPU(rnd, 49152);
    this.currentGPU.speed = 0.45;
    this.currentGPU.fade = 0.992;

    if (this.currentGrid) this.currentGPU.setField(this.currentGrid, "hycom");

    this.currentMat = new THREE.ShaderMaterial({
      uniforms: {
        uMap: { value: this.currentGPU.texture },
        uOpacity: { value: 0.7 },
        uJanela: { value: new THREE.Vector4(0, 0, 1, 1) },
      },
      vertexShader: IMG_VERT,
      fragmentShader: WIND_FRAG,
      transparent: true,
      depthWrite: false,
      depthTest: false,
    });
    const geo = new THREE.SphereGeometry(this.g.getGlobeRadius() * CASCA.correntes, 128, 64);
    this.currentMesh = new THREE.Mesh(geo, this.currentMat);
    this.currentMesh.renderOrder = ORDEM.CORRENTES;
    this.currentMesh.visible = false;
    this.g.scene().add(this.currentMesh);
  }

  setWindSpeed(v: number) { if (this.windGPU) this.windGPU.speed = v; this.wake(); }
  setWindTrail(v: number) { if (this.windGPU) this.windGPU.fade = v; this.wake(); }


  setWindOpacity(v: number) {
    // A INTERFACE MANDA NO VALOR, a entrada manda no fator.
    //
    // Guardar o pedido separado do que vai para o shader é o que impede o fade
    // de abertura de sobrescrever a preferência: se a pessoa mexer no controle
    // durante os dois segundos e meio, o valor dela sobrevive ao fim do voo.
    this.opacidadeVento = v;
    this.aplicarOpacidadeVento();
    this.wake();
  }

  private aplicarOpacidadeVento() {
    if (!this.windMat) return;
    const fator = this.voo ? fadeDoVento(this.voo.progresso) : 1;
    // 0,18 e não 0: o escoamento continua legível como contexto por trás da
    // malha, e desligá-lo de vez faria a camada "sumir" ao levantar o relevo —
    // que é indistinguível de um defeito para quem acabou de ligar as duas.
    const analise = this.modoAnalise ? 0.18 : 1;
    // E o zoom manda no resto: abaixo de ~2 graus de vista o GFS nao tem mais
    // estrutura para mostrar, e o rastro passa a desenhar interpolacao por
    // cima da imagem de 10 m. Ver fatorDeResolucao em src/globo/vento.ts.
    const resolucao = fatorDeResolucao(this.larguraDaVista, this.windGrid?.nx ?? 0);
    this.windMat.uniforms.uOpacity.value =
      this.opacidadeVento * fator * analise * resolucao;
  }

  /**
   * Um passo do voo de abertura.
   *
   * `pointOfView` sem duração escreve a posição direto, sem a transição interna
   * do globe.gl — que é o certo aqui: quem interpola é esta função, e duas
   * interpolações concorrentes sobre a mesma câmera brigam.
   */
  private tickEntrada(agora: number) {
    if (!this.voo || !this.g) return;
    const q = this.voo.passo(agora);
    if (!q) { this.voo = null; return; }
    this.alvoAncorado = null;   // a entrada translada a câmera
    this.g.pointOfView(q);
    this.aplicarOpacidadeVento();
    if (!this.voo.ativo) { this.voo = null; this.aplicarOpacidadeVento(); }
  }

  /** Um passo do zoom da roda: persegue o alvo no log da altitude. */
  private tickZoom(dt: number) {
    const z = this.zoomRoda;
    if (!z || !this.g) return;
    const pov = this.g.pointOfView();
    const nova = passoDoZoom(pov.altitude, z.alvo, dt || 1 / 60);
    if (nova == null) { this.zoomRoda = null; return; }
    let { lat, lng } = pov;
    if (z.cursor) ({ lat, lng } = puxarParaOCursor(lat, lng, z.cursor.lat, z.cursor.lng, nova / pov.altitude));
    // A câmera transladou: a âncora deixa de valer e é refeita no próximo quadro.
    this.alvoAncorado = null;
    this.g.pointOfView({ lat, lng, altitude: nova });
    // pointOfView não dispara o 'change' dos controles: a pirâmide, as
    // fronteiras e o piso do chão precisam saber da câmera nova.
    this.scheduleLOD();
  }

  /** O raio relativo da imagem de base no nível que está na tela. */
  private eBaseAtual(): number {
    const z = this.mapaBase?.nivel ?? -1;
    return z >= 0 ? elevacaoDaBase(z) : 1;
  }

  /**
   * Devolve o alvo da órbita à âncora e a velocidade de giro ao valor local.
   *
   * Chamado no 'change' dos controles, logo depois do ouvinte do globe.gl --
   * que zera o alvo e põe rotateSpeed = altitude x 0,3. Para girar o planeta
   * pelo centro aquilo é o certo; para girar em volta de um lugar a 30 km de
   * altitude, 0,0015 é giro nenhum (globo/arrastoDoChao.ts).
   */
  private restaurarAlvo() {
    const cam = this.g?.camera?.(), ctl = this.g?.controls?.();
    if (!cam || !ctl) return;
    if (this.modoLocal) ctl.rotateSpeed = ROTACAO_LOCAL;
    if (!this.alvoAncorado) return;
    const raio = this.g.getGlobeRadius();
    const altitude = Math.max(1e-4, cam.position.length() / raio - 1);
    const alvo = alvoDaOrbita(this.alvoAncorado, raio, altitude);
    ctl.target.set(alvo.x, alvo.y, alvo.z);
  }

  /** O ponto da esfera do planeta sob a posição de tela, em coordenadas da cena. */
  private pontoDoChaoNaTela(el: HTMLElement, cx: number, cy: number): THREE.Vector3 | null {
    const cam = this.g?.camera?.();
    if (!cam) return null;
    const r = el.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) return null;
    const raio = new THREE.Raycaster();
    raio.setFromCamera(new THREE.Vector2(((cx - r.left) / r.width) * 2 - 1, -(((cy - r.top) / r.height) * 2 - 1)), cam);
    const p = intersecaoComEsfera(raio.ray.origin, raio.ray.direction, this.g.getGlobeRadius());
    return p ? new THREE.Vector3(p.x, p.y, p.z) : null;
  }

  /**
   * Gira a câmera E a âncora em torno do centro da Terra. Altitude, rumo e
   * inclinação ficam; o lugar muda. Ver globo/arrastoDoChao.ts.
   */
  private girarCamera(q: [number, number, number, number]) {
    const cam = this.g?.camera?.(), ctl = this.g?.controls?.();
    if (!cam || !ctl) return;
    const raio = this.g.getGlobeRadius();
    const ancora: THREE.Vector3 = this.alvoAncorado
      ?? (cam.position.clone() as THREE.Vector3).multiplyScalar(raio / (cam.position.length() || 1));
    const Q = new THREE.Quaternion(q[0], q[1], q[2], q[3]);
    cam.position.applyQuaternion(Q);
    cam.quaternion.premultiply(Q);
    this.alvoAncorado = ancora.applyQuaternion(Q);
    this.restaurarAlvo();
    // O update sincroniza os controles com a câmera nova e dispara o 'change'
    // -- é ele que avisa a pirâmide, as fronteiras e os rótulos.
    ctl.update();
    this.wake();
  }

  private soltarChao(comInercia: boolean) {
    const a = this.arrastoChao;
    if (!a) return;
    this.arrastoChao = null;
    this.interacting = false;
    const cam = this.g?.camera?.();
    if (comInercia && a.eixo && a.w > 0 && cam) {
      // Teto do arremesso: três vezes a altitude por segundo, em radianos --
      // da ordem de duas larguras de tela por segundo, qualquer que seja o
      // zoom. Sem teto, um evento atrasado do mouse jogava a vista longe.
      const altitude = cam.position.length() / this.g.getGlobeRadius() - 1;
      const w = Math.min(a.w, 3 * Math.max(1e-4, altitude));
      this.inerciaChao = { eixo: a.eixo, w, w0: w };
    }
    this.wake();
  }

  /** A inércia do arrasto do chão: o giro continua e decai em TAU_INERCIA_S. */
  private tickChao(dt: number) {
    const i = this.inerciaChao;
    if (!i || !(dt > 0)) return;
    this.girarCamera(deEixoEAngulo(i.eixo, i.w * dt));
    i.w *= Math.exp(-dt / TAU_INERCIA_S);
    if (i.w < i.w0 * 0.02) this.inerciaChao = null;
  }

  /**
   * O ALVO DA ÓRBITA E A TRAVA DO CHÃO, um passo por quadro.
   *
   * Duas correções do pedido de 14/10/2026, e a ordem entre elas importa: o
   * alvo é decidido ANTES, a trava é aplicada DEPOIS que os controles já
   * mexeram na câmera. Invertido, a trava corrigiria uma posição que o
   * OrbitControls ia sobrescrever no mesmo quadro.
   *
   * Ver src/globo/camera.ts e test/camera.mjs.
   */
  private tickCamera() {
    const cam = this.g?.camera?.(), ctl = this.g?.controls?.();
    if (!cam || !ctl) return;
    const raio = this.g.getGlobeRadius();
    const altitude = Math.max(1e-4, cam.position.length() / raio - 1);
    const teto = this.malha?.raioDoTeto ?? raio;
    const piso = pisoAbsoluto(raio, teto);

    // 0. A DIVISÃO DE GESTOS (globo/arrastoDoChao.ts). Os controles só leem
    //    os botões no pointerdown, então trocar aqui nunca corta um gesto.
    //    PAN com o pan desligado = o esquerdo não faz nada nos controles, e
    //    Ctrl/Shift + esquerdo vira giro (é a regra do próprio OrbitControls).
    const local = altitude < ALTITUDE_DO_ARRASTO_NO_CHAO;
    if (local !== this.modoLocal) {
      this.modoLocal = local;
      ctl.mouseButtons.LEFT = local ? THREE.MOUSE.PAN : THREE.MOUSE.ROTATE;
      ctl.mouseButtons.RIGHT = local ? THREE.MOUSE.ROTATE : THREE.MOUSE.PAN;
      ctl.touches.ONE = local ? THREE.TOUCH.PAN : THREE.TOUCH.ROTATE;
      ctl.touches.TWO = local ? THREE.TOUCH.DOLLY_ROTATE : THREE.TOUCH.DOLLY_PAN;
      if (!local) this.soltarChao(false);
    }
    if (performance.now() < this.reancorarAte) this.alvoAncorado = null;

    // AS CASCAS DESCEM COM A CÂMERA (globo/cascas.ts): perto do chão, linhas,
    // áreas e marcadores encostam na imagem de base em vez de flutuar a
    // centenas de metros dela. Os métodos não fazem nada se nada mudou.
    const eBase = this.eBaseAtual();
    const k = fatorDeCasca(altitude);
    this.fronteiras?.comprimir(eBase, k);
    this.estradas?.comprimir(eBase, k);
    this.areas?.comprimir(eBase, k);
    this.marcadores?.comprimir(eBase, k);
    this.piramide?.comprimir(eBase, k);
    this.piramideCampo?.comprimir(eBase, k);

    // 1. O ALVO É ANCORADO NUM LUGAR, e não recalculado a partir da câmera.
    //
    // A primeira versão refazia o alvo todo quadro a partir da vertical da
    // câmera. Parecia certo e tornava a inclinação IMPOSSÍVEL: ao inclinar, a
    // câmera sai da vertical do alvo, o quadro seguinte reancora embaixo dela
    // e desfaz a inclinação. Medido: 0,0° de inclinação depois de um arrasto
    // de 420 px. O alvo tem que ser um lugar, não uma função da câmera.
    //
    // A âncora é refeita quando a câmera TRANSLADA (voo, roda, `focar`), e
    // esses caminhos a limpam. Girar em torno dela não a mexe.
    // A anotação é necessária: `cam` vem do globe.gl sem tipos, então o valor
    // da direita é `any` e o TypeScript não estreita a união sozinho.
    const ancora: THREE.Vector3 = this.alvoAncorado
      ?? (cam.position.clone() as THREE.Vector3).multiplyScalar(raio / (cam.position.length() || 1));
    this.alvoAncorado = ancora;
    const alvo = alvoDaOrbita(ancora, raio, altitude);
    ctl.target.set(alvo.x, alvo.y, alvo.z);

    // 2. E os limites de dolly acompanham, porque eles são medidos a partir do
    //    ALVO e não do centro. Ver limitesDeDolly: esquecer isso empurrava a
    //    câmera para 2 raios assim que o alvo descia.
    const rAlvo = Math.hypot(alvo.x, alvo.y, alvo.z);
    const lim = limitesDeDolly(rAlvo, piso, raio * 101);
    ctl.minDistance = lim.min; ctl.maxDistance = lim.max;

    // 3. E a câmera não entra no planeta, seja qual for o alvo ou a inclinação.
    const { posicao, corrigiu } = empurrarParaFora(cam.position, raio, teto);
    if (corrigiu) {
      cam.position.set(posicao.x, posicao.y, posicao.z);
      // O OrbitControls guarda a esfera de órbita em estado interno; sem o
      // update ele devolve a câmera para dentro no quadro seguinte.
      ctl.update?.();
    }
  }

  /** Cancela a abertura onde ela estiver. Idempotente. */
  private cancelarEntrada() {
    if (!this.voo) return;
    this.voo.cancelar();
    this.voo = null;
    this.aplicarOpacidadeVento();
  }

  /**
   * Densidade: fração das partículas do degrau atual.
   */
  setWindDensity(frac: number) {
    this.densidadeVento = Math.max(0.1, Math.min(1, frac));
    if (!this.windGPU) return;
    const q = TIERS[this.perf.tier];
    this.windGPU.resize(q.trail, this.particulasAlvo(q.particles), q.fadeEvery);
    this.wake();
  }

  /** piso de 3.000: abaixo disso não é "menos denso", é um campo vazio */
  private particulasAlvo(base: number) {
    return Math.max(3000, Math.round(base * this.densidadeVento));
  }

  private tickWind(dt: number) {
    if (!this.windOn || !this.windGPU || !this.windGrid) return;
    this.windGPU.step(dt);
    // o alvo de rastro alterna a cada quadro (ping-pong): reaponta o uniform
    if (this.windMat) this.windMat.uniforms.uMap.value = this.windGPU.texture;
  }

  /**
   * Avanço das correntes
   */
  private tickCurrents(dt: number) {
    if (!this.currentsOn || !this.currentGPU || !this.currentGrid) return;
    this.currentGPU.step(dt);
    if (this.currentMat) this.currentMat.uniforms.uMap.value = this.currentGPU.texture;
  }

  private rawQuakes: Quake[] = [];
  private rawFires: Fire[] = [];
  private rawOpenAQ: any[] = [];
  private rawHospitals: any[] = [];
  private rawEstacoes: any[] = [];
  private clickTarget: { lat: number; lng: number } | null = null;

  setOpenAQ(list: any[]) {
    this.rawOpenAQ = list || [];
    this.refreshPointsAndRings();
    this.wake();
  }

  clearOpenAQ() {
    this.rawOpenAQ = [];
    this.refreshPointsAndRings();
  }

  setHospitals(list: any[]) {
    this.rawHospitals = list || [];
    this.refreshPointsAndRings();
    this.wake();
  }

  clearHospitals() {
    this.rawHospitals = [];
    this.refreshPointsAndRings();
  }

  // --------------------------------------------------- estações do INMET
  setEstacoes(list: any[]) {
    this.rawEstacoes = list || [];
    this.refreshPointsAndRings();
    this.wake();
  }

  clearEstacoes() {
    this.rawEstacoes = [];
    this.refreshPointsAndRings();
  }

  // ------------------------------------------------------------------ fogo
  setFires(list: Fire[]) {
    this.rawFiresAll = list || [];
    this.selectFires();
    this.refreshPointsAndRings();
    this.wake();
  }

  clearFires() {
    this.rawFiresAll = [];
    this.rawFires = [];
    this.refreshPointsAndRings();
  }


  get firesDrawn() { return this.rawFires.length; }
  private selectFires() {
    const todos = this.rawFiresAll;
    if (!todos.length) { this.rawFires = []; return; }

    const pov = this.g?.pointOfView?.();
    const alt: number = pov?.altitude ?? 2;

    // O teto é o MENOR entre o orçamento de leitura (zoom) e o de desempenho
    // (tier). Um não substitui o outro: zoom cuida de não virar mancha, tier
    // cuida de não derrubar o quadro numa máquina modesta.
    const porZoom = alt > LOD.regional ? FIRE.budget.planetary
                  : alt > LOD.local ? FIRE.budget.regional
                  : FIRE.budget.local;
    const cap = Math.min(porZoom, TIERS[this.perf.tier].fires);

    if (!pov || todos.length <= cap) {
      this.rawFires = todos.slice(0, cap);
      return;
    }

    const [cx, cy, cz] = this.vecOf(pov.lat ?? 0, pov.lng ?? 0);
    // Cone um pouco mais largo que o visível: sem folga, um foco entra e sai da
    // lista a cada grau de rotação e pisca na borda do disco.
    const minDot = alt > LOD.regional ? 0.0 : alt > LOD.local ? 0.30 : 0.60;

    const visiveis: Fire[] = [];
    for (const f of todos) {
      const [x, y, z] = this.vecOf(f.lat, f.lng);
      if (x * cx + y * cy + z * cz > minDot) visiveis.push(f);
    }

    // `todos` já vem ordenado por FRP decrescente do servidor e o filtro
    // preserva a ordem, então o corte já entrega os mais intensos do recorte.
    this.rawFires = (visiveis.length ? visiveis : todos).slice(0, cap);
  }

  // --------------------------------------------------------- marcador de clique & terremotos
  setClickMarker(lat: number | null, lng: number | null) {
    this.clickTarget = lat != null && lng != null ? { lat, lng } : null;
    this.refreshPointsAndRings();
  }

  /** Ciclones tropicais ativos (NHC). Ver src/marcadores/glifos.ts. */
  setCiclones(list: unknown[]) {
    this.rawCiclones = (list as any[]) || [];
    this.refreshPointsAndRings();
    this.wake();
  }

  setQuakes(list: Quake[]) {
    this.rawQuakes = list || [];
    this.refreshPointsAndRings();
  }

  clearQuakes() {
    this.rawQuakes = [];
    this.refreshPointsAndRings();
  }

  /**
   * OS MARCADORES DE OCORRÊNCIA.
   *
   * A regra de cor e tamanho vem de `src/marcadores/glifos.ts` -- a MESMA do
   * mapa plano e da legenda da régua. Antes ela estava escrita aqui, em outro
   * dialeto, e o mesmo sismo tinha cores diferentes nos dois modos.
   *
   * Os pontos do globe.gl ficaram só com o marcador de clique: ele não é
   * ocorrência, é um gesto do usuário, e o anel pulsante dele já servia.
   */
  /**
   * O conjunto de marcadores DESTA vista: agrupa e depois desentulha.
   *
   * Chamada de dois lugares -- quando o dado muda (refreshPointsAndRings) e
   * quando a câmera muda (atualizarPiramide) --, porque as duas coisas mudam
   * o que deve aparecer. O dado bruto nunca é jogado fora: a sonda, o painel
   * e a régua continuam lendo a lista inteira.
   */
  private publicarMarcadores() {
    if (!this.marcadores) return;
    const cam = this.g?.camera?.();
    const ctl = this.g?.controls?.();
    const pov = this.g?.pointOfView?.();
    if (!cam || !pov) { this.marcadores.definir(this.marcasBrutas, (a, b) => this.alturaRelevoEm(a, b)); return; }
    const olhar = ctl ? geoDoAlvo(ctl.target, cam.position) : { lat: pov.lat ?? 0, lng: pov.lng ?? 0 };
    const vista = calotaVisivel(olhar.lat, olhar.lng, pov.altitude ?? 2, cam.fov ?? 50, cam.aspect ?? 16 / 9);
    const larguraPx = this.g?.renderer?.()?.domElement?.clientWidth || window.innerWidth;
    const lista = marcadoresDaVista(this.marcasBrutas, olhar, vista.larguraGraus, larguraPx);
    this.marcadores.definir(lista, (lat, lng) => this.alturaRelevoEm(lat, lng));
  }

  private refreshPointsAndRings() {
    if (!this.g) return;

    const marcas: Marcador[] = [];
    for (const q of this.rawQuakes) marcas.push(marcadorDeSismo(q));
    for (const e of this.rawOpenAQ) {
      if (!Number.isFinite(e?.lat) || !Number.isFinite(e?.lng)) continue;
      marcas.push(marcadorDeAr({ lat: e.lat, lng: e.lng, aqi: e.aqi ?? 0, nome: e.name ?? e.location ?? null }));
    }
    for (const c of this.rawCiclones) {
      if (!Number.isFinite(c?.lat) || !Number.isFinite(c?.lng)) continue;
      marcas.push(marcadorDeCiclone({ lat: c.lat, lng: c.lng, ventoNos: c.ventoNos ?? 0, nome: c.nome ?? null }));
    }
    // O corte por hemisfério continua sendo do FOGO: são milhares de focos, e
    // metade deles está atrás do planeta. Ver `selectFires`.
    for (const f of this.rawFires) marcas.push(marcadorDeFoco(f));
    for (const st of this.rawEstacoes) {
      if (!Number.isFinite(st?.lat) || !Number.isFinite(st?.lng)) continue;
      marcas.push(marcadorDeEstacao({ lat: st.lat, lng: st.lng, nome: st.nome ?? st.name ?? null }));
    }
    for (const h of this.rawHospitals) {
      if (!Number.isFinite(h?.lat) || !Number.isFinite(h?.lng)) continue;
      marcas.push(marcadorDeHospital({ lat: h.lat, lng: h.lng, nome: h.nome ?? h.name ?? null }));
    }
    // A LISTA BRUTA FICA GUARDADA; quem vai para a tela é a da VISTA.
    //
    // Medido em 14/10/2026: esta função entregava a lista inteira ao desenho,
    // sempre -- 6.308 sismos no globo afastado, empilhados num borrão. Era a
    // única camada do app sem recálculo por zoom (rótulos, focos, tiles e
    // vento já tinham). Ver src/marcadores/agrupamento.ts.
    this.marcasBrutas = marcas;
    this.publicarMarcadores();

    // ---- o marcador de clique, que não é ocorrência --------------------------
    const rings: RingDatum[] = [];
    const points: Array<{ lat: number; lng: number; color: string; alt: number; radius: number; label: string }> = [];
    if (this.clickTarget) {
      const alt = this.alturaRelevoEm(this.clickTarget.lat, this.clickTarget.lng);
      rings.push({ lat: this.clickTarget.lat, lng: this.clickTarget.lng, alt,
        maxR: 3.5, speed: 4.5, period: 900, strength: 1.0 });
      points.push({ lat: this.clickTarget.lat, lng: this.clickTarget.lng, color: "#38bdf8",
        // O MARCADOR DO CLIQUE SOBE JUNTO com a malha: ele existe para dizer
        // "foi AQUI", e enterrado sob a superfície de análise não diz nada.
        alt: 0.015 + alt, radius: 0.35,
        label: `Ponto selecionado (${this.clickTarget.lat.toFixed(2)}°, ${this.clickTarget.lng.toFixed(2)}°)` });
    }
    this.g.ringsData(rings);
    this.g.pointsData(points);
  }

  // ------------------------------------------------------------ destruir
  dispose() {
    this.ouvintes.abort(); this.zoomRoda = null;
    this.disposed = true;
    cancelAnimationFrame(this.raf);
    if (this.labelRaf) cancelAnimationFrame(this.labelRaf);
    if (this.hoverRaf) cancelAnimationFrame(this.hoverRaf);
    this.ro?.disconnect();
    if (this.onResize) window.removeEventListener("resize", this.onResize);
    this.piramide?.dispose();
    this.descartarCampo();
    this.mapaBase?.dispose();
    this.marcadores?.dispose();
    this.piramide = null;
    this.fronteiras?.dispose();
    this.fronteiras = null;
    this.estradas?.dispose();
    this.estradas = null;
    this.areas?.dispose();
    this.areas = null;
    this.malha?.dispose();
    this.malha = null;
    this.atmosfera?.descartar();
    this.atmosfera = null;
    if (this.terra) {
      // As texturas são deste material e de mais ninguém: o three-globe passou
      // a não ter mapa nenhum quando o material foi trocado.
      for (const k of ["uDia", "uNoite", "uAgua", "uRelevo"]) {
        (this.terra.uniforms[k]?.value as THREE.Texture | null)?.dispose();
      }
      this.terra.dispose();
      this.terra = null;
    }
    this.imgTex?.dispose();
    this.windGPU?.dispose();
    this.windMat?.dispose();
    this.currentGPU?.dispose();
    this.currentMat?.dispose();
    if (this.isobarLines) {
      this.isobarLines.geometry.dispose();
      (this.isobarLines.material as THREE.Material).dispose();
      this.isobarLines = null;
    }
    if (this.g?._destructor) this.g._destructor();
    this.g = null;
  }
}