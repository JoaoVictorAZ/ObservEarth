// src/malha/malha3d.ts
// -----------------------------------------------------------------------------
// A MALHA: o campo escalar como RELEVO sobre a esfera.
// -----------------------------------------------------------------------------
// POR QUE ALTURA, SE A COR JÁ DIZ O VALOR
//
// Porque cor e altura falham em coisas diferentes, e as duas juntas cobrem o
// buraco uma da outra.
//
// A cor é um canal RUIM para ordem. O olho compara duas cores vizinhas com
// facilidade e duas cores distantes com dificuldade, e não consegue dizer se a
// diferença entre elas é grande ou pequena sem voltar à legenda. Pior: cerca
// de 8% dos homens não distinguem vermelho de verde, que é o eixo em que quase
// toda rampa meteorológica coloca a informação principal.
//
// A altura é um canal BOM para ordem e péssimo para valor absoluto. Ninguém lê
// "1032 hPa" de uma elevação, mas todo mundo vê num relance onde estão as
// cristas e os cavados, quantos são, e qual é mais fundo — que é exatamente a
// pergunta que a lista de pontos críticos responde em números.
//
// Então a malha carrega as duas: cor pela MESMA rampa do PNG (ver ./rampa) e
// altura pelo valor normalizado. Quem quiser o número clica; quem quiser a
// estrutura olha.
//
// O QUE A MALHA NÃO É
//
// Não é terreno. A altura é uma variável meteorológica esticada, não uma
// medida de elevação, e o `exagero` é uma escolha de visualização declarada na
// interface — não uma propriedade do dado. É por isso que o relevo real, que
// ESTÁ em metros, mora noutro lugar (`mapa2d.ts`, tiles terrarium) e não aqui.
//
// BURACO CONTINUA BURACO. Um vértice sem dado não vira zero e não vira nível
// médio: os triângulos que o tocariam simplesmente não são gerados. A malha
// fica vazada, e a pessoa vê que ali não há dado — que é o comportamento que o
// resto do projeto tem para imagem de satélite e precisa ter aqui também.
// -----------------------------------------------------------------------------

import * as THREE from "three";
import { type CampoEscalar, latDaLinha, lngDaColuna, medido, amostrarNaMalha } from "./campo.ts";
import { type Parada, type ModoRampa, corDoValor, sRGBparaLinear } from "./rampa.ts";
import type { PontoCritico } from "./extremos.ts";
import { ORDEM } from "../ordemDesenho.ts";
import { CORES_DO_EXTREMO } from "../marcadores/glifos.ts";

const VERT = /* glsl */ `
  varying vec3 vN;
  varying vec3 vCor;
  void main() {
    vN = normalize(normalMatrix * normal);
    vCor = color;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

// ILUMINAÇÃO PRÓPRIA, presa à câmera — e não a luz do sol da cena.
//
// A camada de análise precisa ser legível no lado NOITE do planeta. O globo
// tem um terminador dia/noite de verdade, e é assim que ele deve ser para a
// imagem de satélite; mas um mapa de pressão que só se lê onde é dia seria uma
// ferramenta pela metade. A lanterna na câmera dá o mesmo sombreado em toda
// parte, e o sombreado aqui serve para revelar FORMA, não hora do dia.
const FRAG = /* glsl */ `
  precision highp float;
  uniform float uOpacity;
  varying vec3 vN;
  varying vec3 vCor;
  void main() {
    float face = abs(normalize(vN).z);
    // O piso de 0,42 impede que a encosta virada para o lado suma em preto:
    // ali ainda há dado, e dado que some é indistinguível de dado que falta.
    float luz = 0.42 + 0.58 * pow(face, 0.8);
    gl_FragColor = vec4(vCor * luz, uOpacity);
    // vCor vem LINEAR (sRGBparaLinear, mais abaixo neste arquivo). O
    // framebuffer e' sRGB, e ShaderMaterial NAO recebe este chunk sozinho:
    // sem ele a rampa inteira sai escura e dessaturada. Ver test/cor-saida.mjs.
    #include <colorspace_fragment>
  }
