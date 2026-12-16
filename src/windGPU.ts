// src/windGPU.ts
// -----------------------------------------------------------------------------
// Sistema de simulação de partículas de vento em GPU (WebGL GPGPU + RK2).
// -----------------------------------------------------------------------------

import * as THREE from "three";

export interface WindField {
  nx: number; ny: number;
  u: number[] | Float32Array;
  v: number[] | Float32Array;
  valid?: number[] | Uint8Array;
}

export interface WindFrame {
  key: string;
  field: WindField;
}

/** teto de plausibilidade física para ARMAZENAR: vento de 10 m acima disso não
 *  existe na Terra, e o que passar é erro de desempacotamento. */
const TETO_FISICO = 120;

/** referência da RAMPA DE COR — o valor do backup, preservado. */
const SPEED_MAX = 40;
const FRAME_CACHE = 3;

// Resolução da textura de rastro
const TRAIL_W = 4096;
const TRAIL_H = 2048;

// ---------------------------------------------------------------- avanço --
const UPDATE_FRAG = /* glsl */ `
  precision highp float;
  uniform sampler2D uState;
  uniform sampler2D uWind;
  uniform sampler2D uWindB;
  uniform float uMix;
  uniform float uDt;
  uniform float uSpeed;
  uniform float uSemente;   // ruido do quadro, sempre em [0,1)
  uniform float uDrop;
  uniform vec4 uJanela;   // x0, y0, largura, altura — em UV GLOBAL
  varying vec2 vUv;

  // HASH SEM SENO, E A SEMENTE NAO CRESCE. (25/09/2026)
  //
  // Relato: "quanto mais tempo a camada de vento fica aberta, mais juntas as
  // particulas ficam, deixando lacunas de polo a polo em linhas". Medido, com
  // o relogio da simulacao:
  //
  //     13 s -> pior coluna de longitude a 18% da media
  //     134 s -> 52%      255 s -> 69%      617 s -> 134%
  //
  // A particula vive de 2,7 a 4,5 s e renasce em posicao sorteada, entao a
  // distribuicao deveria achar o equilibrio em segundos e ficar la. O que
  // mudava sem parar era a ENTRADA do sorteio: o relogio ia direto para dentro
  // do hash, e aos 617 s o argumento do seno chegava a 4,6e5 radianos. Nessa
  // faixa a reducao de argumento do seno na GPU perde precisao, o hash deixa
  // de ser branco e vira padrao -- e um sorteio correlacionado de longitude e
  // exatamente uma risca de polo a polo.
  //
  // Duas mudancas, cada uma suficiente sozinha, juntas por seguranca:
  //   1. a semente e um numero em [0,1) trocado por quadro, entao o argumento
  //      do hash fica limitado a ~131 para sempre;
  //   2. o hash nao usa mais seno.
  float hash(vec2 p) {
    vec3 p3 = fract(vec3(p.xyx) * 0.1031);
    p3 += dot(p3, p3.yzx + 33.33);
    return fract((p3.x + p3.y) * p3.z);
  }

  // As partículas continuam guardando posição em UV GLOBAL, mesmo quando a
  // janela é um recorte. É de propósito: a amostragem do campo de vento e a
  // conta de latitude ficam idênticas ao caso do mundo inteiro, e a janela vira
  // um detalhe de onde nascer, onde morrer e onde desenhar.
  bool mundoInteiro() { return uJanela.z > 0.999 && uJanela.w > 0.999; }

  /** Distância para leste desde a borda oeste da janela, com a volta do mundo. */
  float dxNaJanela(float x) { return fract(x - uJanela.x + 1.0); }

  bool foraDaJanela(vec2 p) {
    if (mundoInteiro()) return false;
    return dxNaJanela(p.x) > uJanela.z
        || p.y < uJanela.y
        || p.y > uJanela.y + uJanela.w;
  }

  vec2 getWindVector(vec2 p) {
    vec3 a = texture2D(uWind, p).xyz;
    vec3 b = texture2D(uWindB, p).xyz;
    return mix(a.xy, b.xy, uMix);
  }

  // A APARÊNCIA NÃO PODE DEPENDER DO ZOOM.
  //
  // As partículas guardam posição em UV GLOBAL, mas são desenhadas dentro da
  // janela: a fração de TELA percorrida por segundo é o deslocamento global
  // dividido pelo tamanho da janela. Numa vista de 3°, a janela é 1/58 do
  // mundo — e as partículas atravessavam a tela 58 vezes mais rápido. Como o
  // rastro esmaece a uma taxa fixa por quadro, os riscos também ficavam 58
  // vezes mais longos. Era exatamente isso que virava sopa ao aproximar.
  //
  // Multiplicar o deslocamento pelo tamanho da janela cancela a divisão. Por
  // eixo, e não por um fator único: a janela é mais larga que alta em relação
  // ao mundo (o mundo é 2:1, a tela é 16:9), e um fator só deixaria o
  // movimento vertical ~11% fora.
  //
  // Com a janela no mundo inteiro, uJanela.zw = (1,1) e nada disto muda —
  // é por isso que o globo continua idêntico.
  //
  // O que se perde: a velocidade na tela deixa de ser comparável ENTRE zooms
  // diferentes. Dentro de uma mesma vista continua exata, e a velocidade
  // absoluta é lida na cor e na espessura, que não mexemos.
  vec2 moveRK2(vec2 p, float dt) {
    vec2 v1 = getWindVector(p);
    float lat1 = (0.5 - p.y) * 180.0;
    float cosLat1 = max(cos(radians(lat1)), 0.15);

    // Meio passo (midpoint)
    vec2 d1 = vec2(
      (v1.x * uSpeed * dt * 0.5) / (360.0 * cosLat1) * uJanela.z,
      -(v1.y * uSpeed * dt * 0.5) / 180.0 * uJanela.w
    );
    vec2 mid = vec2(fract(p.x + d1.x + 1.0), clamp(p.y + d1.y, 0.001, 0.999));

    // Amostra no ponto médio para derivar a curvatura real
    vec2 v2 = getWindVector(mid);
    float lat2 = (0.5 - mid.y) * 180.0;
    float cosLat2 = max(cos(radians(lat2)), 0.15);

    vec2 d2 = vec2(
      (v2.x * uSpeed * dt) / (360.0 * cosLat2) * uJanela.z,
      -(v2.y * uSpeed * dt) / 180.0 * uJanela.w
    );

    return vec2(fract(p.x + d2.x + 1.0), clamp(p.y + d2.y, 0.001, 0.999));
  }

  void main() {
    vec4 st = texture2D(uState, vUv);
    vec2 pos = st.xy;
    float age = st.w;

    vec2 wind = getWindVector(pos);
    float spd = length(wind);

    // Atualização curvilínea RK2
    pos = moveRK2(pos, uDt);

    age -= uDt * 0.22;

    float r = hash(vUv * 51.7 + uSemente * 61.0);
    bool dead = age <= 0.0
             || pos.y < 0.015 || pos.y > 0.985
             || spd < 0.05
             || r < uDrop
             // Saiu do recorte: continuar simulando seria gastar partícula em
             // lugar que ninguém está vendo. Renascer dentro da janela mantém
             // TODAS as N partículas úteis, e é o que faz a densidade crescer
             // sozinha ao aproximar em vez de rarear.
             || foraDaJanela(pos);

    if (dead) {
      vec2 cand = vec2(0.5);
      float found = 0.0;
      for (int k = 0; k < 6; k++) {
        float fk = float(k);
        float a1 = hash(vUv * 13.3 + uSemente * 29.0 + fk * 7.1);
        float a2 = hash(vUv * 71.9 - uSemente * 41.0 + fk * 3.7);

        // No mundo inteiro o y vem de um arco-cosseno: sorteio uniforme em UV
        // amontoaria partículas nos polos, onde a projeção comprime a área.
        // Dentro de um recorte pequeno essa distorção é desprezível e o
        // sorteio uniforme é o certo — usar o arco-cosseno ali empurraria tudo
        // para a borda superior da janela.
        vec2 tryPos = mundoInteiro()
          ? vec2(a1, acos(clamp(1.0 - 2.0 * a2, -1.0, 1.0)) / 3.14159265)
          : vec2(fract(uJanela.x + a1 * uJanela.z), uJanela.y + a2 * uJanela.w);

        if (found < 0.5 && length(getWindVector(tryPos)) > 0.05) {
          cand = tryPos;
          found = 1.0;
        }
      }
      pos = cand;
      age = found > 0.5 ? (0.60 + hash(vUv + uSemente * 53.0) * 0.40) : -1.0;
    }

    // saida: dado -- POSICAO em xy, velocidade normalizada em z e idade em w,
    // escritos numa textura de float que o proprio simulador le no quadro
    // seguinte. Converter isto para espaco de exibicao corromperia as
    // coordenadas das particulas: elas nao sao cor, so' ocupam um alvo RGBA.
    gl_FragColor = vec4(pos, clamp(spd / ${SPEED_MAX}.0, 0.0, 1.0), age);
  }
`;

