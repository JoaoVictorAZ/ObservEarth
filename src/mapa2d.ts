// src/mapa2d.ts
// -----------------------------------------------------------------------------
// MOTOR 2D — o mesmo planeta, aberto na mesa.
// -----------------------------------------------------------------------------
// POR QUE ESTE ARQUIVO NÃO É UM "GLOBO ACHATADO"
//
// O `globe.ts` é construído sobre o globe.gl, que é uma esfera por definição:
// a câmera é orbital, as camadas de ponto e polígono são projetadas na
// superfície, e a própria noção de "altitude" organiza a profundidade. Não há
// como achatar aquilo — só como escrever o equivalente plano.
//
// O que torna isso barato é uma coincidência que não é coincidência: quase
// tudo que o globo desenha JÁ está em espaço equirretangular antes de virar
// esfera. A textura de rastro do vento, a imagem do GIBS, a grade do GFS. No
// globo, o shader reprojeta na esfera; aqui, cola no plano sem conta nenhuma.
//
// O `WindGPU` é reaproveitado SEM UMA LINHA DE MUDANÇA. Ele simula em UV
// normalizado e entrega uma textura; quem decide o que fazer com ela é o
// motor. Era assim antes de existir modo 2D, por acaso feliz de arquitetura.
// -----------------------------------------------------------------------------

import { urlDoTerreno } from "./terrain/core/urlTerreno.ts";
import * as THREE from "three";
import { TEXTURAS_DA_TERRA } from "./texturasDaTerra";
import { FronteirasGlobo } from "./fronteiras";
import { AreasGlobo } from "./areasGlobo";
import { urlDasEstradas, PESO_ESTRADAS, FONTE_ESTRADAS, NIVEL_MIN_ESTRADAS } from "./estradas";
import { ouvinteCom } from "./ouvintes";
import { FONTE_CAMPO, lerUrlDeCampo, chaveDoCampo, urlDoTileDeCampo, type CampoEmTiles } from "./campoTiles";
import {
  REFERENCIAS_PADRAO, fronteirasOcultas, viasOcultas, areasOcultas, type EstadoDeReferencias,
} from "./referencias";
import { tomarRenderizador, devolverRenderizador } from "./render/contextos.ts";
// A inscrição da superfície é de `GlobeViewport`, que conhece o ciclo de vida
// do motor; aqui só se pergunta e se conta.
import { deveDesenhar, contarQuadro } from "./render/quadro.ts";
import { WindGPU } from "./windGPU";
import { PerfMonitor, TIERS, type FrameStats } from "./perf";
import type { Quake, WindGrid, IsobarSet, Fire, MotorGeo } from "./tipos";
import {
  MUNDO_W, MUNDO_H, COPIAS, ALTURA_MIN,
  aplicarZoom, travarVista, larguraGraus, daTela, naTela, enrolarLng, cruzaEmenda,
  janelaDaVista, mudouBastante,
  type Vista, type Janela,
} from "./projecao";
import {
  planoDeTiles, tilesEm, tilesDeReserva, tilesMercator, nivelRelevo, mercY, alturaTerrarium,
  LAT_MERC, type Tile,
} from "./tiles";
import { BASE_FONTE, urlDaBase, pedirNormal, NIVEL_MINIMO_DA_NORMAL } from "./mapaBase";
import { MARCA_VERT, MARCA_FRAG } from "./marcadores/glsl";
import { marcadorDeSismo, marcadorDeFoco, marcadorDeAr, marcadorDeHospital, marcadorDeCiclone,
  marcadorDeEstacao, marcadorDeExtremo, codigoDoTipo, giroDoCiclone, type Marcador } from "./marcadores/glifos";
import { avancarEntrada } from "./piramideGlobo";

// Locais, e não do unpkg: ver src/texturasDaTerra.ts.
const TEX_BASE = TEXTURAS_DA_TERRA.day;
const TEX_NOITE = TEXTURAS_DA_TERRA.night;

// -----------------------------------------------------------------------------
// SHADERS
// -----------------------------------------------------------------------------
// Todos partilham o mesmo vértice: um plano, uv direta. A única sutileza está
// no `1.0 - uv.y` do fragmento.
//
// POR QUE INVERTER O V. Tanto a textura do GIBS (carregada com `flipY = false`)
// quanto o alvo de render do vento têm a PRIMEIRA linha no NORTE. Num
// PlaneGeometry, porém, `uv.y = 0` é a borda de BAIXO — o sul. Sem a inversão
// o mundo aparece de cabeça para baixo, e o pior é que fica plausível: o
// Atlântico continua parecendo o Atlântico.

const PLANO_VERT = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const RASTER_FRAG = /* glsl */ `
  precision highp float;
  uniform sampler2D uMap;
  uniform float uOpacity;
  uniform float uFade;
  varying vec2 vUv;

  void main() {
    vec4 c = texture2D(uMap, vec2(vUv.x, 1.0 - vUv.y));
    if (c.a < 0.05) discard;
    gl_FragColor = vec4(c.rgb, c.a * uOpacity * uFade);
    // A CONVERSAO DE VOLTA PARA sRGB, QUE FALTAVA.
    //
    // A textura e marcada como sRGB (carregarTextura), entao a GPU a decodifica
    // para linear na leitura. Um ShaderMaterial nao encodifica a saida sozinho:
    // sem este include, valor linear ia cru para uma tela que o le como sRGB, e
    // a imagem saia escura. Medido em 22/09/2026, mesma cena em Sao Paulo: o
    // globo (que ja tinha o include) devolvia (109, 102, 82) e o mapa plano
    // (46, 37, 26) -- de 2,3 a 3,2 vezes mais escuro, dependendo do canal.
    //
    // So aqui, e nao nos outros shaders do arquivo: as cores do vento, do
    // relevo e da noite foram escolhidas OLHANDO esta mesma tela, entao elas
    // ja estao calibradas no espaco em que saem.
    #include <colorspace_fragment>
  }
`;

/**
 * RELEVO E BATIMETRIA — o dado, sombreado.
 *
 * A textura é um atlas de tiles `terrarium`: cada pixel guarda a altitude real
 * em metros, codificada em RGB com deslocamento de 32.768. Isso é o que separa
 * este shader de uma imagem de relevo pronta — aqui o número existe, e por
 * isso dá para pintar o oceano por PROFUNDIDADE e a terra por ALTITUDE com a
 * mesma fonte, e responder "-4.128 m" quando alguém perguntar.
 *
 * A REPROJEÇÃO. Os tiles só existem em Mercator; o mapa é equirretangular. A
 * conversão é feita aqui, por pixel: a latitude do fragmento vira y de
 * Mercator e é isso que indexa o atlas. Fazer no shader evita reamostrar o
 * dado duas vezes — reprojetar na CPU e depois deixar a GPU interpolar
 * borraria detalhe que custou requisição.
 */
/**
 * O TILE DO MAPA DE BASE, com o relevo do dado de altitude.
 *
 * A luz vem do NOROESTE, que e a convencao cartografica -- e nao do Sol de
 * verdade: no mapa plano nao ha terminador, e sombra vinda do sul faz o olho
 * ler vale como montanha (relevo invertido).
 *
 * A normal chega pronta do servidor (server/relevoTiles.js), no referencial
 * leste/norte/cima. Alfa 0 e tile sem cobertura: ali nao ha sombra nenhuma,
 * em vez de uma superficie lisa inventada.
 */
const BASE_RELEVO_FRAG = /* glsl */ `
  precision highp float;
  uniform sampler2D uMap;
  uniform sampler2D uNormal;
  uniform float uTemNormal;
  uniform float uForca;
  uniform float uOpacity;
  uniform float uFade;
  varying vec2 vUv;

  void main() {
    vec2 uv = vec2(vUv.x, 1.0 - vUv.y);
    vec4 c = texture2D(uMap, uv);
    if (c.a < 0.05) discard;
    vec3 cor = c.rgb;
    if (uTemNormal > 0.5) {
      vec4 nm = texture2D(uNormal, uv);
      if (nm.a > 0.5) {
        vec3 n = normalize(vec3((nm.xy * 2.0 - 1.0) * uForca, max(nm.z * 2.0 - 1.0, 0.05)));
        // Sol a 315 graus (noroeste), 45 graus acima do horizonte.
        vec3 L = normalize(vec3(-0.5, 0.5, 0.707));
        float luz = clamp((dot(n, L) + 0.35) / 1.35, 0.0, 1.0);
        cor *= 0.55 + 0.9 * luz;
      }
    }
    gl_FragColor = vec4(cor, c.a * uOpacity * uFade);
    #include <colorspace_fragment>
  }
`;

const RELEVO_FRAG = /* glsl */ `
  precision highp float;
  uniform sampler2D uMap;
  uniform float uOpacity;
  uniform vec4 uAtlas;      // latN, latS, lngO, lngL cobertos pelo atlas
  uniform vec2 uPasso;      // tamanho de um texel, para o gradiente
  uniform float uExagero;   // exagero vertical do sombreamento
  varying vec2 vUv;
  const float PI = 3.14159265359;

  float mercY(float latGraus) {
    float l = clamp(latGraus, -85.0511, 85.0511);
    return 0.5 - log(tan(PI / 4.0 + radians(l) / 2.0)) / (2.0 * PI);
  }

  /** metros = (R·256 + G + B/256) − 32768 */
  float metros(vec2 uv) {
    vec3 c = texture2D(uMap, uv).rgb * 255.0;
    return (c.r * 256.0 + c.g + c.b / 256.0) - 32768.0;
  }

  void main() {
    // vUv está no plano equirretangular; vira lat/lng reais
    float lat = mix(uAtlas.y, uAtlas.x, vUv.y);
    float lng = mix(uAtlas.z, uAtlas.w, vUv.x);

    // ... e a latitude vira linha de Mercator dentro do atlas
    float y0 = mercY(uAtlas.x);
    float y1 = mercY(uAtlas.y);
    float v = (mercY(lat) - y0) / max(1e-9, y1 - y0);
    if (v < 0.0 || v > 1.0) discard;

    vec2 uv = vec2(vUv.x, v);
    float h = metros(uv);

    // Sombreamento por gradiente, luz do noroeste — a convenção cartográfica.
    // Vem depois da reprojeção de propósito: o gradiente é medido no atlas, que
    // é onde os texels são quadrados.
    float hx = metros(uv + vec2(uPasso.x, 0.0)) - metros(uv - vec2(uPasso.x, 0.0));
    float hy = metros(uv + vec2(0.0, uPasso.y)) - metros(uv - vec2(0.0, uPasso.y));
    vec3 n = normalize(vec3(-hx * uExagero, -hy * uExagero, 220.0));
    float luz = clamp(dot(n, normalize(vec3(-0.6, 0.6, 0.55))), 0.0, 1.0);

    vec3 cor;
    if (h < 0.0) {
      // BATIMETRIA. Faixa útil até ~-6.000 m; a raiz comprime o abissal, que é
      // quase todo o fundo do mar, e abre a plataforma continental — que é onde
      // a profundidade muda depressa e importa.
      float p = clamp(sqrt(min(-h, 6000.0) / 6000.0), 0.0, 1.0);
      cor = mix(vec3(0.42, 0.62, 0.74), vec3(0.02, 0.06, 0.16), p);
    } else {
      float p = clamp(h / 4500.0, 0.0, 1.0);
      cor = mix(vec3(0.20, 0.29, 0.22), vec3(0.52, 0.47, 0.40), sqrt(p));
      cor = mix(cor, vec3(0.93, 0.94, 0.96), smoothstep(0.62, 1.0, p));  // neve
    }

    cor *= 0.55 + luz * 0.75;
    // saida: direta -- a rampa hipsometrica deste shader e' escrita com
    // literais em espaco de exibicao, e o sombreado apenas os multiplica.
    // Nao ha ida ao linear a desfazer.
    gl_FragColor = vec4(cor, uOpacity);
  }
`;

