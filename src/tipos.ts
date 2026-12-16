// src/tipos.ts
// -----------------------------------------------------------------------------
// Tipos de dado compartilhados pelos motores de visualização.
// -----------------------------------------------------------------------------
// Estes moravam dentro de `globe.ts`. Saíram de lá quando o motor 2D nasceu:
// deixá-los onde estavam obrigaria o mapa plano a importar `globe.ts`, e com
// ele o globe.gl e o three-globe inteiros — dependência de biblioteca 3D num
// arquivo que só desenha planos.
//
// `globe.ts` reexporta tudo daqui, então nada que importava de lá quebrou.
// -----------------------------------------------------------------------------

import type { FrameStats } from "./perf";

export interface Quake {
  lat: number; lng: number; mag: number; depth: number; place: string; time: number;
}

/**
 * Campo vetorial numa grade equirretangular.
 *
 * u/v aceitam Float32Array: o cliente converte o JSON assim que ele chega, o
 * que corta pela metade a memória de cada campo (ver src/forecastPlayer.ts).
 */
export interface WindGrid {
  nx: number; ny: number;
  u: number[] | Float32Array;
  v: number[] | Float32Array;
  valid?: number[] | Uint8Array;

  /** Procedência declarada pelo servidor. A tela tem que LER isto, não supor.
   *  Havia um literal "NOAA GFS 0.25° · 100% medido" fixo na view, que
   *  continuava afirmando GFS quando o campo vinha do recuo de 3°. */
  provider?: string;
  dataset?: string;
  /** passo da grade em graus: 0,25 no GFS, 3 no recuo — 144x mais grosso */
  stepDeg?: number;
  measuredPct?: number;
  builtAt?: string;
}

export interface PlaceLabel {
  name: string; lat: number; lng: number;
  rank?: number; pop?: number; admin?: string;
}

export interface LabelSets {
  countries: PlaceLabel[];
  states: PlaceLabel[];
  cities: PlaceLabel[];
}

/** isóbaras e centros de pressão, vindos de /api/isobars */
export interface IsobarSet {
  step: number;
  unit: string;
  min: number;
  max: number;
  dataset?: string;
  forecastHour?: number;
  points?: number;
  /** resolução da grade em que o contorno foi traçado, em graus */
  stepDeg?: number;
  contours: { hPa: number; major: boolean; points: [number, number][] }[];
  centers: { lat: number; lng: number; hPa: number; kind: "H" | "L" }[];
}

/** foco de calor do NASA FIRMS. `frp` = Fire Radiative Power em MW. */
export interface Fire {
  lat: number; lng: number; frp: number;
  brightness: number; confidence: string; acqDate: string; daynight: string;
}

// -----------------------------------------------------------------------------
// O CONTRATO DOS MOTORES
// -----------------------------------------------------------------------------
// Globo e mapa plano são intercambiáveis porque cumprem esta interface. O
// `GlobeViewport` fala só com ela e nunca sabe qual dos dois está montado —
// é o que permite trocar de modo sem duplicar toda a fiação de estado.
//
// A lista é exatamente o que a aplicação usa hoje. Não inventei métodos "para
// o futuro": um contrato com buraco é pior que contrato nenhum, porque o
// segundo motor implementa o buraco com um corpo vazio e ninguém percebe.
// -----------------------------------------------------------------------------

export interface MotorGeo {
  /** quantos focos de calor o motor de fato desenhou depois do corte de orçamento */
  readonly firesDrawn: number;

  mount(container: HTMLElement): void;
  dispose(): void;

  onClick(fn: (lat: number, lng: number) => void): void;

  /**
   * A coordenada sob o ponteiro, ou `null` quando ele sai do planeta.
   *
   * Está no contrato e não como capacidade opcional porque a régua de cor
   * depende dela nos DOIS motores: uma legenda que mostra o valor sob o cursor
   * no globo e fica muda no mapa plano seria pior que legenda nenhuma — a
   * pessoa aprenderia a não confiar nela.
   *
   * O `null` é obrigatório e não é detalhe: fora do disco do planeta não
   * existe coordenada, e devolver a última conhecida faria a leitura continuar
   * mostrando um valor de um lugar onde o cursor não está.
   */
  onHover(fn: (p: { lat: number; lng: number } | null) => void): void;

  /**
   * Onde uma coordenada cai NA TELA, em pixels relativos ao contêiner.
   *
   * `visivel` é falso quando o ponto está do outro lado do planeta — no globo
   * ele existe, tem projeção, e está atrás. Sem essa distinção um cartão
   * ancorado a Tóquio continuaria desenhado sobre a América do Sul, preso a um
   * ponto que ninguém está vendo.
   *
   * Devolve `null` quando não há como projetar (motor não montado, contêiner
   * de tamanho zero). `null` e `{visivel:false}` são coisas diferentes: uma é
   * "não sei", a outra é "sei, e está escondido".
   */
  projetar(lat: number, lng: number): { x: number; y: number; visivel: boolean } | null;
  onNotice(fn: (msg: string | null) => void): void;
  onStats(fn: (s: FrameStats) => void): void;

  /** centraliza a vista num ponto */
  flyTo(lat: number, lng: number, altitude?: number): void;