// -------------------------------------------------------------- esmaecer --
const FADE_FRAG = /* glsl */ `
  precision highp float;
  uniform float uFade;
  void main() {
    // saida: dado -- nao pinta nada: compoe um preto com alfa baixo POR CIMA
    // do alvo de rastro, para o traco antigo desvanecer a cada quadro. O
    // resultado fica numa textura intermediaria; quem a exibe e' o DRAW_FRAG,
    // e a decisao de espaco de cor pertence a ele.
    gl_FragColor = vec4(0.0, 0.0, 0.0, uFade);
  }
`;

// ------------------------------------------------------- mudar de janela --
// O RASTRO NAO E APAGADO QUANDO A JANELA SE MOVE: ELE E REPROJETADO.
//
// Apagar era o comportamento original, e o motivo era bom: o rastro pertence a
// uma regiao, e mante-lo cru arrastaria os riscos do lugar antigo por cima do
// novo. So que o preco disso e a tela PISCAR a cada troca de janela -- e no
// globo, girando, a troca acontece a cada poucos graus.
//
// Captura de 23/09/2026: arrastar o globo mostrava um reticulado regular
// aparecendo e sumindo. E o rastro recem-apagado: sem traco acumulado, o que
// sobra na tela sao as particulas soltas, e elas so viram escoamento depois de
// dezenas de quadros.
//
// As duas janelas sao retangulos alinhados no MESMO espaco UV global, entao a
// conversao e afim e cabe num passe de tela cheia: para cada texel da janela
// nova, achar a coordenada global, converter para a janela antiga e amostrar.
// O que estava fora da antiga nasce transparente -- e nasce transparente
// mesmo, e nao preto, senao a borda nova entraria como sombra.
//
// A volta do mundo em x usa fract, a mesma regra do resto do arquivo: uma
// janela sobre o antimeridiano vai de 0,9 a 0,1 passando por 1.
const REMAPA_FRAG = /* glsl */ `
  precision highp float;
  uniform sampler2D uAntigo;
  uniform vec4 uDe;     // janela antiga: x, y, largura, altura
  uniform vec4 uPara;   // janela nova
  varying vec2 vUv;
  void main() {
    // saida: dado -- copia texels de rastro ja compostos; quem decide espaco
    // de cor e o DRAW_FRAG, que exibe esta textura.
    float gx = fract(uPara.x + vUv.x * uPara.z);
    float gy = uPara.y + vUv.y * uPara.w;
    float ox = fract(gx - uDe.x + 1.0) / uDe.z;
    float oy = (gy - uDe.y) / uDe.w;
    if (ox > 1.0 || oy < 0.0 || oy > 1.0) { gl_FragColor = vec4(0.0); return; }
    gl_FragColor = texture2D(uAntigo, vec2(ox, oy));
  }
`;