const VENTO_FRAG = /* glsl */ `
  precision highp float;
  uniform sampler2D uMap;
  uniform float uOpacity;
  // A JANELA DE SIMULACAO em UV global: x0, y0, largura, altura.
  //
  // O PLANO COBRE O MUNDO INTEIRO (criarRaster usa MUNDO_W x MUNDO_H) e a
  // textura de rastro cobre so a janela desde 22/09/2026 -- entao ela vinha
  // sendo ESTICADA por todo o planeta. Medido na captura de 23/09 a 6,1 graus
  // de vista: janela de 0,0307 do mundo, ou seja ampliacao de 32x, e cada
  // particula virava uma mancha azul de ~50 px sobre a imagem de 10 m. O
  // escoamento tambem aparecia no lugar errado, o que era pior e menos obvio.
  //
  // Mundo inteiro e (0,0,1,1) e a conta vira identidade. Mesma correcao do
  // WIND_FRAG do globo (src/globe.ts).
  uniform vec4 uJanela;
  varying vec2 vUv;

  void main() {
    vec2 uvMundo = vec2(vUv.x, 1.0 - vUv.y);
    // fract em x porque a janela atravessa o antimeridiano no Pacifico; em y
    // nao, que ali nao ha volta.
    vec2 uv = vec2(fract(uvMundo.x - uJanela.x) / uJanela.z,
                   (uvMundo.y - uJanela.y) / uJanela.w);
    if (uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0) discard;

    vec4 c = texture2D(uMap, uv);
    if (c.a < 0.015) discard;

    // No globo havia um corte de limbo (esconder o que está de perfil) e um
    // corte polar (esconder o leque que a projeção cria nos polos). Aqui não
    // existe limbo: o mapa inteiro está de frente.
    //
    // O corte polar TAMBÉM sai, e de propósito. Na esfera o leque é artefato
    // de reprojeção; no mapa plano o esticamento é a projeção sendo honesta
    // sobre o que ela é. Esconder ali seria apagar dado real do Ártico, que é
    // justamente onde a corrente de jato importa.
    // saida: direta -- alvo de rastro do vento, ja composto em espaco de
    // exibicao. Mesma razao do WIND_FRAG do globo.
    gl_FragColor = vec4(c.rgb, c.a * uOpacity);
  }
`;

/**
 * Terminador dia/noite.
 *
 * Calculado por pixel a partir do ângulo zenital solar, em vez de simulado com
 * luz direcional como no globo — num plano não há normal que ajude. A conta é
 * a padrão de astronomia de posição:
 *
 *   cos(z) = sin(lat)·sin(δ) + cos(lat)·cos(δ)·cos(H)
 *
 * onde δ é a declinação solar e H o ângulo horário. O `smoothstep` reproduz o
 * crepúsculo: a sombra não tem borda de faca no planeta real.
 */
const NOITE_FRAG = /* glsl */ `
  precision highp float;
  uniform float uDecl;      // declinação solar, radianos
  uniform float uLngSol;    // longitude subsolar, radianos
  uniform float uForca;
  varying vec2 vUv;
  const float PI = 3.14159265359;

  void main() {
    float lat = (vUv.y - 0.5) * PI;          // -PI/2 .. PI/2
    float lng = (vUv.x - 0.5) * 2.0 * PI;    // -PI .. PI

    float cosZ = sin(lat) * sin(uDecl) + cos(lat) * cos(uDecl) * cos(lng - uLngSol);

    // -0.10 rad ~ -6 graus: o fim do crepúsculo civil.
    float luz = smoothstep(-0.18, 0.10, cosZ);
    float sombra = (1.0 - luz) * uForca;
    if (sombra < 0.01) discard;

    // saida: direta -- literal quase preto, escolhido olhando a tela, com a
    // sombra inteiramente no alfa. Nao ha cor calculada em linear aqui.
    gl_FragColor = vec4(0.01, 0.02, 0.05, sombra);
  }
`;

/** Discos dos marcadores: sismo, foco de calor, estação, hospital. */
const PONTO_VERT = /* glsl */ `
  precision highp float;
  attribute float aTam;
  attribute vec3 aCor;
  uniform float uEscala;
  varying vec3 vCor;
  void main() {
    vCor = aCor;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    gl_PointSize = aTam * uEscala;
  }
`;

const PONTO_FRAG = /* glsl */ `
  precision highp float;
  varying vec3 vCor;
  void main() {
    vec2 d = gl_PointCoord - 0.5;
    float r = length(d) * 2.0;
    if (r > 1.0) discard;
    // núcleo sólido com borda suave: legível a 6 px, sem serrilhado a 60
    float a = 1.0 - smoothstep(0.72, 1.0, r);
    float brilho = 1.0 - smoothstep(0.0, 0.55, r);
    // saida: direta -- vCor e' atributo de vertice preenchido em espaco de
    // exibicao; o mapa plano nao chama sRGBparaLinear em lugar nenhum.
    gl_FragColor = vec4(vCor + brilho * 0.35, a);
  }
`;

// -----------------------------------------------------------------------------

interface CamadaRaster {
  malhas: THREE.Mesh[];
  material: THREE.ShaderMaterial;
  visivel(on: boolean): void;
}

interface ItemTile {
  z: number;
  malhas: THREE.Mesh[];
  material: THREE.ShaderMaterial;
  tex: THREE.Texture | null;
  /** normal do relevo, só nos tiles do mapa de base */
  normal?: THREE.Texture | null;
  /** 0 a 1: quanto do tile já entrou (ver entrarTiles) */
  entrada?: number;
}

// A rampa de brasa do fogo mora agora em `src/marcadores/glifos.ts`, junto
// com a regra de tamanho e a legenda -- uma tabela só para os dois motores.

export class MapEngine implements MotorGeo {
  private renderer: THREE.WebGLRenderer | null = null;
  private scene = new THREE.Scene();
  private camera = new THREE.OrthographicCamera(-180, 180, 90, -90, -100, 100);
  private raf = 0;
  private disposed = false;
  /** todos os ouvintes deste motor; ver src/ouvintes.ts */
  private ouvintes = new AbortController();

  private vista: Vista = { lng: -48, lat: -15, alturaGraus: 120 };
  private largura = 1;
  private altura = 1;
  private ro: ResizeObserver | null = null;
  private aoRedimensionar: (() => void) | null = null;

  private time = new Date();
  private dayNight = true;
  private girando = false;

  // camadas raster, de baixo para cima
  private base: CamadaRaster | null = null;
  private noite: CamadaRaster | null = null;
  private imagem: CamadaRaster | null = null;
  private correntes: CamadaRaster | null = null;
  private vento: CamadaRaster | null = null;

  private imgTex: THREE.Texture | null = null;
  private imgFade = 0;
  private imgToken = 0;
  private imgOpacidade = 0.9;

  // pirâmide de tiles
  private geoTile = new THREE.PlaneGeometry(1, 1, 1, 1);
  private tiles = new Map<string, ItemTile>();
  // O MAPA DE BASE POR TILES: a mesma fonte do globo (Sentinel-2, ~10 m), uma
  // pirâmide própria, acima da textura única e abaixo da noite.
  private tilesBase = new Map<string, ItemTile>();
  private nivelBase = -1;
  private nivelBaseAnterior = -1;
  /** o nivel atual da base esta inteiro? decide quem mais desenha */
  private baseCompleta = false;
  private camadaTile: string | null = null;
  private nivelAtual = -1;
  private nivelAnterior = -1;
  private assentar: number | null = null;

  // relevo e batimetria
  private relevo: CamadaRaster | null = null;
  private relevoOn = false;
  private relevoTex: THREE.Texture | null = null;
  private relevoChave = "";
  private relevoToken = 0;
  /** amostras de altitude do atlas atual, para responder em metros */
  private relevoAmostra: {
    dados: Uint8ClampedArray; w: number; h: number;
    latN: number; latS: number; lngO: number; lngL: number;
  } | null = null;

  private windGPU: WindGPU | null = null;
  private windGrid: WindGrid | null = null;
  private windOn = false;
  private densidadeVento = 1;
  /** opacidade pedida pela interface; ver setWindOpacity */
  private opacidadeVento = 0.85;
  /** recorte atual da simulação; começa no mundo inteiro */
  private janelaVento: Janela = { x: 0, y: 0, w: 1, h: 1 };

  private currentGPU: WindGPU | null = null;
  private currentGrid: WindGrid | null = null;
  private currentsOn = false;

  // camadas vetoriais
  /**
   * AS FRONTEIRAS EM PIRÂMIDE, as mesmas do globo (src/fronteiras.ts). Antes
   * era uma coleção única de países em 110m: sem estados, e quilômetros fora
   * da costa assim que se aproximava.
   */
  private fronteiras: FronteirasGlobo | null = null;
  /** as estradas do OpenStreetMap; ver src/estradas.ts */
  private estradas: FronteirasGlobo | null = null;
  /** as ÁREAS do OpenStreetMap; mesmo tile do globo, ver src/areasGlobo.ts */
  private areas: AreasGlobo | null = null;
  private areasOn = true;
  /** O campo do GFS que a pirâmide de imagem está mostrando, quando é campo. */
  private campoEmTiles: CampoEmTiles | null = null;
  /** O que o painel de referências deixou na tela (src/referencias.ts). */
  private referencias: EstadoDeReferencias = REFERENCIAS_PADRAO;
  private isobaras: THREE.LineSegments | null = null;
  private isobarData: IsobarSet | null = null;
  private isobarsOn = false;