  /**
   * Cede a GPU.
   *
   * O terminal LLM roda o modelo por WebGPU na MESMA placa que desenha o
   * planeta. Com 40 mil partículas e uma textura de rastro de 4096x2048 em
   * ping-pong a 60 Hz, sobra pouco para gerar token: o console ficava lento a
   * ponto de parecer travado, e o navegador enchia o log de "requestAnimation
   * Frame handler took <N>ms".
   *
   * Pausado, o motor para de simular partículas e desenha só o suficiente para
   * continuar respondendo ao mouse. Os dois motores sabem fazer isso de
   * verdade — por isso está no contrato, e não como capacidade opcional.
   */
  setPausado(on: boolean): void;

  /**
   * Redesenha AGORA e devolve a vista em PNG (data URL), ou `null`.
   *
   * Está no contrato, e não como capacidade opcional, porque o botão da barra é
   * o mesmo nos dois modos — e um botão que salva o globo e devolve arquivo
   * vazio no mapa plano é pior que botão nenhum.
   *
   * O redesenho faz parte do método de propósito: fora dele o buffer do WebGL
   * já foi descartado e a leitura sai em branco, sem erro nenhum. Ver
   * `src/captura.ts`.
   */
  capturar(): string | null;

  setAutoRotate(on: boolean): void;
  setDayNight(on: boolean): void;
  setTime(d: Date): void;

  setImagery(id: string | null, date: Date, opacity?: number): void;
  setImageryOpacity(o: number): void;

  setWind(grid: WindGrid | null, key?: string): void;
  setWindVisible(on: boolean): void;
  setWindDensity(frac: number): void;

  setCurrents(grid: WindGrid | null): void;
  setCurrentsVisible(on: boolean): void;

  /**
   * A CAMADA DE AREA: conservacao, terra indigena, uso e cobertura do solo.
   *
   * Obrigatoria nos dois motores, e nao opcional: o tile e o MESMO arquivo
   * binario (/api/areas), e no mapa plano o triangulo e ainda mais correto que
   * no globo -- la nao existe corda afundando. Ver src/areasGlobo.ts.
   */
  setAreas(on: boolean): void;

  /**
   * AS REFERÊNCIAS DO MAPA, uma a uma (costa, países, estados, cidades, vias,
   * classes de área). A tabela é a mesma nos dois motores: src/referencias.ts.
   */
  setReferencias(e: import("./referencias").EstadoDeReferencias): void;

  setIsobars(data: IsobarSet | null): void;
  setIsobarsVisible(on: boolean): void;

  setQuakes(list: Quake[]): void;
  /** ciclones tropicais ativos (NHC); os dois motores desenham o mesmo glifo */
  setCiclones?(list: unknown[]): void;
  /** estações de superfície; existia só no globo até 23/09/2026 */
  setEstacoes?(list: unknown[]): void;
  /** extremos do campo: pinos na malha 3D, marcadores no mapa plano */
  setExtremos?(pontos: unknown[]): void;
  /** sobreposição térmica: a mesma camada de imagem nos dois motores */
  setThermalOverlay?(on: boolean, date: Date): void;
  setFires(list: Fire[]): void;
  setOpenAQ(list: unknown[]): void;
  setHospitals(list: unknown[]): void;
  setClickMarker(lat: number | null, lng: number | null): void;
}

// -----------------------------------------------------------------------------
// CAPACIDADE OPCIONAL
// -----------------------------------------------------------------------------
// O relevo NÃO entrou no MotorGeo, e isso é deliberado. O comentário acima diz
// que um contrato com buraco é pior que contrato nenhum, porque o segundo
// motor implementa o buraco com um corpo vazio e ninguém percebe. O globo
// realmente não sabe desenhar o atlas de elevação — declarar `setRelevo` lá
// para satisfazer o tipo seria exatamente esse buraco.
//
// Então a capacidade fica de fora e é testada em tempo de execução. A interface
// continua sendo a verdade sobre o que os DOIS motores fazem.

export interface MotorComRelevo {
  setRelevo(on: boolean): void;
  /** altitude ou profundidade em metros, do mesmo raster que está na tela */
  alturaEm(lat: number, lng: number): number | null;
}

export function temRelevo(m: MotorGeo | null): m is MotorGeo & MotorComRelevo {
  return !!m && typeof (m as Partial<MotorComRelevo>).setRelevo === "function";
}

// -----------------------------------------------------------------------------
// A MALHA 3D é a segunda capacidade opcional, e fica de fora do `MotorGeo` pela
// mesma razão que o relevo — a razão está escrita acima e vale palavra por
// palavra aqui.
//
// A diferença é de qual motor sabe fazer o quê, e ela é simétrica: o relevo em
// metros existe no MAPA PLANO e não no globo; a malha de campo escalar existe
// no GLOBO e não no plano. Não é distração — no plano a "altura" teria de ser
// desenhada como sombreado ou contorno, que é outra representação, e fingir que
// é a mesma coisa esconderia a diferença de quem lê.
// -----------------------------------------------------------------------------

/** o que a malha precisa saber para transformar valor em altura e em cor */
export interface EscalaMalha {
  lo: number;
  hi: number;
  stops: [number, [number, number, number]][];
  modo: "rampa" | "faixas";
}

export interface MotorComMalha {
  setMalha(campo: unknown | null, escala: EscalaMalha | null): void;
  setMalhaVisivel(on: boolean): void;
  setMalhaExagero(x: number): void;
  setMalhaArame(on: boolean): void;
  setMalhaOpacidade(o: number): void;
  setExtremos(pontos: unknown[]): void;
}

export function temMalha(m: MotorGeo | null): m is MotorGeo & MotorComMalha {
  return !!m && typeof (m as Partial<MotorComMalha>).setMalha === "function";
}