// -------------------------------------------------------------- desenhar --
const DRAW_VERT = /* glsl */ `
  precision highp float;
  uniform sampler2D uState;
  uniform float uScale;
  uniform float uPonto;    // escala extra por zoom, decidida pelo motor
  uniform vec4 uJanela;
  attribute vec2 aRef;
  varying float vSpeed;
  varying float vAge;

  void main() {
    vec4 st = texture2D(uState, aRef);
    vSpeed = st.z;
    vAge = st.w;

    // A posição é global; o rastro cobre só a janela. Esta divisão é a razão
    // de o zoom deixar de produzir borrão: antes, uma textura de 4096 px do
    // mundo inteiro era ampliada 17x para caber numa vista de 10° e cada
    // partícula virava um quadrado parado na tela. Agora o rastro tem sempre a
    // resolução da vista, e a partícula continua do tamanho de uma partícula.
    float nx = fract(st.x - uJanela.x + 1.0) / uJanela.z;
    float ny = (st.y - uJanela.y) / uJanela.w;

    gl_Position = vec4(nx * 2.0 - 1.0, ny * 2.0 - 1.0, 0.0, 1.0);
    // Linhas expressivas proporcionais à velocidade real do vento
    gl_PointSize = (1.2 + vSpeed * 2.5) * uScale * uPonto;
  }
`;

// RAMPA DE CORES VIBRANTE ESTILO WINDY
const DRAW_FRAG = /* glsl */ `
  precision highp float;
  varying float vSpeed;
  varying float vAge;

  vec3 ramp(float t) {
    vec3 c0 = vec3(0.04, 0.12, 0.45);  // azul escuro profundo
    vec3 c1 = vec3(0.10, 0.55, 0.90);  // elétrico ciano
    vec3 c2 = vec3(0.12, 0.88, 0.60);  // verde esmeralda
    vec3 c3 = vec3(0.65, 0.95, 0.15);  // verde limão neon
    vec3 c4 = vec3(0.98, 0.82, 0.10);  // âmbar brilhante
    vec3 c5 = vec3(0.98, 0.32, 0.12);  // fogo alaranjado
    vec3 c6 = vec3(0.92, 0.12, 0.65);  // magenta/púrpura intenso

    float s = t * 6.0;
    if (s < 1.0) return mix(c0, c1, s);
    if (s < 2.0) return mix(c1, c2, s - 1.0);
    if (s < 3.0) return mix(c2, c3, s - 2.0);
    if (s < 4.0) return mix(c3, c4, s - 3.0);
    if (s < 5.0) return mix(c4, c5, s - 4.0);
    return mix(c5, c6, s - 5.0);
  }

  void main() {
    vec2 d = gl_PointCoord - 0.5;
    float r2 = dot(d, d) * 4.0;
    if (r2 > 1.0) discard;

    float core = exp(-r2 * 4.5);
    float a = clamp(core, 0.0, 1.0);

    if (vAge <= 0.0) discard;
    float fade = smoothstep(0.0, 0.08, vAge) * smoothstep(1.0, 0.55, vAge);

    vec3 col = ramp(vSpeed);
    col += vec3(0.6, 0.7, 0.85) * core * 0.45;

    // PESO POR VELOCIDADE. Todas as partículas tinham a mesma opacidade, e a
    // corrente de jato ficava com o mesmo brilho de uma brisa — a diferença só
    // aparecia na cor. Com o peso, as estruturas saltam do fundo.
    //
    // O piso não é zero de propósito: calmaria é informação. A zona de
    // convergência intertropical, o olho de um ciclone e a sombra de vento de
    // uma serra são todos ausência de vento, e sumiriam.
    //
    // A mesma curva está em ./globo/vento.ts, com teste.
    float peso = 0.35 + 0.65 * smoothstep(0.05, 0.55, vSpeed);

    // 0,78 e não 0,95: com a trilha mais curta a densidade caiu, mas a
    // opacidade individual ainda lavava a superfície. O vento é uma camada
    // SOBRE o planeta, e camada que apaga o que está embaixo não é camada.
    // saida: direta -- a funcao ramp monta a cor com literais escritos na tela,
    // sem passar por sRGBparaLinear em lugar nenhum deste arquivo. Ela nunca
    // foi ao espaco linear, entao nao ha volta a fazer: incluir o chunk aqui
    // clarearia o vento indevidamente. Ver test/cor-saida.mjs.
    gl_FragColor = vec4(col, a * fade * peso * 0.78);
  }
`;

const QUAD_VERT = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = vec4(position.xy, 0.0, 1.0);
  }