  private pontos: THREE.Points | null = null;
  /** os marcadores de ocorrência, com glifo por fenômeno (src/marcadores) */
  private marcadores: THREE.Points | null = null;
  private marcador: THREE.Points | null = null;

  private rawQuakes: Quake[] = [];
  private rawFires: Fire[] = [];
  private rawOpenAQ: any[] = [];
  private rawHospitals: any[] = [];
  // PARIDADE COM O GLOBO: estações e ciclones existiam só lá.
  private rawEstacoes: any[] = [];
  private rawCiclones: any[] = [];
  private rawExtremos: any[] = [];
  /** a lista desenhada, para diagnóstico */
  private marcas: Marcador[] = [];
  private clickTarget: { lat: number; lng: number } | null = null;

  private clickFn: ((lat: number, lng: number) => void) | null = null;
  private hoverFn: ((p: { lat: number; lng: number } | null) => void) | null = null;
  private noticeFn: ((msg: string | null) => void) | null = null;
  private statsFn: ((s: FrameStats) => void) | null = null;

  readonly perf = new PerfMonitor();
  private baseDpr = 1;
  private relogio = 0;
  private pausado = false;
  private quadrosCedidos = 0;

  // ------------------------------------------------------------------ ciclo

  mount(container: HTMLElement) {

    // RENDERER PERMANENTE DA SUPERFÍCIE "mapa". (E6.1)
    //
    // Era `new THREE.WebGLRenderer(...)` aqui, e isto roda a cada `mount` --
    // ou seja, a cada troca entre globo e mapa em `GlobeViewport`, que
    // constrói um motor novo. Cada troca gastava um contexto WebGL do
    // orçamento da aba, e o navegador nega por volta do décimo sexto.
    this.baseDpr = window.devicePixelRatio || 1;
    const rnd = tomarRenderizador(this, 'mapa', { alpha: true, corDeFundo: 0x04060a,
      pixelRatio: Math.min(this.baseDpr, TIERS[this.perf.tier].dpr) });
    rnd.domElement.style.display = "block";
    rnd.domElement.style.width = "100%";
    rnd.domElement.style.height = "100%";
    rnd.domElement.style.touchAction = "none";
    container.appendChild(rnd.domElement);
    this.renderer = rnd;

    this.perf.onTierChange((t) => {
      rnd.setPixelRatio(Math.min(this.baseDpr, TIERS[t].dpr));
      const q = TIERS[t];
      this.windGPU?.resize(q.trail, this.particulasAlvo(q.particles), q.fadeEvery);
    });

    this.criarBase();
    this.atualizarBase();
    this.criarNoite();

    const medir = () => {
      if (this.disposed || !this.renderer) return;
      this.largura = container.clientWidth || window.innerWidth;
      this.altura = container.clientHeight || window.innerHeight;
      this.renderer.setSize(this.largura, this.altura, false);
      this.ajustarCamera();
    };
    medir();
    requestAnimationFrame(medir);
    this.ro = new ResizeObserver(medir);
    this.ro.observe(container);
    this.aoRedimensionar = medir;
    window.addEventListener("resize", medir);

    this.ligarGestos(rnd.domElement);
    this.aplicarSol();
    this.carregarFronteiras();
    this.loop();
  }

  private loop() {
    let prev = 0;
    const passo = (t: number) => {
      if (this.disposed) return;

      // SUPERFÍCIE COBERTA NÃO DESENHA. (E6.2/E6.6)
      //
      // O painel do bloco abre por cima do mapa e o cobre inteiro. Sem esta
      // pergunta, o mapa continuava desenhando sessenta quadros por segundo de
      // uma imagem que ninguém vê -- disputando a MESMA placa com a superfície
      // que está na frente. O laço continua vivo para não perder gestos e para
      // voltar sem recarregar nada.
      if (!deveDesenhar('mapa')) { this.raf = requestAnimationFrame(passo); return; }

      this.perf.begin();
      const dt = prev ? Math.min((t - prev) / 1000, 0.05) : 0;
      prev = t;
      this.relogio += dt;

      if (this.girando) {
        this.vista.lng = enrolarLng(this.vista.lng + dt * 3);
        this.ajustarCamera();
      }

      // Aparecimento da imagem: os mesmos 400 ms do globo. Trocar de camada com
      // corte seco parece falha de carregamento.
      if (this.imagem && this.imgFade < 1 && this.imgTex) {
        this.imgFade = Math.min(1, this.imgFade + dt * 2.5);
        this.imagem.material.uniforms.uFade.value = this.imgFade;
      }

      // A ENTRADA DOS TILES, a mesma do globo (src/piramideGlobo.ts): o tile
      // sobe de transparente a opaco por cima do nível grosso, em vez de
      // aparecer inteiro num quadro. Sem isto, durante o zoom a tela vira um
      // mosaico de quadrados nítidos e borrados.
      this.entrarTiles(dt);

      // GPU CEDIDA AO MODELO DE LINGUAGEM.
      //
      // Enquanto o LLM baixa ou gera, a simulação de partículas para por
      // completo e o desenho cai para ~8 quadros por segundo. O mapa continua
      // respondendo ao mouse, mas devolve quase toda a placa para quem precisa
      // dela. Ver `setPausado` em src/tipos.ts.
      if (this.pausado) {
        this.quadrosCedidos++;
        if (this.quadrosCedidos % 8 === 0 && this.renderer) {
          this.renderer.render(this.scene, this.camera);
        }
        this.perf.end(t, this.renderer ?? undefined);
        this.raf = requestAnimationFrame(passo);
        return;
      }

      // O WindGPU alterna entre dois alvos de render a cada quadro (ping-pong),
      // então `texture` devolve um objeto DIFERENTE toda vez. Sem reapontar o
      // uniform, o plano ficaria amarrado ao alvo de um quadro só e o rastro
      // pararia — ou pior, piscaria a 30 Hz entre dois estados.
      if (this.windOn && this.windGPU && this.windGrid) {
        this.windGPU.step(dt);
        if (this.vento) this.vento.material.uniforms.uMap.value = this.windGPU.texture;
      }
      if (this.currentsOn && this.currentGPU && this.currentGrid) {
        this.currentGPU.step(dt);
        if (this.correntes) this.correntes.material.uniforms.uMap.value = this.currentGPU.texture;
      }

      // Os glifos animam: o sismo pulsa, o ciclone gira, o fogo tremula. O
      // relógio é o mesmo do resto da cena.
      if (this.marcadores) {
        (this.marcadores.material as THREE.ShaderMaterial).uniforms.uTempo.value = this.relogio;
      }

      if (this.renderer) this.renderer.render(this.scene, this.camera);
      this.perf.end(t, this.renderer ?? undefined);
      if (this.statsFn) this.statsFn(this.perf.stats);
      contarQuadro('mapa');
      this.raf = requestAnimationFrame(passo);
    };
    this.raf = requestAnimationFrame(passo);
  }

  // ----------------------------------------------------------------- câmera

  private ajustarCamera() {
    const aspecto = this.largura / Math.max(1, this.altura);
    this.vista = travarVista(this.vista, aspecto);

    const gh = this.vista.alturaGraus;
    const gw = larguraGraus(gh, aspecto);

    this.camera.left = -gw / 2;
    this.camera.right = gw / 2;
    this.camera.top = gh / 2;
    this.camera.bottom = -gh / 2;
    this.camera.position.set(this.vista.lng, this.vista.lat, 10);
    this.camera.updateProjectionMatrix();

    // Marcadores encolhem com o zoom se o tamanho for em unidades de mundo, e
    // incham se for em pixel puro. A escala amarra ao tamanho do pixel: um
    // sismo tem o mesmo peso visual perto e longe.
    const escala = Math.min(3, Math.max(0.55, 90 / gh));
    for (const p of [this.pontos, this.marcador]) {
      if (p) (p.material as THREE.ShaderMaterial).uniforms.uEscala.value = escala;
    }
    // OS MARCADORES NÃO ENTRAM NESSA ESCALA, e a razão é que eles já são
    // medidos em PIXELS -- o glifo tem tamanho de tela por definição. Aplicar
    // a escala do zoom os inflava: um ciclone de 72 px virava 216 px ao
    // aproximar, tapando a costa que ele deveria situar (captura de
    // 23/09/2026). O que entra aqui é só a densidade de tela.
    if (this.marcadores) {
      (this.marcadores.material as THREE.ShaderMaterial).uniforms.uEscala.value =
        this.renderer?.getPixelRatio() ?? 1;
    }

    this.agendarAssentamento();
  }

  /**
   * Tiles, relevo e janela do vento só são refeitos quando a vista PARA.
   *
   * Refazer durante o arrasto pediria uma pilha de tiles por quadro e
   * apagaria o rastro do vento continuamente. Durante o movimento tudo que
   * está na tela continua correto — o que já foi carregado está ancorado em
   * coordenada de mundo e acompanha o mapa. O que muda ao parar é só a
   * RESOLUÇÃO.
   */
  private agendarAssentamento() {
    if (this.assentar != null) window.clearTimeout(this.assentar);
    this.assentar = window.setTimeout(() => {
      this.assentar = null;
      if (this.disposed) return;
      this.atualizarTiles();
      this.atualizarBase();
      this.atualizarFronteiras();
      this.atualizarJanelaVento();
      if (this.relevoOn) void this.atualizarRelevo();
    }, 180);
  }

  /**
   * Amarra a simulação de partículas à região visível.
   *
   * Com uma folga de 15% em volta: sem ela, uma partícula que entra pela borda
   * nasceria exatamente ali, visivelmente, em vez de já chegar em movimento.
   */
  private atualizarJanelaVento() {
    if (!this.windGPU) return;

    const aspecto = this.largura / Math.max(1, this.altura);
    const nova = janelaDaVista(this.vista, aspecto);

    // Só rejanela quando vale a pena: trocar apaga o rastro, e o plano do vento
    // está ancorado em coordenada de mundo, então um ajuste pequeno de câmera
    // não torna a janela atual errada. Sem este teste, cada passo de roda
    // limpava o rastro e a tela piscava durante todo o zoom.
    if (!mudouBastante(this.janelaVento, nova)) return;

    this.janelaVento = nova;

    // A JANELA VAI PARA OS DOIS LADOS: a simulacao E o plano que a exibe.
    // Faltava o segundo, e por isso a textura de rastro vinha sendo esticada
    // pelo mundo inteiro. Ver o comentario do uJanela em VENTO_FRAG.
    for (const par of [
      [this.windGPU, this.vento] as const,
      [this.currentGPU, this.correntes] as const,
    ]) {
      const [gpu, camada] = par;
      if (!gpu) continue;
      gpu.setJanela(nova.x, nova.y, nova.w, nova.h);
      gpu.escalaPonto = 1;
      const u = camada?.material.uniforms.uJanela;
      if (u) (u.value as THREE.Vector4).set(nova.x, nova.y, nova.w, nova.h);
    }

    // O TAMANHO DO PONTO NÃO DEPENDE MAIS DO ZOOM.
    //
    // Havia aqui um encolhimento progressivo, pedido quando a partícula virava
    // um quadrado gigante ao aproximar. Aquilo era sintoma da textura de rastro
    // do mundo inteiro sendo ampliada 17 vezes — a janela resolveu na raiz, e
    // manter o encolhimento passou a ser justamente o contrário do que se quer:
    // a partícula tem que ter a mesma cara em qualquer zoom.
    // (o escalaPonto de fato e aplicado no laco acima, para os dois campos)
  }