`;

export interface OpcoesMalha {
  /** raio da esfera de base, na unidade da cena */
  raio: number;
  /** altura máxima como fração do raio. 0,12 é um relevo forte e ainda legível */
  exagero?: number;
  opacidade?: number;
}

export interface Escala {
  /** valor mapeado à altura 0 */
  lo: number;
  /** valor mapeado à altura máxima */
  hi: number;
  stops: Parada[];
  modo: ModoRampa;
}

/**
 * Converte lat/lng/altura em posição, na MESMA convenção do globe.gl:
 * y é o eixo polar, e a longitude 0 aponta para +z.
 *
 * Precisa bater exatamente com `getCoords` do globe.gl, senão a malha fica
 * girada em relação aos continentes — um erro que parece "quase certo" e por
 * isso demora a ser notado.
 */
function paraCena(lat: number, lng: number, r: number, alvo: THREE.Vector3) {
  const la = (lat * Math.PI) / 180;
  const lo = (lng * Math.PI) / 180;
  const c = Math.cos(la);
  alvo.set(r * c * Math.sin(lo), r * Math.sin(la), r * c * Math.cos(lo));
}

export class MalhaEscalar {
  private grupo = new THREE.Group();
  private mesh: THREE.Mesh | null = null;
  private arame: THREE.Mesh | null = null;
  private geo: THREE.BufferGeometry | null = null;
  private mat: THREE.ShaderMaterial;
  private matArame: THREE.MeshBasicMaterial;
  private marcadores = new THREE.Group();

  private campo: CampoEscalar | null = null;
  private escala: Escala | null = null;
  private raio: number;
  private exagero: number;
  private nx = 0;
  private ny = 0;
  private descartada = false;
  /** onde a MEDIANA do campo cai na escala, 0 a 1; null sem campo */
  private datum01: number | null = null;
  /** a casca de referência no nível do datum */
  private aro: THREE.LineSegments | null = null;
  // Campo comum, e não parâmetro-propriedade do construtor. `private cena:` na
  // assinatura é açúcar do TypeScript que o modo "strip-only" do Node recusa —
  // e com ele este arquivo não podia ser carregado por um teste, que é
  // justamente onde a geometria da malha precisa ser conferida sem GPU.
  private cena: THREE.Scene;

  constructor(cena: THREE.Scene, opc: OpcoesMalha) {
    this.cena = cena;
    this.raio = opc.raio;
    this.exagero = opc.exagero ?? 0.12;

    this.mat = new THREE.ShaderMaterial({
      vertexShader: VERT,
      fragmentShader: FRAG,
      uniforms: { uOpacity: { value: opc.opacidade ?? 1 } },
      vertexColors: true,
      // OPACA POR PADRÃO, e é uma decisão de leitura e não de estilo.
      //
      // Com 0,92 dava para ver a superfície da Terra ATRAVÉS do relevo, e as
      // duas se somavam num borrão em que nenhuma das duas era legível — foi
      // exatamente a queixa: "continuo vendo a camada da terra lá embaixo".
      // Superfície de análise é superfície: ela tapa o que está atrás dela, e
      // é assim que o olho lê profundidade.
      transparent: (opc.opacidade ?? 1) < 1,
      depthWrite: true,
      // FrontSide, e não DoubleSide.
      //
      // Com DoubleSide e opacidade 0,92 dava para ver o AVESSO da malha através
      // dela mesma: o lado de trás do planeta aparecia por dentro do relevo, e
      // orbitar virava um exercício de separar o que está na frente do que está
      // atrás. Uma superfície levantada sobre a esfera é vista por cima; o
      // outro lado é interior de casca, e interior de casca não é dado.
      side: THREE.FrontSide,
    });

    this.matArame = new THREE.MeshBasicMaterial({
      color: 0x0b1220, wireframe: true, transparent: true, opacity: 0.22,
      depthWrite: false,
    });

    this.grupo.add(this.marcadores);
    this.grupo.visible = false;
    // ORDEM DE GRUPO, e é a única do projeto que é — ver src/ordemDesenho.ts.
    // A malha não é uma casca sobre a esfera: é superfície levantada, desenha
    // com teste de profundidade LIGADO, e precisa vir depois de todas as
    // cascas que desenham com o teste desligado.
    this.grupo.renderOrder = ORDEM.MALHA;
    cena.add(this.grupo);
  }

  /**
   * Monta (ou remonta) a geometria para um campo.
   *
   * A geometria é reconstruída apenas quando a GRADE muda de tamanho. Trocar a
   * hora da linha do tempo mantém nx e ny e só reescreve posições e cores —
   * duas escritas em buffers que já existem, sem alocar 65 mil vértices de
   * novo a cada passo do reprodutor.
   */
  definirCampo(campo: CampoEscalar | null, escala: Escala | null) {
    if (this.descartada) return;
    this.campo = campo;
    this.escala = escala;

    if (!campo || !escala || campo.nx < 2 || campo.ny < 2) {
      this.grupo.visible = false;
      return;
    }

    if (!this.geo || campo.nx !== this.nx || campo.ny !== this.ny) {
      this.nx = campo.nx; this.ny = campo.ny;
      this.montarGeometria();
    }
    this.datum01 = this.medirDatum(campo, escala);
    this.reescrever();
    this.atualizarAro();
  }

  /**
   * ONDE FICA O NÍVEL DE REFERÊNCIA DO CAMPO.
   *
   * O relevo já levantava valores altos e deixava valores baixos rentes à
   * esfera — geometricamente correto e visualmente mudo. Uma depressão só é
   * lida como depressão se houver uma SUPERFÍCIE DE REFERÊNCIA acima dela; sem
   * o nível, um vale é apenas um trecho menos alto, e foi exatamente essa a
   * queixa: "não vejo a depressão".
   *
   * O nível é a MEDIANA do campo, e não o meio da escala de cor. As escalas
   * são recortes generosos — a de pressão vai de 940 a 1050 hPa, e o meio dela
   * é 995, um valor que quase não ocorre. A mediana real fica perto de 1013, e
   * é ela que separa "alta" de "baixa" para quem lê carta sinótica.
   *
   * Medida por AMOSTRAGEM: uma grade de 0,25° tem mais de um milhão de
   * células, e ordenar tudo a cada troca de hora custaria mais do que vale
   * saber a mediana com três casas. O passo é primo em relação a nx para a
   * amostra não cair sempre na mesma coluna e virar um perfil de meridiano.
   */
  private medirDatum(campo: CampoEscalar, escala: Escala): number | null {
    const total = campo.nx * campo.ny;
    const passo = Math.max(1, Math.floor(total / 20000) * 2 + 1);
    const amostra: number[] = [];
    for (let k = 0; k < total; k += passo) {
      if (medido(campo, k)) amostra.push(campo.valores[k]);
    }
    if (amostra.length < 8) return null;
    amostra.sort((a, b) => a - b);
    const mediana = amostra[Math.floor(amostra.length / 2)];

    const faixa = escala.hi - escala.lo;
    if (!(Math.abs(faixa) > 0)) return null;
    return Math.max(0, Math.min(1, (mediana - escala.lo) / faixa));
  }

  /**
   * A casca de referência: um gradeado fino no raio do datum.
   *
   * É o equivalente da linha d'água numa carta batimétrica. Sem ela o olho não
   * tem contra o que comparar; com ela, o que fura para fora é alta e o que
   * fica por dentro é baixa, e isso se lê sem legenda.
   *
   * Gradeado e não superfície: uma casca opaca esconderia metade da malha, e
   * uma translúcida somaria mais uma camada ao problema que ela existe para
   * resolver. Linha não tapa nada.
   */
  /**
   * O RAIO DO PONTO MAIS ALTO da superfície levantada, em unidades da cena.
   *
   * Quem pergunta é a câmera: a superfície de análise é um TETO, e deixar a
   * câmera passar por baixo dela põe o observador dentro da casca -- vê-se o
   * avesso do dado e o planeta some. Era o relato de 23/09/2026 ("não deixar
   * ir para debaixo da camada da Terra").
   *
   * Sem malha levantada devolve o raio da esfera: não há teto além do chão.
   */
  get raioDoTeto(): number {
    if (!this.mesh || !this.grupo.visible) return this.raio;
    // O campo é normalizado de 0 a 1 antes do exagero, então o teto é o
    // exagero cheio -- não é preciso varrer os 65 mil vértices a cada quadro.
    return this.raio * (1 + this.exagero);
  }

  private atualizarAro() {
    if (this.descartada) return;
    const t = this.datum01;

    if (t == null) {
      if (this.aro) { this.aro.visible = false; }
      return;
    }

    if (!this.aro) {
      const base = new THREE.SphereGeometry(1, 32, 16);
      const fio = new THREE.WireframeGeometry(base);
      base.dispose();
      this.aro = new THREE.LineSegments(
        fio,
        new THREE.LineBasicMaterial({
          color: 0xdfe8f5, transparent: true, opacity: 0.13, depthWrite: false,
        }),
      );
      this.aro.renderOrder = ORDEM.MALHA;
      this.aro.frustumCulled = false;
      this.grupo.add(this.aro);
    }

    // Escalar em vez de refazer a geometria: o controle de relevo é um
    // deslizante, e reconstruir 1.500 segmentos a cada pixel arrastado seria
    // trabalho jogado fora a 60 Hz.
    const r = this.raio * (1 + t * this.exagero);
    this.aro.scale.setScalar(r);
    this.aro.visible = true;
  }

  /**
   * O ÍNDICE — quais triângulos existem.
   *
   * Percorre os quadriláteros da grade e emite os dois triângulos de cada um
   * SÓ se os quatro cantos tiverem dado. É aqui que o buraco vira buraco.
   *
   * A coluna nx−1 fecha com a coluna 0: a grade não repete o meridiano de
   * −180°, então sem este fechamento haveria uma fenda de uma célula de
   * largura correndo do polo ao polo no antimeridiano. É o mesmo cuidado que
   * `server/vorticidade.js` toma no cálculo, pela mesma razão.
   *
   * As linhas polares são nx vértices no MESMO ponto do espaço, então os
   * triângulos que as tocam têm área zero. Eles são emitidos assim mesmo:
   * removê-los abriria um furo circular no polo, e um triângulo degenerado não
   * custa preenchimento nenhum — a rasterização o descarta sozinha.
   */
  private montarGeometria() {
    const { nx, ny } = this;
    const n = nx * ny;

    this.descartarGeometria();
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.BufferAttribute(new Float32Array(n * 3), 3));
    geo.setAttribute("color", new THREE.BufferAttribute(new Float32Array(n * 3), 3));
    // Uint32 e não Uint16: uma grade 360×181 tem 65.160 vértices e o índice de
    // 16 bits para em 65.535. A margem é de 375 vértices — passar disso
    // silenciosamente enrolaria os índices e desenharia triângulos ligando
    // pontos opostos do planeta.
    geo.setIndex(new THREE.BufferAttribute(new Uint32Array(0), 1));
    this.geo = geo;

    this.mesh = new THREE.Mesh(geo, this.mat);
    this.mesh.frustumCulled = false;
    this.arame = new THREE.Mesh(geo, this.matArame);
    this.arame.frustumCulled = false;
    this.arame.visible = false;
    this.grupo.add(this.mesh, this.arame);
  }

  private reescrever() {
    const campo = this.campo, escala = this.escala, geo = this.geo;
    if (!campo || !escala || !geo) return;

    const { nx, ny } = this;
    const pos = geo.getAttribute("position") as THREE.BufferAttribute;
    const cor = geo.getAttribute("color") as THREE.BufferAttribute;
    const p = new THREE.Vector3();

    const faixa = escala.hi - escala.lo;
    // Faixa degenerada: campo constante, ou quantis que colapsaram. A malha
    // fica na altura da base em vez de dividir por zero e explodir para o
    // infinito — plana e honesta.
    const inv = Math.abs(faixa) > 0 ? 1 / faixa : 0;

    for (let j = 0; j < ny; j++) {
      const lat = latDaLinha(j, ny);
      for (let i = 0; i < nx; i++) {
        const k = j * nx + i;
        const tem = medido(campo, k);
        const v = tem ? campo.valores[k] : escala.lo;
        const t = Math.max(0, Math.min(1, (v - escala.lo) * inv));

        // Vértice sem dado fica NA BASE. Ele não vai ser desenhado — nenhum
        // triângulo o inclui — mas precisa de uma posição finita: um NaN aqui
        // contamina a caixa envolvente e o three.js some com a malha inteira.
        paraCena(lat, lngDaColuna(i, nx), this.raio * (1 + (tem ? t : 0) * this.exagero), p);
        pos.setXYZ(k, p.x, p.y, p.z);

        const [r, g, b] = tem
          ? corDoValor(escala.stops, v, escala.modo)
          : [90, 96, 104];
        cor.setXYZ(k, sRGBparaLinear(r), sRGBparaLinear(g), sRGBparaLinear(b));
      }
    }
    pos.needsUpdate = true;
    cor.needsUpdate = true;

    // O índice depende da MÁSCARA, que muda de uma hora para outra: uma célula
    // sem dado às 12h pode ter dado às 15h. Refazer é O(n) e barato perto de
    // manter uma contabilidade incremental que erraria em silêncio.
    const idx: number[] = [];
    for (let j = 0; j < ny - 1; j++) {
      for (let i = 0; i < nx; i++) {
        const i1 = (i + 1) % nx;                 // fecha o antimeridiano
        const a = j * nx + i, b = j * nx + i1;
        const c = (j + 1) * nx + i1, d = (j + 1) * nx + i;
        if (!medido(campo, a) || !medido(campo, b) ||
            !medido(campo, c) || !medido(campo, d)) continue;
        // ORDEM a,c,b — e ela é o defeito que me custou uma versão inteira.
        //
        // Com a,b,c a normal do triângulo aponta para DENTRO do planeta
        // (medido: normal · posição < 0). Enquanto o material era DoubleSide
        // isso não aparecia — os dois lados desenhavam. Ao trocar para
        // FrontSide, as faces do lado de cá foram descartadas e sobrou apenas
        // a metade de trás, visível só no anel em volta do disco: a malha
        // "aparecia de lado" e sumia no meio.
        //
        // Inverter o enrolamento põe a normal para fora, que é o que
        // `computeVertexNormals` propaga e o que a iluminação do shader
        // espera. `test/malha-geometria.mjs` mede isto.
        idx.push(a, c, b, a, d, c);
      }
    }
    geo.setIndex(new THREE.BufferAttribute(new Uint32Array(idx), 1));
    geo.computeVertexNormals();
    geo.computeBoundingSphere();
  }

  /** Marcadores de mínimo, máximo e sela, no ponto REFINADO. */
  marcarExtremos(pontos: PontoCritico[]) {
    if (this.descartada) return;
    this.limparMarcadores();
    const escala = this.escala;
    if (!escala || !pontos.length) return;

    const faixa = escala.hi - escala.lo;
    const inv = Math.abs(faixa) > 0 ? 1 / faixa : 0;
    // O marcador tem tamanho FIXO em unidades de cena, não em pixels. Ele
    // encolhe quando se afasta, como o relevo que marca — um pino de tamanho
    // constante na tela flutuaria descolado da malha ao girar o globo.
    const geoPino = new THREE.SphereGeometry(this.raio * 0.006, 10, 8);

    // AS CORES VÊM DA TABELA COMPARTILHADA (`marcadores/glifos.ts`): o mesmo
    // extremo é um pino aqui e um marcador no mapa plano, e duas tabelas para
    // o mesmo conceito divergem no primeiro dia em que alguém mexer numa só.
    const cores: Record<string, number> = Object.fromEntries(
      Object.entries(CORES_DO_EXTREMO).map(([k, v]) => [k, Number.parseInt(v.slice(1), 16)]));

    const p = new THREE.Vector3();
    const base = new THREE.Vector3();
    const hastes: number[] = [];

    for (const pt of pontos) {
      const t = Math.max(0, Math.min(1, (pt.valor - escala.lo) * inv));
      const r = this.raio * (1 + t * this.exagero);
      paraCena(pt.lat, pt.lng, r + this.raio * 0.008, p);
      paraCena(pt.lat, pt.lng, this.raio, base);

      const m = new THREE.Mesh(
        geoPino,
        new THREE.MeshBasicMaterial({ color: cores[pt.tipo] ?? 0xffffff }),
      );
      m.position.copy(p);
      m.userData = pt;
      this.marcadores.add(m);

      hastes.push(base.x, base.y, base.z, p.x, p.y, p.z);
    }

    const geoHaste = new THREE.BufferGeometry();
    geoHaste.setAttribute("position", new THREE.Float32BufferAttribute(hastes, 3));
    this.marcadores.add(new THREE.LineSegments(
      geoHaste,
      new THREE.LineBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.28 }),
    ));
  }

  private limparMarcadores() {
    for (const o of [...this.marcadores.children]) {
      this.marcadores.remove(o);
      const m = o as THREE.Mesh | THREE.LineSegments;
      m.geometry?.dispose?.();
      const mat = m.material as THREE.Material | THREE.Material[];
      if (Array.isArray(mat)) mat.forEach((x) => x.dispose());
      else mat?.dispose?.();
    }
  }

  definirVisivel(on: boolean) { this.grupo.visible = on && !!this.geo; }
  definirArame(on: boolean) { if (this.arame) this.arame.visible = on; }
  definirOpacidade(o: number) {
    this.mat.uniforms.uOpacity.value = o;
    this.mat.transparent = o < 1;
    this.mat.needsUpdate = true;
  }

  /** Reaplica a altura sem refazer cor nem índice — é o que o controle arrasta. */
  /**
   * A ALTURA NORMALIZADA numa direção — o que o clique precisa saber.
   *
   * Devolve exatamente o que o vértice usa: o valor do campo trazido para 0..1
   * pela mesma escala. Assim a superfície que o raio encontra é a MESMA que
   * está desenhada, e não uma reconstrução parecida.
   *
   * `null` onde a fonte não mediu. Ausência não é zero, e aqui a diferença é
   * visível: com zero haveria um chão invisível no nível da esfera e o clique
   * pousaria onde não há malha nenhuma.
   */
  alturaEm(lat: number, lng: number): number | null {
    const campo = this.campo, escala = this.escala;
    if (!campo || !escala) return null;
    const faixa = escala.hi - escala.lo;
    if (!(Math.abs(faixa) > 0)) return 0;
    const inv = 1 / faixa;
    // `amostrarNaMalha`, e não `amostrar`. A malha é feita de TRIÂNGULOS, e a
    // bilinear é uma superfície curva que só coincide com eles nos quatro
    // cantos — no meio da célula a diferença é o termo de torção. Quem pousa na
    // altura bilinear flutua sobre a superfície desenhada, pouco e sempre.
    //
    // E a normalização vai como `porVertice` porque a malha limita CADA VÉRTICE
    // antes de interpolar. Fazer o contrário diverge em toda célula com um
    // canto saturado. Ver a nota longa em src/malha/campo.ts.
    return amostrarNaMalha(campo, lat, lng,
      (v) => Math.max(0, Math.min(1, (v - escala.lo) * inv)));
  }

  /** O exagero em vigor, para quem precisa reconstruir a casca. */
  get exageroAtual() { return this.exagero; }

  definirExagero(x: number) {
    this.exagero = Math.max(0, Math.min(0.5, x));
    this.reescrever();
    // O nível de referência sobe junto: ele é uma altura do MESMO relevo, e
    // deixá-lo parado enquanto a malha estica faria a linha d'água mentir.
    this.atualizarAro();
  }

  private descartarGeometria() {
    if (this.aro) {
      this.grupo.remove(this.aro);
      this.aro.geometry.dispose();
      (this.aro.material as THREE.Material).dispose();
      this.aro = null;
    }
    if (this.mesh) { this.grupo.remove(this.mesh); this.mesh = null; }
    if (this.arame) { this.grupo.remove(this.arame); this.arame = null; }
    this.geo?.dispose();
    this.geo = null;
  }

  dispose() {
    this.descartada = true;
    this.limparMarcadores();
    this.descartarGeometria();
    this.mat.dispose();
    this.matArame.dispose();
    this.cena.remove(this.grupo);
  }
}