`;

/**
 * Quantas vezes a textura e mais fina que a grade.
 *
 * A grade nativa do GFS tem 1440 colunas e da 1; a fonte de recuo Open-Meteo
 * tem 120 e da 8, que e onde a interpolacao existe para valer.
 */
export const fatorDeAmostragem = (nx: number) =>
  Math.max(1, Math.min(8, Math.round(1440 / nx)));

/**
 * O CAMPO DE VENTO VIRA O BUFFER DA TEXTURA. Puro, para ser testavel sem GPU.
 *
 * DOIS CAMINHOS, E ELES DAO O MESMO RESULTADO QUANDO S = 1.
 *
 * `fx = (x + 0,5)/S - 0,5`. Com S = 1 isso e `x`, inteiro, e Catmull-Rom com
 * t = 0 devolve
 *
 *     cr(p0, p1, p2, p3, 0) = 0,5 * 2 * p1 = p1
 *
 * -- exatamente a amostra de onde se partiu. O caminho bicubico estava fazendo
 * 32 chamadas de `at` e 10 de `cr` por pixel, sobre 1.038.240 pixels, para
 * copiar um numero: 33 milhoes de chamadas. Medido no perfil de abertura
 * (tools/sonda-perfil.mjs): `at` 110 ms, `sample` 47 ms, `cr` 42 ms.
 *
 * `forcarBicubico` existe para o teste poder rodar os dois caminhos sobre o
 * mesmo campo e exigir buffers identicos byte a byte. Sem isso a afirmacao
 * "da no mesmo" seria so uma conta no comentario.
 */
export function campoParaBuffer(
  field: WindField, opc: { forcarBicubico?: boolean } = {},
): { buf: Uint16Array; ox: number; oy: number; pico: number } {
  const { nx, ny, u, v } = field;
  if (!nx || !ny || nx <= 0 || ny <= 0) {
    throw new Error(`[windGPU] dimensões de campo inválidas: ${nx}x${ny}`);
  }
  if (!u || !v || u.length < nx * ny || v.length < nx * ny) {
    throw new Error(`[windGPU] arrays u/v incompletos para ${nx}x${ny}`);
  }

  const S = fatorDeAmostragem(nx);
  const ox = nx * S, oy = ny * S;
  const buf = new Uint16Array(ox * oy * 4);
  const h = THREE.DataUtils.toHalfFloat;
  /** pico REAL antes de qualquer corte: distingue ciclone de GRIB quebrado */
  let pico = 0;

  if (S === 1 && !opc.forcarBicubico) {
    const n = nx * ny;
    for (let i0 = 0; i0 < n; i0++) {
      const i = i0 * 4;
      const ru = u[i0] ?? 0, rv = v[i0] ?? 0;
      const mag = Math.hypot(ru, rv);
      if (Number.isFinite(mag) && mag > pico) pico = mag;
      // O `+ 0` NORMALIZA O ZERO NEGATIVO, e nao e supersticao: um campo
      // pode trazer -0 (18 * sen(0) * cos(negativo), por exemplo), e o
      // caminho bicubico o converte em +0 sozinho -- somar zero a -0 da
      // +0. Sem isto os dois caminhos sairiam com bits diferentes em 29
      // de 345.600 valores, e o teste de equivalencia nao poderia exigir
      // igualdade byte a byte. O valor nao muda: -0 e +0 sao o mesmo
      // numero para tudo que o shader faz.
      buf[i] = h(Math.max(-TETO_FISICO, Math.min(TETO_FISICO, ru)) + 0);
      buf[i + 1] = h(Math.max(-TETO_FISICO, Math.min(TETO_FISICO, rv)) + 0);
      buf[i + 2] = h(field.valid ? (field.valid[i0] ? 1 : 0) : 1);
      buf[i + 3] = h(1);
    }
    return { buf, ox, oy, pico };
  }

  const at = (arr: ArrayLike<number>, x: number, y: number) => {
    const xi = ((x % nx) + nx) % nx;
    const yi = y < 0 ? 0 : y >= ny ? ny - 1 : y;
    return arr[yi * nx + xi] ?? 0;
  };
  const cr = (p0: number, p1: number, p2: number, p3: number, t: number) => {
    const t2 = t * t, t3 = t2 * t;
    return 0.5 * (
      2 * p1 +
      (-p0 + p2) * t +
      (2 * p0 - 5 * p1 + 4 * p2 - p3) * t2 +
      (-p0 + 3 * p1 - 3 * p2 + p3) * t3
    );
  };
  const sample = (arr: ArrayLike<number>, fx: number, fy: number) => {
    const x0 = Math.floor(fx), y0 = Math.floor(fy);
    const tx = fx - x0, ty = fy - y0;
    const c: number[] = [];
    for (let j = -1; j <= 2; j++) {
      c.push(cr(at(arr, x0 - 1, y0 + j), at(arr, x0, y0 + j), at(arr, x0 + 1, y0 + j), at(arr, x0 + 2, y0 + j), tx));
    }
    return cr(c[0], c[1], c[2], c[3], ty);
  };

  for (let y = 0; y < oy; y++) {
    const fy = (y + 0.5) / S - 0.5;
    for (let x = 0; x < ox; x++) {
      const fx = (x + 0.5) / S - 0.5;
      const i = (y * ox + x) * 4;

      // O corte é pelo TETO FÍSICO, não pela referência de cor. Eram o mesmo
      // número, e por isso o núcleo de um ciclone (67,8 m/s medidos em
      // 29/07) era aplainado em 40 na ENTRADA — o gradiente da parede do olho
      // desaparecia antes de chegar à tela. A cor continua saturando em 40;
      // o dado não.
      const ru = sample(u, fx, fy), rv = sample(v, fx, fy);
      const mag = Math.hypot(ru, rv);
      if (Number.isFinite(mag) && mag > pico) pico = mag;
      buf[i] = h(Math.max(-TETO_FISICO, Math.min(TETO_FISICO, ru)));
      buf[i + 1] = h(Math.max(-TETO_FISICO, Math.min(TETO_FISICO, rv)));

      if (field.valid) {
        const vx = Math.round(fx), vy = Math.round(fy);
        buf[i + 2] = h(at(field.valid, vx, vy) ? 1 : 0);
      } else {
        buf[i + 2] = h(1);
      }
      buf[i + 3] = h(1);
    }
  }

  return { buf, ox, oy, pico };
}

export class WindGPU {
  get texture(): THREE.Texture { return this.trail.texture; }

  private renderer: THREE.WebGLRenderer;
  private size: number;
  private count: number;
  private pos: THREE.WebGLRenderTarget[] = [];
  private trail!: THREE.WebGLRenderTarget;
  /** alvo gemeo, para reprojetar o rastro sem ler e escrever o mesmo buffer */
  private trailB!: THREE.WebGLRenderTarget;
  private cur = 0;
  private scene = new THREE.Scene();
  private camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  private updateMat: THREE.ShaderMaterial;
  private fadeMat: THREE.ShaderMaterial;
  private remapaMat: THREE.ShaderMaterial;
  private drawMat: THREE.ShaderMaterial;
  private quad: THREE.Mesh;
  private points: THREE.Points;
  private windTex: THREE.DataTexture | null = null;
  private frameTex = new Map<string, THREE.DataTexture>();
  /** pico real do último campo, em m/s, antes do corte */
  lastPeakMs = 0;
  private clock = 0;
  /** Semente do sorteio, em passos de um gerador congruente linear. */
  private semente = 1;
  private disposed = false;
  private trailW = TRAIL_W;
  private trailH = TRAIL_H;
  /**
   * A posicao das particulas esta em float de 32 bits?
   *
   * Quando NAO esta, o passo de um quadro cai abaixo do menor valor
   * representavel e o campo congela -- e a janela de simulacao PIORA isso,
   * porque ela multiplica o passo pela largura da janela. Quem decide a janela
   * precisa saber disto; ver globo/janelaVento.ts.
   */
  posicaoEmFloat = true;
  private fadeEvery = 1;
  private fadeTick = 0;

  /** graus por segundo por m/s — movimento fluido natural */
  speed = 0.12;
  /**
   * Decaimento do rastro por quadro.
   *
   * CORRIGIDO DEPOIS DE VER NA TELA. Eu tinha subido para 0,992 raciocinando
   * sobre comprimento de rastro — 573 quadros contra 305 — e a conta estava
   * certa. O resultado, não: com 40 mil partículas deixando rastro de 573
   * quadros, as trilhas se fecham num TAPETE contínuo. O planeta desaparece
   * debaixo do próprio campo de vento, e um campo de vento que esconde a Terra
   * deixou de ser uma camada e virou um fundo.
   *
   * 0,986 dá ~327 quadros: longo o bastante para o olho ler a CURVA — que é
   * onde estão o vórtice e a cisalhadura — e curto o bastante para sobrar
   * intervalo entre as trilhas.
   *
   * A lição, que já é a terceira neste projeto: a conta responde "quanto", e
   * só a tela responde "quanto é demais".
   */
  fade = 0.986;

  constructor(renderer: THREE.WebGLRenderer, particles = 131072) {
    if (!renderer) throw new Error("[windGPU] renderer é obrigatório");
    if (!particles || particles <= 0) {
      console.warn("[windGPU] particles inválido, usando padrão 131072");
      particles = 131072;
    }
    this.renderer = renderer;
    this.size = Math.max(1, Math.ceil(Math.sqrt(particles)));
    this.count = this.size * this.size;

    this.updateMat = new THREE.ShaderMaterial({
      vertexShader: QUAD_VERT,
      fragmentShader: UPDATE_FRAG,
      uniforms: {
        uState: { value: null },
        uWind: { value: null },
        uWindB: { value: null },
        uMix: { value: 0 },
        uDt: { value: 0 },
        uSpeed: { value: this.speed },
        uSemente: { value: 0 },
        uDrop: { value: 0.002 },
        uJanela: { value: new THREE.Vector4(0, 0, 1, 1) },
      },
      depthTest: false,
      depthWrite: false,
    });

    this.fadeMat = new THREE.ShaderMaterial({
      vertexShader: QUAD_VERT,
      fragmentShader: FADE_FRAG,
      uniforms: { uFade: { value: this.fade } },
      transparent: true,
      depthTest: false,
      depthWrite: false,
      blending: THREE.CustomBlending,
      blendSrc: THREE.ZeroFactor,
      blendDst: THREE.SrcAlphaFactor,
      blendEquation: THREE.AddEquation,
    });

    this.remapaMat = new THREE.ShaderMaterial({
      vertexShader: QUAD_VERT,
      fragmentShader: REMAPA_FRAG,
      uniforms: {
        uAntigo: { value: null },
        uDe: { value: new THREE.Vector4(0, 0, 1, 1) },
        uPara: { value: new THREE.Vector4(0, 0, 1, 1) },
      },
      depthTest: false,
      depthWrite: false,
      blending: THREE.NoBlending,
    });

    this.drawMat = new THREE.ShaderMaterial({
      vertexShader: DRAW_VERT,
      fragmentShader: DRAW_FRAG,
      uniforms: {
        uState: { value: null },
        uScale: { value: 1 },
        uPonto: { value: 1 },
        uJanela: { value: new THREE.Vector4(0, 0, 1, 1) },
      },
      transparent: true,
      depthTest: false,
      depthWrite: false,
      blending: THREE.NormalBlending,
    });

    this.quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.updateMat);
    this.quad.frustumCulled = false;
    this.points = new THREE.Points(new THREE.BufferGeometry(), this.drawMat);
    this.points.frustumCulled = false;

    this.build();
    this.seed();
  }

  private build() {
    if (this.size <= 0) throw new Error(`[windGPU] size inválido: ${this.size}`);
    if (this.trailW <= 0 || this.trailH <= 0) {
      throw new Error(`[windGPU] trail dimensões inválidas: ${this.trailW}x${this.trailH}`);
    }
    // POSICAO EM FLOAT DE 32 BITS, E ISTO E CORRECAO. (23/09/2026)
    //
    // A posicao vivia em half-float, que tem 10 bits de mantissa: perto de
    // 0,35 o menor passo representavel e 2,44e-4. O deslocamento de UM QUADRO,
    // com a velocidade padrao (0,12) e no MUNDO INTEIRO, e:
    //
    //     a 60 Hz   40 m/s -> 2,42e-4   (abaixo: nao anda)
    //     a 20 Hz   40 m/s -> 7,27e-4   (acima: anda)
    //
    // Ou seja, nem o maximo da escala do campo se mexia a 60 Hz. O escoamento
    // que se via no globo afastado existia porque o RENDERIZADOR ESTAVA LENTO
    // -- e so o jato aparecia, que e exatamente o que as capturas mostravam:
    // riscos onde o vento e forte, pontos parados no resto.
    //
    // Com a janela de simulacao (janelaDaCalota) o passo ainda e multiplicado
    // pela largura da janela -- 0,031 a 0,1 raio -- e cai para 2,23e-5 no
    // melhor caso, 11 vezes abaixo do representavel. Captura de 23/09 sobre o
    // Atlantico: reticulado regular de pontos, zero rastro.
    //
    // Em float de 32 bits o menor passo perto de 0,35 e 3,0e-8. O PIOR caso
    // (brisa de 2 m/s, janela mais fechada, quadro de 60 Hz) sobra 12x, e a
    // taxa de quadros deixa de decidir se o vento existe. Ver
    // test/vento-janela.mjs.
    //
    // O recuo para half-float continua existindo para quem nao tiver a
    // extensao, e ai o campo volta a congelar -- por isso ele e REGISTRADO em
    // vez de silencioso.
    const podeFloat = this.renderer.extensions.has("EXT_color_buffer_float");
    this.posicaoEmFloat = podeFloat;
    if (!podeFloat) console.warn("[windGPU] sem EXT_color_buffer_float: posicao em half-float, o vento fraco congela");
    const rtOpts: THREE.RenderTargetOptions = {
      minFilter: THREE.NearestFilter,
      magFilter: THREE.NearestFilter,
      format: THREE.RGBAFormat,
      type: podeFloat ? THREE.FloatType : THREE.HalfFloatType,
      depthBuffer: false,
      stencilBuffer: false,
      generateMipmaps: false,
    };
    this.pos = [
      new THREE.WebGLRenderTarget(this.size, this.size, rtOpts),
      new THREE.WebGLRenderTarget(this.size, this.size, rtOpts),
    ];

    const trailOpts: THREE.RenderTargetOptions = {
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      format: THREE.RGBAFormat,
      type: THREE.UnsignedByteType,
      depthBuffer: false,
      stencilBuffer: false,
      generateMipmaps: false,
    };
    this.trail = new THREE.WebGLRenderTarget(this.trailW, this.trailH, trailOpts);
    this.trail.texture.wrapS = THREE.RepeatWrapping;
    this.trail.texture.wrapT = THREE.ClampToEdgeWrapping;
    this.trailB = new THREE.WebGLRenderTarget(this.trailW, this.trailH, trailOpts);
    this.trailB.texture.wrapS = THREE.RepeatWrapping;
    this.trailB.texture.wrapT = THREE.ClampToEdgeWrapping;
    this.drawMat.uniforms.uScale.value = this.trailW / 1024;

    const refs = new Float32Array(this.count * 2);
    for (let i = 0; i < this.count; i++) {
      refs[i * 2] = ((i % this.size) + 0.5) / this.size;
      refs[i * 2 + 1] = (Math.floor(i / this.size) + 0.5) / this.size;
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("aRef", new THREE.BufferAttribute(refs, 2));
    geo.setAttribute("position", new THREE.BufferAttribute(new Float32Array(this.count * 3), 3));
    this.points = new THREE.Points(geo, this.drawMat);
    this.points.frustumCulled = false;
  }

  private seed() {
    if (this.size <= 0 || this.count <= 0) {
      console.warn("[windGPU] seed chamado com dimensões inválidas, skip");
      return;
    }
    const data = new Float32Array(this.count * 4);
    for (let i = 0; i < this.count; i++) {
      data[i * 4] = Math.random();
      data[i * 4 + 1] = Math.acos(1 - 2 * Math.random()) / Math.PI;
      data[i * 4 + 2] = 0;
      data[i * 4 + 3] = Math.random();
    }
    const tex = new THREE.DataTexture(data, this.size, this.size, THREE.RGBAFormat, THREE.FloatType);
    tex.needsUpdate = true;

    const mat = new THREE.MeshBasicMaterial({ map: tex });
    const q = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), mat);
    q.frustumCulled = false;
    const s = new THREE.Scene();
    s.add(q);

    const prev = this.renderer.getRenderTarget();
    for (const rt of this.pos) {
      this.renderer.setRenderTarget(rt);
      this.renderer.render(s, this.camera);
    }
    // OS DOIS ALVOS DE RASTRO, e nao so o ativo.
    //
    // Um render target recem-criado contem MEMORIA NAO INICIALIZADA -- na
    // pratica, sobras do que a GPU tinha ali. Deixar o gemeo sujo e apostar
    // que a reprojecao sempre escreve cada texel antes de alguem ler; e ela
    // escreve, mas a aposta nao se paga em nada e o sintoma seria blocos
    // retangulares aparecendo do nada.
    //
    // `resize` (troca de degrau de qualidade) recria os dois e chama isto --
    // e troca de degrau acontece justamente quando o quadro fica pesado, que
    // e quando a pessoa esta arrastando o globo.
    const corAnterior = new THREE.Color();
    this.renderer.getClearColor(corAnterior);
    const alfaAnterior = this.renderer.getClearAlpha();
    this.renderer.setClearColor(0x000000, 0);
    for (const rt of [this.trail, this.trailB]) {
      this.renderer.setRenderTarget(rt);
      this.renderer.clear(true, false, false);
    }
    // E A COR DE LIMPEZA VOLTA AO QUE ERA.
    //
    // `limparRastro` sempre restaurou; `seed` nunca. Como ela roda na criacao
    // e a cada troca de degrau, o renderizador ficava com preto transparente
    // como cor de limpeza -- herdada por quem desenhasse depois sem definir a
    // sua.
    this.renderer.setClearColor(corAnterior, alfaAnterior);
    this.renderer.setRenderTarget(prev);

    tex.dispose();
    mat.dispose();
    q.geometry.dispose();
  }

  /**
   * Recorta a simulação a uma janela do mundo, em UV global.
   *
   * `x0` pode ser qualquer número: ele é trazido para [0,1) e a janela pode
   * atravessar a emenda do antimeridiano — é o caso normal quando se olha o
   * Pacífico. Passar (0, 0, 1, 1) volta ao mundo inteiro, que é o que o globo
   * usa e por onde tudo isto continua idêntico ao que era.
   *
   * O RASTRO É APAGADO a cada mudança. Ele é uma acumulação amarrada a uma
   * região: mantê-lo ao trocar de janela arrastaria os riscos do lugar antigo
   * por cima do novo. Por isso quem chama deve esperar a vista PARAR antes de
   * rejanelar — durante o movimento, o plano do vento acompanha o mapa em
   * coordenada de mundo e continua correto.
   */
  setJanela(x0: number, y0: number, w: number, h: number) {
    const largura = Math.max(0.002, Math.min(1, w));
    const altura = Math.max(0.002, Math.min(1, h));
    const oeste = ((x0 % 1) + 1) % 1;
    const sul = Math.max(0, Math.min(1 - altura, y0));

    const atual = this.updateMat.uniforms.uJanela.value as THREE.Vector4;
    if (atual.x === oeste && atual.y === sul && atual.z === largura && atual.w === altura) return;

    const antiga = new THREE.Vector4(atual.x, atual.y, atual.z, atual.w);
    atual.set(oeste, sul, largura, altura);
    (this.drawMat.uniforms.uJanela.value as THREE.Vector4).set(oeste, sul, largura, altura);
    this.reprojetarRastro(antiga, atual);
  }

  /**
   * Leva o rastro acumulado da janela antiga para a nova.
   *
   * Substituiu `limparRastro` nesta transicao. Ver a nota do REMAPA_FRAG: o
   * apagamento era o que fazia a tela piscar a cada giro do globo, e o que
   * deixava na tela o reticulado de particulas sem traco.
   */
  private reprojetarRastro(de: THREE.Vector4, para: THREE.Vector4) {
    const prevRT = this.renderer.getRenderTarget();
    const prevAuto = this.renderer.autoClear;
    this.renderer.autoClear = false;

    this.remapaMat.uniforms.uAntigo.value = this.trail.texture;
    (this.remapaMat.uniforms.uDe.value as THREE.Vector4).copy(de);
    (this.remapaMat.uniforms.uPara.value as THREE.Vector4).copy(para);

    this.quad.material = this.remapaMat;
    this.scene.clear();
    this.scene.add(this.quad);
    this.renderer.setRenderTarget(this.trailB);
    this.renderer.render(this.scene, this.camera);

    // Troca os dois alvos: o reprojetado passa a ser o rastro.
    const t = this.trail; this.trail = this.trailB; this.trailB = t;

    this.renderer.autoClear = prevAuto;
    this.renderer.setRenderTarget(prevRT);
  }

  /** Escala extra do ponto, para o motor encolher a partícula ao aproximar. */
  set escalaPonto(v: number) {
    this.drawMat.uniforms.uPonto.value = Math.max(0.2, Math.min(3, v));
  }

  /**
   * Apaga o rastro. Sobrou para quando a GRADE muda -- campo novo, outra hora
   * do modelo -- que e o unico caso em que o traco antigo descreve outro
   * vento. Mudanca de JANELA nao apaga mais nada: ver reprojetarRastro.
   */
  limparRastro() {
    const prev = this.renderer.getRenderTarget();
    const cor = new THREE.Color();
    this.renderer.getClearColor(cor);
    const alfa = this.renderer.getClearAlpha();

    this.renderer.setRenderTarget(this.trail);
    this.renderer.setClearColor(0x000000, 0);
    this.renderer.clear(true, false, false);

    this.renderer.setRenderTarget(prev);
    this.renderer.setClearColor(cor, alfa);
  }

  setField(field: WindField | null, key = "único") {
    if (!field) { this.setFrames(null, null, 0); return; }
    this.setFrames({ key, field }, null, 0);
  }

  setFrames(a: WindFrame | null, b: WindFrame | null, mix: number) {
    if (a && (!a.field || !a.field.nx || !a.field.ny || !a.field.u || !a.field.v)) {
      console.warn("[windGPU] frame A com campo inválido, ignorando");
      return;
    }
    if (b && (!b.field || !b.field.nx || !b.field.ny || !b.field.u || !b.field.v)) {
      console.warn("[windGPU] frame B com campo inválido, tratando como nulo");
      b = null;
    }
    const uni = this.updateMat.uniforms;

    if (!a) {
      this.windTex = null;
      uni.uWind.value = null;
      uni.uWindB.value = null;
      uni.uMix.value = 0;
      this.evict(new Set());
      return;
    }

    const texA = this.textureFor(a);
    const texB = b ? this.textureFor(b) : texA;

    this.windTex = texA;
    uni.uWind.value = texA;
    uni.uWindB.value = texB;
    uni.uMix.value = b ? Math.max(0, Math.min(1, mix)) : 0;

    this.evict(new Set([a.key, b?.key].filter(Boolean) as string[]));
  }

  setMix(mix: number) {
    this.updateMat.uniforms.uMix.value = Math.max(0, Math.min(1, mix));
  }

  private textureFor(frame: WindFrame): THREE.DataTexture {
    const hit = this.frameTex.get(frame.key);
    if (hit) {
      this.frameTex.delete(frame.key);
      this.frameTex.set(frame.key, hit);
      return hit;
    }
    const tex = this.buildTexture(frame.field);
    this.frameTex.set(frame.key, tex);
    return tex;
  }

  private evict(keep: Set<string>) {
    for (const [key, tex] of [...this.frameTex]) {
      if (this.frameTex.size <= FRAME_CACHE) break;
      if (keep.has(key)) continue;
      tex.dispose();
      this.frameTex.delete(key);
    }
  }

  private buildTexture(field: WindField): THREE.DataTexture {
    const { buf, ox, oy, pico } = campoParaBuffer(field);
    this.lastPeakMs = +pico.toFixed(1);
    return this.texturaDoBuffer(buf, ox, oy);
  }

  /** A textura do campo, com os mesmos parametros nos dois caminhos de
   *  buildTexture -- o rapido e o bicubico. Num lugar so para nao
   *  divergirem: wrapS repetido e o que faz o antimeridiano fechar. */
  private texturaDoBuffer(buf: Uint16Array, ox: number, oy: number): THREE.DataTexture {
    const tex = new THREE.DataTexture(buf, ox, oy, THREE.RGBAFormat, THREE.HalfFloatType);
    tex.magFilter = THREE.LinearFilter;
    tex.minFilter = THREE.LinearFilter;
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.ClampToEdgeWrapping;
    tex.generateMipmaps = false;
    tex.needsUpdate = true;
    return tex;
  }

  resize(trailW: number, particles: number, fadeEvery = 1) {
    if (!trailW || trailW <= 0 || !particles || particles <= 0) {
      console.warn(`[windGPU] resize ignorado: trailW=${trailW}, particles=${particles}`);
      return;
    }
    this.fadeEvery = Math.max(1, fadeEvery);
    const size = Math.max(1, Math.ceil(Math.sqrt(particles)));
    const trailH = Math.max(1, Math.round(trailW / 2));
    if (size === this.size && trailW === this.trailW) return;

    for (const rt of this.pos) rt.dispose();
    this.trail?.dispose();
    this.trailB?.dispose();
    this.points.geometry.dispose();

    this.size = size;
    this.count = size * size;
    this.trailW = trailW;
    this.trailH = trailH;
    this.build();
    this.seed();
  }

  step(dt: number) {
    if (this.disposed || !this.windTex) return;
    const d = Math.min(dt, 0.05);
    this.clock += d;
    this.fadeTick++;

    const prevRT = this.renderer.getRenderTarget();
    const prevAuto = this.renderer.autoClear;
    this.renderer.autoClear = false;

    const nxt = 1 - this.cur;

    // 1. avanço das partículas com amostragem corrigida Y e RK2
    this.updateMat.uniforms.uState.value = this.pos[this.cur].texture;
    this.updateMat.uniforms.uDt.value = d;
    this.updateMat.uniforms.uSpeed.value = this.speed;
    // A SEMENTE NAO E O RELOGIO: ver o comentario do hash. Um gerador
    // congruente linear devolve um numero novo por quadro, sempre em [0,1).
    this.semente = (this.semente * 1103515245 + 12345) % 2147483648;
    this.updateMat.uniforms.uSemente.value = this.semente / 2147483648;
    this.quad.material = this.updateMat;
    this.scene.clear();
    this.scene.add(this.quad);
    this.renderer.setRenderTarget(this.pos[nxt]);
    this.renderer.clear(true, false, false);
    this.renderer.render(this.scene, this.camera);

    // 2. rastro: decai por mistura e recebe as partículas
    this.renderer.setRenderTarget(this.trail);

    const doFade = this.fadeTick % this.fadeEvery === 0;
    if (doFade) {
      this.fadeMat.uniforms.uFade.value = this.fade;
      this.quad.material = this.fadeMat;
      this.scene.clear();
      this.scene.add(this.quad);
      this.renderer.render(this.scene, this.camera);
    }

    this.drawMat.uniforms.uState.value = this.pos[nxt].texture;
    this.scene.clear();
    this.scene.add(this.points);
    this.renderer.render(this.scene, this.camera);

    this.renderer.autoClear = prevAuto;
    this.renderer.setRenderTarget(prevRT);
    this.cur = nxt;
  }

  dispose() {
    this.disposed = true;
    for (const rt of this.pos) rt.dispose();
    this.trail?.dispose();
    this.trailB?.dispose();
    for (const tex of this.frameTex.values()) tex.dispose();
    this.frameTex.clear();
    this.windTex = null;
    this.updateMat.dispose();
    this.fadeMat.dispose();
    this.drawMat.dispose();
    this.quad.geometry.dispose();
    this.points.geometry.dispose();
  }
}