  flyTo(lat: number, lng: number, altitude?: number) {
    this.vista.lat = lat;
    this.vista.lng = enrolarLng(lng);
    // O globo recebe `altitude` em raios; aqui o análogo é a altura em graus.
    // 1.6 (o padrão de lá) vira uma vista regional de ~28°.
    if (altitude != null) this.vista.alturaGraus = Math.min(180, Math.max(ALTURA_MIN, altitude * 17.5));
    this.ajustarCamera();
  }

  // ----------------------------------------------------------------- gestos

  private ligarGestos(el: HTMLElement) {
    const ouvir = ouvinteCom(el, this.ouvintes.signal);
    let arrastando = false;
    let px = 0, py = 0, andou = 0;
    let id = -1;

    ouvir("pointerdown", (e) => {
      if (e.button !== 0) return;
      arrastando = true; andou = 0;
      px = e.clientX; py = e.clientY; id = e.pointerId;
      el.setPointerCapture(id);
    });

    ouvir("pointermove", (e) => {
      // A COORDENADA SOB O PONTEIRO sai ANTES do retorno por não estar
      // arrastando. No mapa plano ela é barata — `daTela` é uma conta de
      // proporção, sem raio nem esfera — e ela precisa continuar valendo
      // durante o arrasto: quem puxa o mapa e para com o cursor sobre um
      // ciclone quer ler o ciclone, não esperar soltar o botão.
      el.style.cursor = "crosshair";
      if (this.hoverFn) {
        const rr = el.getBoundingClientRect();
        const dentro =
          e.clientX >= rr.left && e.clientX <= rr.right &&
          e.clientY >= rr.top && e.clientY <= rr.bottom;
        this.hoverFn(
          dentro
            ? daTela(e.clientX - rr.left, e.clientY - rr.top, this.largura, this.altura, this.vista)
            : null,
        );
      }

      if (!arrastando) return;
      const dx = e.clientX - px, dy = e.clientY - py;
      px = e.clientX; py = e.clientY;
      andou += Math.abs(dx) + Math.abs(dy);

      const aspecto = this.largura / Math.max(1, this.altura);
      const gw = larguraGraus(this.vista.alturaGraus, aspecto);
      this.vista.lng -= (dx / Math.max(1, this.largura)) * gw;
      this.vista.lat += (dy / Math.max(1, this.altura)) * this.vista.alturaGraus;
      this.ajustarCamera();
    });

    const soltar = (e: PointerEvent) => {
      if (!arrastando) return;
      arrastando = false;
      try { el.releasePointerCapture(id); } catch { /* já solto */ }

      // Arrastar o mapa não é clicar nele. Sem este limiar, todo pan termina
      // abrindo a sonda num ponto que o usuário nunca escolheu.
      if (andou > 5) return;
      const r = el.getBoundingClientRect();
      const g = daTela(e.clientX - r.left, e.clientY - r.top, this.largura, this.altura, this.vista);
      this.clickFn?.(g.lat, g.lng);
    };
    ouvir("pointerup", soltar);
    ouvir("pointercancel", () => { arrastando = false; });
    ouvir("pointerleave", () => {
      this.hoverFn?.(null);
      el.style.cursor = "";
    });

    // O MESMO SEGUNDO VERBO DO GLOBO. Uma interação que existe num motor e não
    // no outro é pior que não existir em nenhum: a pessoa aprende o gesto e
    // ele falha metade das vezes, sem explicação.
    ouvir("dblclick", (e) => {
      const r = el.getBoundingClientRect();
      const g = daTela(e.clientX - r.left, e.clientY - r.top, this.largura, this.altura, this.vista);
      // NÃO passa por `flyTo`: aquele método recebe altitude em RAIOS de globo
      // e a multiplica por 17,5 para virar graus. Mandar graus para ele daria
      // um salto de 17 vezes o pretendido — o mapa pularia para o hemisfério
      // inteiro a cada duplo clique.
      this.vista.lat = g.lat;
      this.vista.lng = enrolarLng(g.lng);
      this.vista.alturaGraus = Math.max(ALTURA_MIN, this.vista.alturaGraus * 0.5);
      this.ajustarCamera();
    });

    ouvir("wheel", (e) => {
      e.preventDefault();
      const r = el.getBoundingClientRect();
      const antes = daTela(e.clientX - r.left, e.clientY - r.top, this.largura, this.altura, this.vista);

      this.vista.alturaGraus = aplicarZoom(this.vista.alturaGraus, e.deltaY > 0 ? 1 : -1);
      this.ajustarCamera();

      // ZOOM ANCORADO NO CURSOR. Sem isto o mapa aproxima no centro da tela e o
      // lugar que a pessoa estava mirando escapa para fora — a diferença entre
      // um mapa que obedece e um que precisa ser corrigido a cada passo.
      const depois = daTela(e.clientX - r.left, e.clientY - r.top, this.largura, this.altura, this.vista);
      this.vista.lng += enrolarLng(antes.lng - depois.lng);
      this.vista.lat += antes.lat - depois.lat;
      this.ajustarCamera();
    }, { passive: false });
  }

  // ---------------------------------------------------------------- rasters

  /** Cria as três cópias lado a lado de uma camada de imagem. */
  private criarRaster(material: THREE.ShaderMaterial, z: number): CamadaRaster {
    const geo = new THREE.PlaneGeometry(MUNDO_W, MUNDO_H, 1, 1);
    const malhas = COPIAS.map((dx) => {
      const m = new THREE.Mesh(geo, material);
      m.position.set(dx, 0, z);
      m.renderOrder = z;
      this.scene.add(m);
      return m;
    });
    return {
      malhas, material,
      visivel: (on: boolean) => { for (const m of malhas) m.visible = on; },
    };
  }

  private criarBase() {
    const mat = new THREE.ShaderMaterial({
      uniforms: { uMap: { value: null }, uOpacity: { value: 1 }, uFade: { value: 1 } },
      vertexShader: PLANO_VERT, fragmentShader: RASTER_FRAG,
      transparent: false, depthWrite: false, depthTest: false,
    });
    this.base = this.criarRaster(mat, 0);
    this.carregarTextura(TEX_BASE, (tex) => { mat.uniforms.uMap.value = tex; });
  }

  private criarNoite() {
    const mat = new THREE.ShaderMaterial({
      uniforms: { uDecl: { value: 0 }, uLngSol: { value: 0 }, uForca: { value: 0.72 } },
      vertexShader: PLANO_VERT, fragmentShader: NOITE_FRAG,
      transparent: true, depthWrite: false, depthTest: false,
    });
    this.noite = this.criarRaster(mat, 1);
  }

  private carregarTextura(url: string, aplicar: (t: THREE.Texture) => void) {
    new THREE.TextureLoader().load(url, (tex) => {
      if (this.disposed) { tex.dispose(); return; }
      if (!tex.image || tex.image.width <= 0 || tex.image.height <= 0) { tex.dispose(); return; }
      tex.flipY = false;
      tex.colorSpace = THREE.SRGBColorSpace;
      tex.wrapS = THREE.RepeatWrapping;
      tex.wrapT = THREE.ClampToEdgeWrapping;
      tex.minFilter = THREE.LinearMipmapLinearFilter;
      tex.magFilter = THREE.LinearFilter;
      tex.generateMipmaps = true;
      const cap = this.renderer?.capabilities;
      if (cap) tex.anisotropy = Math.min(8, cap.getMaxAnisotropy());
      aplicar(tex);
    }, undefined, () => { /* sem textura, a camada fica invisível */ });
  }

  setBase(estilo: "day" | "night") {
    if (!this.base) return;
    this.carregarTextura(estilo === "night" ? TEX_NOITE : TEX_BASE,
      (tex) => { this.base!.material.uniforms.uMap.value = tex; });
  }

  /**
   * TUDO POR TILES DESDE 15/10/2026.
   *
   * Camadas do GIBS (`sst`, `MODIS_...`) vêm por tiles: o servidor recorta a
   * região pedida e a resolução acompanha o zoom. Os campos do GFS iam como
   * UMA imagem global, com o argumento de que recortá-los não acrescentaria
   * detalhe -- a grade é de 0,25°. O detalhe do DADO não muda, de fato; o que
   * muda é onde a COR é decidida. Na imagem global a borda de uma classe
   * (chuva, WBGT) é decidida por célula de 28 km e esticada pela GPU, e de
   * perto vira escada borrada. No tile ela é decidida no pixel, sobre o valor
   * interpolado (server/campoTiles.js), e a grade é baixada UMA vez no
   * servidor -- os tiles não gastam cota.
   *
   * A URL pronta (`/api/fields/...`) continua sendo o contrato com o painel;
   * src/campoTiles.ts a lê. Uma URL que não seja de campo ainda vai como
   * imagem única.
   */
  setImagery(id: string | null, date: Date, opacity = 0.9) {
    this.imgToken++;
    this.imgOpacidade = opacity;

    if (!id) {
      this.imagem?.visivel(false);
      this.imgFade = 0;
      this.camadaTile = null;
      this.limparTiles();
      return;
    }

    const campo = lerUrlDeCampo(id);
    if (campo) {
      this.imagem?.visivel(false);
      const nova = `campo:${chaveDoCampo(campo)}`;
      if (nova !== this.camadaTile) {
        this.camadaTile = nova;
        this.campoEmTiles = campo;
        this.limparTiles();
      }
      this.atualizarTiles();
      return;
    }

    if (id.startsWith("/")) {
      this.camadaTile = null;
      this.limparTiles();
      this.imagemUnica(id, opacity);
      return;
    }

    this.imagem?.visivel(false);
    const dia = date.toISOString().slice(0, 10);
    const nova = `${id}|${dia}`;
    if (nova !== this.camadaTile) {
      this.camadaTile = nova;
      this.limparTiles();
    }
    this.atualizarTiles();
  }

  private imagemUnica(url: string, opacity: number) {
    if (!this.imagem) {
      const mat = new THREE.ShaderMaterial({
        uniforms: { uMap: { value: null }, uOpacity: { value: opacity }, uFade: { value: 0 } },
        vertexShader: PLANO_VERT, fragmentShader: RASTER_FRAG,
        transparent: true, depthWrite: false, depthTest: false,
      });
      this.imagem = this.criarRaster(mat, 2);
      this.imagem.visivel(false);
    }
    this.imagem.material.uniforms.uOpacity.value = opacity;

    const meu = this.imgToken;
    this.carregarTextura(url, (tex) => {
      if (meu !== this.imgToken || !this.imagem) { tex.dispose(); return; }
      this.imgTex?.dispose();
      this.imgTex = tex;
      this.imagem.material.uniforms.uMap.value = tex;
      this.imagem.visivel(true);
      this.imgFade = 0;
    });
  }

  setImageryOpacity(o: number) {
    this.imgOpacidade = o;
    if (this.imagem) this.imagem.material.uniforms.uOpacity.value = o;
    for (const t of this.tiles.values()) t.material.uniforms.uOpacity.value = o;
  }

  // -------------------------------------------------------------- pirâmide

  /**
   * Pede os tiles do nível certo para a vista atual.
   *
   * O NÍVEL 0 FICA SEMPRE CARREGADO. São dois tiles, e eles são o piso: sem
   * eles, cada mudança de zoom abriria buracos pretos até o nível novo chegar.
   * Dois tiles permanentes custam menos que o susto.
   *
   * O nível anterior também sobrevive até o novo estar completo. Trocar de
   * nível é a operação mais visível de um mapa por tiles, e a diferença entre
   * "carregou" e "piscou" está aqui.
   */
  private atualizarTiles() {
    if (!this.camadaTile) return;

    const aspecto = this.largura / Math.max(1, this.altura);
    const gw = larguraGraus(this.vista.alturaGraus, aspecto);
    const meia = this.vista.alturaGraus / 2;

    const ehCampo = this.camadaTile.startsWith("campo:");
    const { z, lista } = planoDeTiles(
      this.vista.lng - gw / 2, this.vista.lat - meia,
      this.vista.lng + gw / 2, this.vista.lat + meia,
      gw, this.largura, this.renderer?.getPixelRatio() ?? 1, ehCampo ? FONTE_CAMPO : undefined,
    );
    // Degraus de reserva sobre a vista: seguram a borda num arrasto (ver
    // tilesDeReserva em src/tiles.ts).
    const reserva = tilesDeReserva(this.vista.lng - gw / 2, this.vista.lat - meia, this.vista.lng + gw / 2, this.vista.lat + meia, z);
    const alvo = [...tilesEm(-180, -90, 180, 90, 0), ...reserva, ...lista];

    const querido = new Set(alvo.map((t) => t.chave));
    for (const t of alvo) if (!this.tiles.has(t.chave)) this.pedirTile(t);

    // Descarta o que saiu de vista, menos o nível 0 e o nível anterior, que
    // seguram a imagem enquanto o novo carrega.
    const guardar = new Set([0, z, this.nivelAnterior]);
    for (const [chave, item] of this.tiles) {
      if (querido.has(chave)) continue;
      if (guardar.has(item.z) && item.z !== z) continue;
      this.descartarTile(chave);
    }
    if (z !== this.nivelAtual) { this.nivelAnterior = this.nivelAtual; this.nivelAtual = z; }
  }

  private pedirTile(t: Tile) {
    const camada = this.camadaTile;
    if (!camada) return;
    const [id, dia] = camada.split("|");

    const mat = new THREE.ShaderMaterial({
      uniforms: { uMap: { value: null }, uOpacity: { value: this.imgOpacidade }, uFade: { value: 0 } },
      vertexShader: PLANO_VERT, fragmentShader: RASTER_FRAG,
      transparent: true, depthWrite: false, depthTest: false,
    });

    const lado = t.leste - t.oeste;
    const malhas = COPIAS.map((dx) => {
      const m = new THREE.Mesh(this.geoTile, mat);
      m.scale.set(lado, t.norte - t.sul, 1);
      m.position.set((t.oeste + t.leste) / 2 + dx, (t.sul + t.norte) / 2, 2);
      // Nível mais fino desenha por cima do mais grosso. Sem esta ordem, o
      // nível 0 poderia cobrir o detalhe que acabou de chegar.
      m.renderOrder = 2 + t.z * 0.01;
      m.visible = false;
      this.scene.add(m);
      return m;
    });

    const item: ItemTile = { z: t.z, malhas, material: mat, tex: null };
    this.tiles.set(t.chave, item);

    const url = camada.startsWith("campo:") && this.campoEmTiles
      ? urlDoTileDeCampo(this.campoEmTiles, t)
      : `/api/tile/${id}/${t.z}/${t.y}/${t.x}?date=${dia}`;
    this.carregarTextura(url, (tex) => {
      if (this.tiles.get(t.chave) !== item || camada !== this.camadaTile) { tex.dispose(); return; }
      item.tex = tex;
      mat.uniforms.uMap.value = tex;
      for (const m of item.malhas) m.visible = true;
    });
  }

  // -------------------------------------------------------- mapa de base

  /**
   * A pirâmide do mapa de base. Mesma política da pirâmide de imagem (nível 0
   * sempre, nível anterior até o novo chegar), outra fonte: 256 px e nível 13.
   * Não depende de camada escolhida -- a base existe sempre.
   */
  private atualizarBase() {
    const aspecto = this.largura / Math.max(1, this.altura);
    const gw = larguraGraus(this.vista.alturaGraus, aspecto);
    const meia = this.vista.alturaGraus / 2;
    const { z, lista } = planoDeTiles(
      this.vista.lng - gw / 2, this.vista.lat - meia,
      this.vista.lng + gw / 2, this.vista.lat + meia,
      gw, this.largura, this.renderer?.getPixelRatio() ?? 1, BASE_FONTE,
    );
    const reserva = tilesDeReserva(this.vista.lng - gw / 2, this.vista.lat - meia, this.vista.lng + gw / 2, this.vista.lat + meia, z);
    const alvo = [...tilesEm(-180, -90, 180, 90, 0), ...reserva, ...lista];
    const querido = new Set(alvo.map((t) => t.chave));
    for (const t of alvo) if (!this.tilesBase.has(t.chave)) this.pedirTileBase(t);
    // O nível grosso segura a imagem enquanto o fino não terminou de entrar.
    const novoPronto = alvo.filter((t) => t.z === z)
      .every((t) => { const i = this.tilesBase.get(t.chave); return !!i?.tex && (i.entrada ?? 0) >= 1; });
    const guardar = new Set([0, z, this.nivelBaseAnterior]);
    for (const [chave, item] of this.tilesBase) {
      if (querido.has(chave)) continue;
      if (guardar.has(item.z) && item.z !== z) continue;
      if (!novoPronto && item.z < z) continue;
      this.descartarDe(this.tilesBase, chave);
    }
    if (z !== this.nivelBase) { this.nivelBaseAnterior = this.nivelBase; this.nivelBase = z; }
    this.baseCompleta = novoPronto;
    this.aplicarVisibilidadeDaBase();
  }

  /**
   * A RESERVA PARA DE DESENHAR QUANDO O NÍVEL ATUAL ESTÁ INTEIRO.
   *
   * O mesmo defeito e a mesma correção do globo (ver aplicarVisibilidade em
   * src/piramideGlobo.ts), e aqui o desperdício é MAIOR: no plano cada tile
   * tem três cópias (o mundo que se repete, ver COPIAS), então os dois tiles
   * do nível 0 são seis malhas de tela cheia desenhadas por baixo de uma
   * camada que já as cobre inteiras. Os tiles continuam VIVOS: o que se
   * economiza é desenho, não memória.
   */
  private aplicarVisibilidadeDaBase() {
    const z = this.nivelBase;
    for (const item of this.tilesBase.values()) {
      const reserva = item.z !== z;
      const mostrar = !!item.tex && (!reserva || !this.baseCompleta);
      for (const m of item.malhas) m.visible = mostrar;
    }
  }

  private pedirTileBase(t: Tile) {
    const mat = new THREE.ShaderMaterial({
      uniforms: { uMap: { value: null }, uOpacity: { value: 1 }, uFade: { value: 0 },
        uNormal: { value: null }, uTemNormal: { value: 0 }, uForca: { value: 2.2 } },
      vertexShader: PLANO_VERT, fragmentShader: BASE_RELEVO_FRAG,
      // Transparente porque ENTRA: ver entrarTiles.
      transparent: true, depthWrite: false, depthTest: false,
    });
    const lado = t.leste - t.oeste;
    const malhas = COPIAS.map((dx) => {
      const m = new THREE.Mesh(this.geoTile, mat);
      m.scale.set(lado, t.norte - t.sul, 1);
      m.position.set((t.oeste + t.leste) / 2 + dx, (t.sul + t.norte) / 2, 0.5);
      // Entre a textura única (0) e a noite (1): o nível fino por cima do grosso.
      m.renderOrder = 0.1 + t.z * 0.05;
      m.visible = false;
      this.scene.add(m);
      return m;
    });
    const item: ItemTile = { z: t.z, malhas, material: mat, tex: null };
    this.tilesBase.set(t.chave, item);
    this.carregarTextura(urlDaBase(t), (tex) => {
      if (this.tilesBase.get(t.chave) !== item) { tex.dispose(); return; }
      item.tex = tex;
      mat.uniforms.uMap.value = tex;
      // NAO E `visible = true` DIRETO: um tile de reserva que chega depois
      // do nivel atual ficar completo nao deve voltar a desenhar.
      this.aplicarVisibilidadeDaBase();
    });
    // O RELEVO VEM DEPOIS, numa fila de duas por vez (ver src/mapaBase.ts):
    // ele é melhoria, e a imagem não pode esperar por ele.
    if (t.z >= NIVEL_MINIMO_DA_NORMAL) {
      pedirNormal(t, () => this.tilesBase.get(t.chave) === item, (nm) => {
        item.normal = nm;
        mat.uniforms.uNormal.value = nm;
        mat.uniforms.uTemNormal.value = 1;
      });
    }
  }

  /** Avança a entrada dos tiles das duas pirâmides (base e imagem). */
  private entrarTiles(dt: number) {
    for (const mapa of [this.tilesBase, this.tiles]) {
      for (const item of mapa.values()) {
        if (!item.tex || (item.entrada ?? 0) >= 1) continue;
        item.entrada = avancarEntrada(item.entrada ?? 0, dt);
        item.material.uniforms.uFade.value = item.entrada;
      }
    }
  }

  private descartarDe(mapa: Map<string, ItemTile>, chave: string) {
    const item = mapa.get(chave);
    if (!item) return;
    for (const m of item.malhas) this.scene.remove(m);
    item.material.dispose();
    item.tex?.dispose();
    item.normal?.dispose();
    mapa.delete(chave);
  }

  private descartarTile(chave: string) {
    const item = this.tiles.get(chave);
    if (!item) return;
    for (const m of item.malhas) this.scene.remove(m);
    item.material.dispose();
    item.tex?.dispose();
    this.tiles.delete(chave);
  }

  private limparTiles() {
    for (const chave of [...this.tiles.keys()]) this.descartarTile(chave);
    this.nivelAtual = -1;
    this.nivelAnterior = -1;
  }

  // ------------------------------------------------------------------ vento

  setWind(grid: WindGrid | null, key = "único") {
    this.windGrid = grid;
    this.windGPU?.setField(grid, key);
    this.vento?.visivel(this.windOn && !!grid);
  }

  setWindVisible(on: boolean) {
    this.windOn = on;
    if (!on) { this.vento?.visivel(false); return; }
    if (!this.renderer) return;

    if (!this.vento) {
      const q = TIERS[this.perf.tier];
      this.windGPU = new WindGPU(this.renderer, 131072);
      this.windGPU.resize(q.trail, this.particulasAlvo(q.particles), q.fadeEvery);
      if (this.windGrid) this.windGPU.setField(this.windGrid);

      const mat = new THREE.ShaderMaterial({
        uniforms: {
          uMap: { value: this.windGPU.texture }, uOpacity: { value: this.opacidadeVento },
          uJanela: { value: new THREE.Vector4(this.janelaVento.x, this.janelaVento.y, this.janelaVento.w, this.janelaVento.h) },
        },
        vertexShader: PLANO_VERT, fragmentShader: VENTO_FRAG,
        transparent: true, depthWrite: false, depthTest: false,
      });
      this.vento = this.criarRaster(mat, 5);
    }
    this.vento.visivel(!!this.windGrid);
  }

  // ---------------------------------------------------------------------------
  // PARIDADE COM O GLOBO (23/09/2026)
  // ---------------------------------------------------------------------------
  // Estes controles existiam só no globo, e o painel os oferecia nos dois modos
  // -- no mapa plano eles simplesmente não faziam nada. Um controle que não faz
  // nada é pior que um controle ausente: ele afirma uma capacidade.

  /**
   * A sobreposição térmica é a MESMA imagem do globo: a camada `temperature`
   * do GIBS com 85% de opacidade. Não é uma segunda regra; é a mesma chamada.
   */
  setThermalOverlay(on: boolean, date: Date) {
    if (!on) { this.setImagery(null, date); return; }
    this.setImagery("temperature", date, 0.85);
  }

  /**
   * Opacidade do escoamento. O valor pedido fica guardado à parte do que vai
   * para o shader, como no globo: assim uma transição futura (fade de entrada,
   * modo análise) não sobrescreve a preferência de quem mexeu no controle.
   */
  setWindOpacity(v: number) {
    this.opacidadeVento = Math.max(0, Math.min(1, v));
    if (this.vento) this.vento.material.uniforms.uOpacity.value = this.opacidadeVento;
  }

  /** Velocidade das partículas (multiplicador do passo de integração). */
  setWindSpeed(v: number) { if (this.windGPU) this.windGPU.speed = v; }

  /** Comprimento do rastro: quanto do quadro anterior sobrevive. */
  setWindTrail(v: number) { if (this.windGPU) this.windGPU.fade = v; }

  /**
   * Dois quadros de vento e a fração entre eles -- é o que permite o player
   * interpolar entre horas sem recarregar a grade.
   */
  setWindFrames(
    a: { key: string; grid: WindGrid } | null,
    b: { key: string; grid: WindGrid } | null,
    mix: number,
  ) {
    this.windGrid = a?.grid ?? null;
    this.windGPU?.setFrames(
      a ? { key: a.key, field: a.grid } : null,
      b ? { key: b.key, field: b.grid } : null,
      mix,
    );
    this.vento?.visivel(this.windOn && !!a);
  }

  /** Só move a fração entre os dois quadros já carregados. */
  setWindMix(mix: number) { this.windGPU?.setMix(mix); }

  setWindDensity(frac: number) {
    this.densidadeVento = Math.max(0.1, Math.min(1, frac));
    if (!this.windGPU) return;
    const q = TIERS[this.perf.tier];
    this.windGPU.resize(q.trail, this.particulasAlvo(q.particles), q.fadeEvery);
  }

  /** piso de 3.000: abaixo disso não é "menos denso", é um campo vazio */
  private particulasAlvo(base: number) {
    return Math.max(3000, Math.round(base * this.densidadeVento));
  }

  setCurrents(grid: WindGrid | null) {
    this.currentGrid = grid;
    if (!grid) { this.correntes?.visivel(false); return; }
    this.garantirCorrentes();
    this.currentGPU?.setField(grid, "hycom");
    this.correntes?.visivel(this.currentsOn);
  }

  setCurrentsVisible(on: boolean) {
    this.currentsOn = on;
    if (!on) { this.correntes?.visivel(false); return; }
    this.garantirCorrentes();
    this.correntes?.visivel(!!this.currentGrid);
  }

  private garantirCorrentes() {
    if (this.correntes || !this.renderer) return;
    this.currentGPU = new WindGPU(this.renderer, 49152);
    this.currentGPU.speed = 0.45;
    this.currentGPU.fade = 0.992;
    if (this.currentGrid) this.currentGPU.setField(this.currentGrid, "hycom");

    const mat = new THREE.ShaderMaterial({
      uniforms: {
        uMap: { value: this.currentGPU.texture }, uOpacity: { value: 0.7 },
        uJanela: { value: new THREE.Vector4(this.janelaVento.x, this.janelaVento.y, this.janelaVento.w, this.janelaVento.h) },
      },
      vertexShader: PLANO_VERT, fragmentShader: VENTO_FRAG,
      transparent: true, depthWrite: false, depthTest: false,
    });
    this.correntes = this.criarRaster(mat, 4);
    this.correntes.visivel(false);
  }

  // ------------------------------------------------------ relevo e batimetria

  setRelevo(on: boolean) {
    this.relevoOn = on;
    if (!on) { this.relevo?.visivel(false); return; }
    if (!this.relevo) {
      const mat = new THREE.ShaderMaterial({
        uniforms: {
          uMap: { value: null },
          uOpacity: { value: 1 },
          uAtlas: { value: new THREE.Vector4(90, -90, -180, 180) },
          uPasso: { value: new THREE.Vector2(1 / 1024, 1 / 1024) },
          uExagero: { value: 1.6 },
        },
        vertexShader: PLANO_VERT, fragmentShader: RELEVO_FRAG,
        transparent: true, depthWrite: false, depthTest: false,
      });
      this.relevo = this.criarRaster(mat, 1.5);
    }
    this.relevo.visivel(!!this.relevoTex);
    void this.atualizarRelevo();
  }

  /**
   * Monta um atlas de tiles de elevação cobrindo a vista.
   *
   * Os tiles são Web Mercator e chegam separados; o shader precisa de uma
   * textura só. Eles são desenhados lado a lado num canvas, na mesma disposição
   * da grade, e o retângulo resultante — em Mercator — vira os limites que o
   * shader usa para reprojetar.
   */
  private async atualizarRelevo() {
    if (!this.relevoOn || this.disposed || !this.relevo) return;

    const aspecto = this.largura / Math.max(1, this.altura);
    const gw = larguraGraus(this.vista.alturaGraus, aspecto);
    const gh = this.vista.alturaGraus;
    let z = nivelRelevo(gw, this.largura);

    const oeste = this.vista.lng - gw / 2;
    const leste = this.vista.lng + gw / 2;
    const sul = Math.max(-LAT_MERC, this.vista.lat - gh / 2);
    const norte = Math.min(LAT_MERC, this.vista.lat + gh / 2);

    // Teto de tiles por atlas. Cada um é uma requisição, e o relevo é o fundo,
    // não o dado que se está lendo — cair um nível é invisível sob o vento e
    // corta o custo em quatro.
    let lista = tilesMercator(oeste, sul, leste, norte, z);
    while (lista.length > 24 && z > 0) { z--; lista = tilesMercator(oeste, sul, leste, norte, z); }
    if (!lista.length) return;

    const chave = lista.map((t) => t.chave).join(";");
    if (chave === this.relevoChave) return;
    this.relevoChave = chave;
    const meu = ++this.relevoToken;

    const cols = [...new Set(lista.map((t) => t.oeste))].sort((a, b) => a - b);
    const rows = [...new Set(lista.map((t) => t.norte))].sort((a, b) => b - a);
    const LADO = 256;

    const cv = document.createElement("canvas");
    cv.width = cols.length * LADO;
    cv.height = rows.length * LADO;
    const ctx = cv.getContext("2d", { willReadFrequently: true });
    if (!ctx) return;

    const carregar = (t: Tile) => new Promise<void>((pronto) => {
      const im = new Image();
      im.crossOrigin = "anonymous";
      im.onload = () => {
        const cx = cols.indexOf(t.oeste), cy = rows.indexOf(t.norte);
        if (cx >= 0 && cy >= 0) ctx.drawImage(im, cx * LADO, cy * LADO, LADO, LADO);
        pronto();
      };
      // Um buraco de cobertura deixa o quadrado preto, que decodifica para
      // -32.768 m. É absurdo o bastante para não ser confundido com dado.
      im.onerror = () => pronto();
      im.src = urlDoTerreno(t.z, t.y, t.x);
    });

    await Promise.all(lista.map(carregar));
    if (meu !== this.relevoToken || this.disposed || !this.relevo) return;

    const tex = new THREE.CanvasTexture(cv);
    // NEAREST, OBRIGATORIAMENTE.
    //
    // A altitude está codificada em três canais: o vermelho vale 256 m por
    // unidade. Interpolar linearmente entre dois texels mistura os canais e
    // produz altitudes que não existem — numa borda onde o vermelho passa de
    // 137 para 138, a interpolação inventa uma rampa de 256 m. Com NEAREST o
    // valor lido é sempre um valor medido.
    tex.minFilter = THREE.NearestFilter;
    tex.magFilter = THREE.NearestFilter;
    tex.generateMipmaps = false;
    tex.colorSpace = THREE.NoColorSpace;
    tex.flipY = false;
    tex.needsUpdate = true;

    const latN = rows[0];
    const latS = lista.find((t) => t.norte === rows[rows.length - 1])!.sul;
    const lngO = cols[0];
    const lngL = lista.find((t) => t.oeste === cols[cols.length - 1])!.leste;

    this.relevoTex?.dispose();
    this.relevoTex = tex;

    const u = this.relevo.material.uniforms;
    u.uMap.value = tex;
    (u.uAtlas.value as THREE.Vector4).set(latN, latS, lngO, lngL);
    (u.uPasso.value as THREE.Vector2).set(1 / cv.width, 1 / cv.height);

    // O plano cobre exatamente o atlas, nem mais nem menos.
    for (let i = 0; i < this.relevo.malhas.length; i++) {
      const m = this.relevo.malhas[i];
      m.scale.set(lngL - lngO, latN - latS, 1);
      m.position.set((lngO + lngL) / 2 + COPIAS[i], (latS + latN) / 2, 1.5);
    }
    this.relevo.visivel(true);

    // Guarda os pixels: é o que transforma isto de sombreamento em DADO.
    try {
      const img = ctx.getImageData(0, 0, cv.width, cv.height);
      this.relevoAmostra = {
        dados: img.data, w: cv.width, h: cv.height, latN, latS, lngO, lngL,
      };
    } catch { this.relevoAmostra = null; }
  }

  /**
   * Altitude ou profundidade de um ponto, em metros, lida do MESMO raster que
   * está sombreado na tela.
   *
   * Devolve null fora do atlas carregado — nunca zero. Zero é o nível do mar,
   * e um oceano inteiro respondendo "0 m" pareceria dado.
   */
  alturaEm(lat: number, lng: number): number | null {
    const a = this.relevoAmostra;
    if (!a) return null;

    let x = lng;
    while (x < a.lngO - 180) x += 360;
    while (x > a.lngL + 180) x -= 360;
    if (x < a.lngO || x > a.lngL || lat < a.latS || lat > a.latN) return null;

    const yN = mercY(a.latN), yS = mercY(a.latS);
    const px = Math.floor(((x - a.lngO) / (a.lngL - a.lngO)) * a.w);
    const py = Math.floor(((mercY(lat) - yN) / (yS - yN)) * a.h);
    if (px < 0 || px >= a.w || py < 0 || py >= a.h) return null;

    const i = (py * a.w + px) * 4;
    if (a.dados[i + 3] === 0) return null;      // tile que não carregou
    const m = alturaTerrarium(a.dados[i], a.dados[i + 1], a.dados[i + 2]);
    return m < -32000 ? null : m;
  }

  // --------------------------------------------------------------- vetorial

  /**
   * Emite um segmento nas três cópias do mundo.
   *
   * Um contorno perto do antimeridiano precisa aparecer inteiro tanto na borda
   * esquerda quanto na direita. Como as cópias vetoriais são reconstruídas a
   * cada atualização, sai mais barato triplicar os vértices aqui do que
   * gerenciar três objetos de cena.
   */
  private emitir(pos: number[], lng1: number, lat1: number, lng2: number, lat2: number, z: number) {
    // Um salto de mais de meio mundo é a linha voltando pela emenda, não uma
    // linha atravessando o planeta. Desenhá-la produz o risco horizontal
    // clássico dos mapas mal costurados.
    if (cruzaEmenda(lng1, lng2)) return;
    for (const dx of COPIAS) {
      pos.push(lng1 + dx, lat1, z, lng2 + dx, lat2, z);
    }
  }

  private carregarFronteiras() {
    this.fronteiras = new FronteirasGlobo(this.scene, { raio: 1, tetoVivos: 120,
      // renderOrder 6: o mesmo lugar da camada antiga, acima das imagens.
      plano: { copias: COPIAS, z: 6, ordem: 6 } });
    this.fronteiras.onAviso((m) => this.noticeFn?.(m ? `mapa 2D: ${m}` : null));
    this.estradas = new FronteirasGlobo(this.scene, { raio: 1, tetoVivos: 60, url: urlDasEstradas,
      peso: PESO_ESTRADAS, fonte: FONTE_ESTRADAS, nivelMin: NIVEL_MIN_ESTRADAS, piso: false,
      // abaixo das fronteiras (6) e acima das imagens
      plano: { copias: COPIAS, z: 5.5, ordem: 5.5 } });
    this.estradas.onAviso((m) => this.noticeFn?.(m ? `estradas: ${m}` : null));
    // A ÁREA fica ABAIXO das estradas (5,5) e das fronteiras (6), e acima das
    // imagens: o preenchimento é translúcido, e com ele por cima a rodovia
    // ficaria tingida da cor do parque que ela atravessa.
    this.areas = new AreasGlobo(this.scene, { raio: 1, elevacao: 1, tetoVivos: 70,
      plano: { copias: COPIAS, z: 5.2, ordem: 5.2 } });
    this.areas.onAviso((m) => this.noticeFn?.(m ? `áreas: ${m}` : null));
    this.areas.definirVisivel(this.areasOn);
    this.aplicarReferencias();
    this.atualizarFronteiras();
  }

  private atualizarFronteiras() {
    if (!this.fronteiras) return;
    const aspecto = this.largura / Math.max(1, this.altura);
    const gw = larguraGraus(this.vista.alturaGraus, aspecto);
    const meia = this.vista.alturaGraus / 2;
    const janela = {
      lngOeste: this.vista.lng - gw / 2, lngLeste: this.vista.lng + gw / 2,
      latSul: Math.max(-90, this.vista.lat - meia), latNorte: Math.min(90, this.vista.lat + meia),
      larguraGraus: gw,
    };
    const dpr = this.renderer?.getPixelRatio() ?? 1;
    this.fronteiras.atualizar(janela, this.largura, dpr);
    this.estradas?.atualizar(janela, this.largura, dpr);
    if (this.areasOn) this.areas?.atualizar(janela, this.largura, dpr);
  }

  /** As referências do mapa, uma a uma: a mesma tabela do globo (src/referencias.ts). */
  setReferencias(e: EstadoDeReferencias) {
    this.referencias = e;
    this.aplicarReferencias();
  }

  private aplicarReferencias() {
    const e = this.referencias;
    this.fronteiras?.definirClassesOcultas(fronteirasOcultas(e));
    this.estradas?.definirClassesOcultas(viasOcultas(e));
    this.areas?.definirClassesOcultas(areasOcultas(e));
  }

  /** Liga ou desliga a camada de área. Desligada, ela também para de pedir tile. */
  setAreas(on: boolean) {
    this.areasOn = on;
    this.areas?.definirVisivel(on);
  }

  /** O que existe neste ponto, segundo a camada de área: do específico ao amplo. */
  areaNoPonto(lat: number, lng: number) {
    return this.areas?.noPonto(lat, lng) ?? [];
  }

  setIsobars(data: IsobarSet | null) {
    this.isobarData = data;
    if (this.isobaras) {
      this.scene.remove(this.isobaras);
      this.isobaras.geometry.dispose();
      (this.isobaras.material as THREE.Material).dispose();
      this.isobaras = null;
    }
    if (!data?.contours?.length || !this.isobarsOn) return;

    const pos: number[] = [];
    const cor: number[] = [];
    for (const c of data.contours) {
      const forte = c.major;
      const [r, g, b] = forte ? [0.36, 0.88, 0.69] : [0.62, 0.70, 0.78];
      for (let i = 0; i < c.points.length - 1; i++) {
        const antes = pos.length;
        this.emitir(pos, c.points[i][0], c.points[i][1], c.points[i + 1][0], c.points[i + 1][1], 7);
        // duas cores por segmento emitido, e `emitir` pode ter emitido nenhum
        for (let k = antes; k < pos.length; k += 3) cor.push(r, g, b);
      }
    }
    if (!pos.length) return;

    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
    geo.setAttribute("color", new THREE.Float32BufferAttribute(cor, 3));
    this.isobaras = new THREE.LineSegments(geo, new THREE.LineBasicMaterial({
      vertexColors: true, transparent: true, opacity: 0.85, depthTest: false,
    }));
    this.isobaras.renderOrder = 7;
    this.scene.add(this.isobaras);
  }

  setIsobarsVisible(on: boolean) {
    this.isobarsOn = on;
    if (!on) {
      if (this.isobaras) this.isobaras.visible = false;
      return;
    }
    if (this.isobaras) { this.isobaras.visible = true; return; }
    this.setIsobars(this.isobarData);
  }

  // -------------------------------------------------------------- marcadores

  setQuakes(list: Quake[]) { this.rawQuakes = list || []; this.refazerPontos(); }

  /**
   * O corte por orçamento é mais simples que o do globo, e por um motivo.
   *
   * Lá, metade do trabalho é descobrir quais focos estão no hemisfério virado
   * para a câmera — num plano, tudo que está na vista está na vista. Sobra só o
   * teto de desempenho do degrau atual.
   */
  setFires(list: Fire[]) {
    this.rawFires = (list || []).slice(0, TIERS[this.perf.tier].fires);
    this.refazerPontos();
  }

  get firesDrawn() { return this.rawFires.length; }
  setOpenAQ(list: unknown[]) { this.rawOpenAQ = (list as any[]) || []; this.refazerPontos(); }
  setHospitals(list: unknown[]) { this.rawHospitals = (list as any[]) || []; this.refazerPontos(); }
  // PARIDADE COM O GLOBO (23/09/2026): as duas existiam só lá, e a régua
  // prometia camadas que o mapa plano não desenhava.
  setEstacoes(list: unknown[]) { this.rawEstacoes = (list as any[]) || []; this.refazerPontos(); }
  /**
   * OS EXTREMOS DO CAMPO (máximo, mínimo, sela).
   *
   * No globo eles são pinos espetados na malha 3D levantada. Aqui não há
   * relevo onde espetar, então viram marcador -- com as MESMAS cores, que
   * moram em `src/marcadores/glifos.ts` para as duas telas não divergirem.
   */
  setExtremos(pontos: unknown[]) { this.rawExtremos = (pontos as any[]) || []; this.refazerPontos(); }
  setCiclones(list: unknown[]) { this.rawCiclones = (list as any[]) || []; this.refazerPontos(); }

  setClickMarker(lat: number | null, lng: number | null) {
    this.clickTarget = lat != null && lng != null ? { lat, lng } : null;
    this.refazerPontos();
  }

  /**
   * OS MARCADORES DE OCORRÊNCIA.
   *
   * A regra de cor e tamanho vem de `src/marcadores/glifos.ts` -- a mesma do
   * globo e da legenda da régua. Aqui só se traduz a lista em atributos.
   *
   * O disco e o anel pulsante que havia antes sumiram: o glifo do sismo já traz
   * o pulso, e o disco não dizia que fenômeno era.
   */
  private refazerPontos() {
    const marcas: Marcador[] = [];
    for (const q of this.rawQuakes) marcas.push(marcadorDeSismo(q));
    for (const f of this.rawFires) marcas.push(marcadorDeFoco(f));
    for (const e of this.rawOpenAQ) {
      if (!Number.isFinite(e?.lat) || !Number.isFinite(e?.lng)) continue;
      marcas.push(marcadorDeAr({ lat: e.lat, lng: e.lng, aqi: e.aqi ?? 0, nome: e.name ?? e.location ?? null }));
    }
    for (const c of this.rawCiclones) {
      if (!Number.isFinite(c?.lat) || !Number.isFinite(c?.lng)) continue;
      marcas.push(marcadorDeCiclone({ lat: c.lat, lng: c.lng, ventoNos: c.ventoNos ?? 0, nome: c.nome ?? null }));
    }
    for (const s of this.rawEstacoes) {
      if (!Number.isFinite(s?.lat) || !Number.isFinite(s?.lng)) continue;
      marcas.push(marcadorDeEstacao({ lat: s.lat, lng: s.lng, nome: s.nome ?? s.name ?? null }));
    }
    for (const h of this.rawHospitals) {
      if (!Number.isFinite(h?.lat) || !Number.isFinite(h?.lng)) continue;
      marcas.push(marcadorDeHospital({ lat: h.lat, lng: h.lng, nome: h.nome ?? h.name ?? null }));
    }
    for (const e of this.rawExtremos) {
      if (!Number.isFinite(e?.lat) || !Number.isFinite(e?.lng)) continue;
      marcas.push(marcadorDeExtremo({ lat: e.lat, lng: e.lng, tipo: e.tipo, valor: e.valor }));
    }

    this.marcas = marcas;
    this.marcadores = this.trocarMarcadores(marcas);

    // marcador do clique: um ponto só, no topo de tudo
    const mp: number[] = [], mc: number[] = [], mt: number[] = [];
    if (this.clickTarget) {
      for (const dx of COPIAS) {
        mp.push(this.clickTarget.lng + dx, this.clickTarget.lat, 10);
        mc.push(0.36, 0.88, 0.69);
        mt.push(11);
      }
    }
    this.marcador = this.trocarPontos(this.marcador, mp, mc, mt, PONTO_VERT, PONTO_FRAG, 10);
    this.ajustarCamera();   // reaplica a escala de ponto aos objetos novos
  }

  private trocarPontos(
    velho: THREE.Points | null,
    pos: number[], cor: number[], tam: number[],
    vert: string, frag: string, ordem: number,
  ): THREE.Points | null {
    if (velho) {
      this.scene.remove(velho);
      velho.geometry.dispose();
      (velho.material as THREE.Material).dispose();
    }
    if (!pos.length) return null;

    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
    geo.setAttribute("aCor", new THREE.Float32BufferAttribute(cor, 3));
    geo.setAttribute("aTam", new THREE.Float32BufferAttribute(tam, 1));

    const p = new THREE.Points(geo, new THREE.ShaderMaterial({
      uniforms: { uEscala: { value: 1 } },
      vertexShader: vert, fragmentShader: frag,
      transparent: true, depthWrite: false, depthTest: false,
    }));
    p.renderOrder = ordem;
    this.scene.add(p);
    return p;
  }

  /**
   * A camada de marcadores, refeita inteira a cada mudança.
   *
   * Uma chamada de desenho para todas as ocorrências: o tipo viaja como
   * atributo e o shader escolhe o glifo. Antes eram duas camadas (discos e
   * anéis) que só sabiam desenhar círculos.
   *
   * As cópias do mundo (`COPIAS`) existem porque o mapa plano se repete na
   * longitude: sem elas, um ciclone sobre o antimeridiano apareceria de um
   * lado só ao arrastar.
   */
  /** Quantos marcadores de cada tipo estão desenhados -- para medir, não adivinhar. */
  marcadoresDesenhados() {
    const por: Record<string, number> = {};
    for (const m of this.marcas) por[m.tipo] = (por[m.tipo] ?? 0) + 1;
    return { total: this.marcas.length, por };
  }

  private trocarMarcadores(marcas: Marcador[]): THREE.Points | null {
    if (this.marcadores) {
      this.scene.remove(this.marcadores);
      this.marcadores.geometry.dispose();
      (this.marcadores.material as THREE.Material).dispose();
    }
    if (!marcas.length) return null;

    const pos: number[] = [], cor: number[] = [], tam: number[] = [],
          tipo: number[] = [], fase: number[] = [], fracao: number[] = [], giro: number[] = [];
    for (const m of marcas) {
      for (const dx of COPIAS) {
        pos.push(m.lng + dx, m.lat, 9);
        cor.push(m.cor[0], m.cor[1], m.cor[2]);
        tam.push(m.tamanhoPx);
        tipo.push(codigoDoTipo(m.tipo));
        fase.push(m.fase);
        fracao.push(m.fracao);
        giro.push(giroDoCiclone(m.lat));
      }
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
    geo.setAttribute("aCor", new THREE.Float32BufferAttribute(cor, 3));
    geo.setAttribute("aTam", new THREE.Float32BufferAttribute(tam, 1));
    geo.setAttribute("aTipo", new THREE.Float32BufferAttribute(tipo, 1));
    geo.setAttribute("aFase", new THREE.Float32BufferAttribute(fase, 1));
    geo.setAttribute("aFracao", new THREE.Float32BufferAttribute(fracao, 1));
    geo.setAttribute("aGiro", new THREE.Float32BufferAttribute(giro, 1));

    const p = new THREE.Points(geo, new THREE.ShaderMaterial({
      // uEsfera 0: no plano não existe lado de trás para esconder.
      uniforms: { uEscala: { value: 1 }, uTempo: { value: 0 }, uEsfera: { value: 0 } },
      vertexShader: MARCA_VERT, fragmentShader: MARCA_FRAG,
      transparent: true, depthWrite: false, depthTest: false,
    }));
    p.renderOrder = 9;
    this.scene.add(p);
    return p;
  }

  // ------------------------------------------------------------- dia e noite

  setTime = (d: Date) => { this.time = d; this.aplicarSol(); };
  setDayNight = (on: boolean) => { this.dayNight = on; this.aplicarSol(); };

  private aplicarSol() {
    if (!this.noite) return;
    this.noite.visivel(this.dayNight);
    if (!this.dayNight) return;

    const d = this.time;
    const doy = Math.floor((d.getTime() - Date.UTC(d.getUTCFullYear(), 0, 0)) / 86400e3);
    const decl = -23.44 * Math.cos((2 * Math.PI / 365) * (doy + 10));
    const horas = d.getUTCHours() + d.getUTCMinutes() / 60;
    const lngSol = -15 * (horas - 12);

    this.noite.material.uniforms.uDecl.value = (decl * Math.PI) / 180;
    this.noite.material.uniforms.uLngSol.value = (lngSol * Math.PI) / 180;
  }

  /** No plano, "rotação automática" é deriva em longitude. */
  setAutoRotate(on: boolean) { this.girando = on; }

  /**
   * A vista em PNG. Redesenha antes de ler — ver `src/captura.ts`.
   *
   * O mapa plano tem a mesma armadilha do globo: sem o `render` explícito aqui,
   * `toDataURL` lê um buffer já descartado pelo compositor e devolve uma imagem
   * vazia, sem erro nenhum.
   */
  capturar(): string | null {
    if (!this.renderer || this.disposed) return null;
    try {
      this.renderer.render(this.scene, this.camera);
      return this.renderer.domElement.toDataURL("image/png");
    } catch {
      return null;
    }
  }

  setPausado(on: boolean) {
    this.pausado = on;
    this.quadrosCedidos = 0;
    // Ao voltar, o rastro acumulado está velho: as partículas ficaram paradas
    // enquanto o campo continuou o mesmo, então os riscos viraram pontos. É
    // mais honesto recomeçar do que descongelar um rastro sem movimento.
    if (!on) this.windGPU?.setJanela(this.janelaVento.x, this.janelaVento.y,
      this.janelaVento.w, this.janelaVento.h);
  }

  // ----------------------------------------------------------------- avulsos

  onClick(fn: (lat: number, lng: number) => void) { this.clickFn = fn; }
  onHover(fn: (p: { lat: number; lng: number } | null) => void) { this.hoverFn = fn; }

  /**
   * No plano não existe "do outro lado do planeta": todo ponto é projetável.
   * `visivel` aqui responde a outra pergunta — se o pixel caiu DENTRO da
   * viewport — porque quem consome não deve precisar saber qual motor está
   * ativo para decidir se desenha.
   */
  projetar(lat: number, lng: number) {
    // Motor morto não projeta. Entre o `dispose` e o motor novo alcançar o
    // React há uma fresta de um quadro em que o laço do cartão ainda pergunta
    // a este objeto — e `largura`/`altura` sobrevivem ao dispose, então sem
    // esta linha ele responderia com a projeção de um mapa que não existe
    // mais. O GlobeEngine já testa `disposed`; aqui faltava.
    if (this.disposed || this.largura <= 0 || this.altura <= 0) return null;
    const s = naTela(lat, lng, this.largura, this.altura, this.vista);
    return {
      x: s.x, y: s.y,
      visivel: s.x >= 0 && s.x <= this.largura && s.y >= 0 && s.y <= this.altura,
    };
  }
  onNotice(fn: (msg: string | null) => void) { this.noticeFn = fn; }
  onStats(fn: (s: FrameStats) => void) { this.statsFn = fn; }

  dispose() {
    this.disposed = true;
    this.ouvintes.abort();
    cancelAnimationFrame(this.raf);
    if (this.assentar != null) window.clearTimeout(this.assentar);
    this.limparTiles();
    // Antes do percurso da cena: a camada marca-se descartada, e um tile que
    // chegue depois disto não volta a entrar numa cena morta.
    this.fronteiras?.dispose(); this.fronteiras = null;
    this.estradas?.dispose(); this.estradas = null;
    this.areas?.dispose(); this.areas = null;
    this.relevoTex?.dispose();
    this.relevoAmostra = null;
    for (const chave of [...this.tilesBase.keys()]) this.descartarDe(this.tilesBase, chave);
    this.geoTile.dispose();
    this.ro?.disconnect();
    if (this.aoRedimensionar) window.removeEventListener("resize", this.aoRedimensionar);

    this.windGPU?.dispose?.();
    this.currentGPU?.dispose?.();
    this.imgTex?.dispose();

    this.scene.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.geometry) m.geometry.dispose();
      const mat = m.material as THREE.Material | THREE.Material[] | undefined;
      if (Array.isArray(mat)) mat.forEach((x) => x.dispose());
      else mat?.dispose();
    });
    this.scene.clear();

    // NÃO descarta o renderer: ele é permanente e volta na próxima montagem.
    // `dispose()` aqui devolveria o contexto ao navegador de forma assíncrona e
    // recriar custaria um contexto novo -- exatamente o que a E6.1 corrigiu.
    // Os objetos da cena já foram descartados um a um acima.
    devolverRenderizador(this, 'mapa');
    this.renderer = null;
  }
}
