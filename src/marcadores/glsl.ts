// src/marcadores/glsl.ts
// -----------------------------------------------------------------------------
// O DESENHO DOS MARCADORES, em GLSL, compartilhado pelo globo e pelo mapa.
// -----------------------------------------------------------------------------
// Cada ponto é um sprite quadrado; dentro dele o glifo é desenhado por
// DISTÂNCIA, não por textura. Isso dá três coisas de graça: nitidez em
// qualquer tamanho e densidade de tela, animação sem custo de CPU (o sismo
// pulsa, o ciclone gira) e zero requisições.
//
// REGRAS QUE VALEM PARA TODOS OS GLIFOS, e o motivo de cada uma:
//
//   HALO ESCURO POR FORA -- um ponto claro sobre o deserto do Sentinel-2
//   desaparece. O halo é a única coisa que garante contraste sobre QUALQUER
//   base, e foi o que motivou reescrever os marcadores.
//
//   NÚCLEO CLARO NO CENTRO -- o olho localiza o ponto exato da ocorrência. Sem
//   ele, um anel bonito não diz ONDE aconteceu.
//
//   NADA DE SERRILHADO -- as bordas usam smoothstep sobre a distância, com
//   largura de meio pixel do sprite.
//
// ATENÇÃO (CLAUDE.md, regra 1): nenhuma crase neste arquivo dentro do shader.
// Identificadores em comentário de shader vão sem crase.
// -----------------------------------------------------------------------------

/**
 * O VÉRTICE DO MARCADOR, igual nos dois motores.
 *
 * O tamanho é em PIXELS DE TELA, e não em unidades de mundo: uma ocorrência
 * tem o mesmo peso visual perto e longe, que é o contrário do que a
 * perspectiva faria. Quem decide a escala global é cada motor (`uEscala`).
 *
 * -----------------------------------------------------------------------------
 * O LADO DE TRÁS DO PLANETA: por ângulo, e não por profundidade
 * -----------------------------------------------------------------------------
 * O sprite é um quadrado virado para a câmera. Com teste de profundidade
 * ligado, perto da borda do disco a própria esfera passa À FRENTE de metade do
 * quadrado e corta o símbolo -- ele parece "entrar no chão" e sumir em pedaços
 * ao girar o globo. Foi o relato de 23/09/2026.
 *
 * Aqui o teste de profundidade sai e a decisão passa a ser GEOMÉTRICA: o
 * cosseno entre a normal do ponto (que na esfera é a própria posição) e a
 * direção da câmera diz se a ocorrência está do lado de cá. O marcador
 * desaparece com desvanecimento ANTES da borda, e nunca é cortado.
 *
 * `uEsfera` é 0 no mapa plano, onde não existe lado de trás.
 */
export const MARCA_VERT = /* glsl */ `
  precision highp float;
  attribute float aTam;
  attribute float aTipo;
  attribute float aFase;
  attribute float aFracao;
  attribute float aGiro;
  attribute vec3 aCor;
  uniform float uEscala;
  uniform float uEsfera;
  varying vec3 vCor;
  varying float vTipo, vFase, vFracao, vGiro, vFrente;
  void main() {
    vCor = aCor; vTipo = aTipo; vFase = aFase; vFracao = aFracao; vGiro = aGiro;
    vFrente = 1.0;
    if (uEsfera > 0.5) {
      // O centro do planeta e a origem da cena, entao a normal do ponto e a
      // propria posicao normalizada.
      vec3 nrm = normalize(position);
      vec3 paraCamera = normalize(cameraPosition - position);
      // A faixa comeca ANTES da borda geometrica (0,0): um simbolo exatamente
      // no limbo esta de perfil, e mante-lo inteiro ali e o que produzia a
      // sensacao de ele atravessar o terreno.
      vFrente = smoothstep(-0.02, 0.18, dot(nrm, paraCamera));
    }
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    // O sprite tambem ENCOLHE ao chegar na borda: sumir de tamanho junto com a
    // opacidade le como "virou para o outro lado", e nao como "apagou".
    gl_PointSize = aTam * uEscala * mix(0.55, 1.0, vFrente);
  }
`;

/**
 * Funções de glifo. Espera:
 *   p       posição dentro do sprite, de -1 a 1
 *   tempo   segundos
 *   fase    0 a 1, própria de cada marcador
 *   fracao  0 a 1, o que o medidor mostra
 *   giro    +1 ou -1 (sentido do ciclone)
 * Devolve cor e alfa já compostos com o halo.
 */
export const GLSL_GLIFOS = /* glsl */ `
  const float PI_G = 3.14159265359;

  float anelSuave(float r, float raio, float esp) {
    return smoothstep(esp, 0.0, abs(r - raio));
  }

  // Disco com borda macia: o miolo de quase todo glifo.
  float disco(float r, float raio, float suave) {
    return 1.0 - smoothstep(raio - suave, raio + suave, r);
  }

  // CADA SISMO POR SI, E LEGIVEL PARADO. (14/10/2026)
  //
  // O agrupamento saiu por pedido direto -- "eu gostava da visao de cada um"
  // (ver SEM_AGRUPAMENTO em src/marcadores/agrupamento.ts). Isso muda o que o
  // glifo precisa fazer: antes ele era um ponto entre poucos sobreviventes,
  // agora sao CENTENAS na tela ao mesmo tempo, e a versao anterior punha onda
  // de choque animada em todos eles -- inclusive nos M3. O resultado era
  // confete, e confete nao e visao de cada um: e borrao com mais passos.
  //
  // Tres mudancas, e as tres sao sobre leitura:
  //
  //   1. ANEL DE MAGNITUDE ESTATICO. A espessura dele e a magnitude. Isso
  //      sobrevive a uma captura de tela, e a animacao nao -- quem olha um
  //      quadro parado tambem tem que conseguir ordenar os eventos.
  //   2. NUCLEO FINO E SEPARADO. O epicentro e um disco pequeno, com um vao
  //      escuro entre ele e o anel: duas formas que o olho conta, em vez de
  //      uma bolha que cresce. No sprite de 12 px o vao e que salva.
  //   3. ONDA SO DO MEDIO PARA CIMA. fracao = (mag - 2,5)/5, entao M4 da 0,30
  //      e M5 da 0,50: a onda entra entre os dois e so o evento que importa
  //      se move. Calma a tela e faz o grande saltar -- que era o objetivo do
  //      canal de movimento desde o inicio.
  vec4 glifoSismo(vec2 p, float tempo, float fase, float fracao, vec3 cor) {
    float r = length(p);
    float f = clamp(fracao, 0.0, 1.0);

    // 1. O ANEL. Raio fixo para os eventos ficarem comparaveis entre si; so a
    // espessura fala. Fixar o raio e o que permite comparar dois sismos lado
    // a lado sem medir -- se o raio variasse, espessura e raio se confundiriam.
    float esp = 0.035 + 0.085 * f;
    float anel = anelSuave(r, 0.58, esp);

    // 2. O NUCLEO, e o vao escuro que o separa do anel.
    float nucleo = disco(r, 0.17 + 0.04 * f, 0.045);
    float batida = 0.5 + 0.5 * sin(tempo * (1.6 - 0.8 * f) * 6.2831 + fase * 6.2831);

    float a = max(anel, nucleo);
    // O nucleo quase branco: ele e o ponto, e ponto tem que ser o mais claro
    // da figura. O anel pulsa de leve na cor propria.
    vec3 c = mix(cor, vec3(1.0), 0.62 * nucleo + 0.12 * anel * batida);

    // 3. A ONDA. Fora do evento medio para cima ela nem e calculada.
    float onda = smoothstep(0.30, 0.55, f);
    if (onda > 0.001) {
      float velocidade = 0.62 - 0.34 * f;
      float espessura = 0.05 + 0.07 * f;
      for (int i = 0; i < 3; i++) {
        // O terceiro anel so existe no evento grande; o segundo, do medio para
        // cima. Sem isso o sismo de M5 fica tao ocupado quanto o de M7,5.
        float vivo = step(float(i), 0.5 + 2.5 * f);
        float t = fract(tempo * velocidade + fase + float(i) * 0.333);
        float raio = mix(0.62, 1.05, t);
        // A frente perde energia com a distancia: (1-t)^2 e mais proximo do
        // que se ve numa onda real que o decaimento linear.
        float queda = (1.0 - t) * (1.0 - t);
        float pulso = anelSuave(r, raio, espessura) * queda * vivo * onda * 0.85;
        a += pulso;
        c = mix(c, mix(cor, vec3(1.0), 0.25), clamp(pulso, 0.0, 1.0));
      }
    }
    return vec4(c, clamp(a, 0.0, 1.0));
  }

  vec4 glifoAr(vec2 p, float tempo, float fase, float fracao, vec3 cor) {
    float r = length(p);
    // ANEL MEDIDOR: o arco preenchido e a posicao na escala. Assim o simbolo
    // informa mesmo para quem nao distingue as cores.
    float ang = atan(p.y, p.x) / (2.0 * PI_G) + 0.5;   // 0 a 1, comecando a oeste
    float trilho = anelSuave(r, 0.70, 0.13);
    float preenchido = step(ang, clamp(fracao, 0.02, 1.0));
    float a = trilho * (0.22 + 0.78 * preenchido);
    vec3 c = mix(cor * 0.45, cor, preenchido);
    // Miolo: leitura do ponto exato da estacao.
    float nucleo = disco(r, 0.26, 0.06);
    a += nucleo;
    c = mix(c, mix(cor, vec3(1.0), 0.3), nucleo);
    return vec4(c, clamp(a, 0.0, 1.0));
  }

  // O FOCO DE CALOR GANHA BRASA E FAGULHA. (14/10/2026)
  //
  // fracao chega com a potencia radiativa normalizada (FRP, ver
  // marcadorDeFoco). Ela decide tres coisas, e todas sao sobre ENERGIA:
  //
  //   o tamanho da chama      -- quanto o contorno avanca
  //   a temperatura do nucleo -- do laranja ao branco, como brasa de verdade
  //   quantas fagulhas sobem  -- o foco forte cospe; o fraco so brilha
  //
  // A chama tremula com harmonicos em frequencias nao inteiras entre si: com
  // frequencias proporcionais o contorno fecha um ciclo visivel e o olho
  // percebe repeticao, que e o que faz fogo de desenho parecer falso.
  vec4 glifoFogo(vec2 p, float tempo, float fase, float fracao, vec3 cor) {
    float r = length(p);
    float ang = atan(p.y, p.x);
    float f = clamp(fracao, 0.0, 1.0);

    float tremor = 0.10 * sin(ang * 3.0 + tempo * 3.0 + fase * 12.0)
                 + 0.06 * sin(ang * 5.0 - tempo * 4.3 + fase * 7.0)
                 + 0.04 * sin(ang * 8.3 + tempo * 6.7 + fase * 3.0) * f;
    float raio = 0.40 + 0.24 * f + tremor;
    float a = disco(r, raio, 0.16);

    // A BRASA: o nucleo vai do laranja ao branco conforme a potencia. E a
    // mesma leitura de um ferro no fogo, e por isso nao precisa de legenda.
    vec3 quente = mix(vec3(1.0, 0.72, 0.30), vec3(1.0, 0.98, 0.90), f);
    vec3 c = mix(cor, quente, disco(r, raio * (0.38 + 0.12 * f), 0.22) * (0.6 + 0.35 * f));

    // FAGULHAS: pontos que sobem e apagam. Quatro orbitas defasadas, cada uma
    // com sua propria velocidade -- so aparecem no foco forte.
    for (int i = 0; i < 4; i++) {
      float fi = float(i);
      float t = fract(tempo * (0.9 + 0.22 * fi) + fase + fi * 0.27);
      // Sobe e abre: a fagulha nasce na brasa e se afasta do centro.
      float alturaF = mix(0.12, 0.95, t);
      float desvio = sin((fase + fi) * 31.7) * 0.34 * t;
      vec2 q = p - vec2(desvio, alturaF);
      float brilho = disco(length(q), 0.055 * (1.0 - t * 0.6), 0.05)
                   * (1.0 - t) * step(0.45, f);
      a += brilho;
      c = mix(c, vec3(1.0, 0.93, 0.72), clamp(brilho, 0.0, 1.0));
    }

    // Fumaca de luz em volta, para o foco existir mesmo com 8 px na tela. Ela
    // cresce com a potencia: um incendio grande ilumina mais longe.
    a += exp(-r * (3.4 - 1.0 * f)) * (0.30 + 0.25 * f);
    return vec4(c, clamp(a, 0.0, 1.0));
  }

  // O GRUPO: quantos eventos ha ali, sem escrever numero.
  //
  // Numero dentro de um sprite de 30 px e ilegivel e custa um atlas de fonte.
  // A contagem vai para o rotulo (que aparece ao passar o cursor); o desenho
  // diz a ORDEM DE GRANDEZA por AREA -- o raio cresce com a raiz da contagem,
  // entao a area cresce com a contagem, que e a unica regra que nao engana.
  //
  // As contas no anel sao a leitura fina: ate seis, acendendo com a fracao.
  vec4 glifoGrupo(vec2 p, float tempo, float fase, float fracao, vec3 cor) {
    float r = length(p);
    float f = clamp(fracao, 0.0, 1.0);

    // Disco translucido: ele e um agregado, e nao um evento no lugar.
    float a = disco(r, 0.58, 0.07) * 0.45;
    vec3 c = cor;
    a += anelSuave(r, 0.58, 0.05);

    // Respiracao lenta, para o grupo nao competir com os eventos soltos.
    float batida = 0.5 + 0.5 * sin(tempo * 0.8 + fase * 6.2831);
    a += anelSuave(r, 0.70 + 0.06 * batida, 0.035) * 0.40;

    // As contas, distribuidas no anel.
    for (int i = 0; i < 6; i++) {
      float fi = float(i);
      float aceso = step(fi, f * 6.0);
      float alvo = (fi + 0.5) * (6.2831 / 6.0);
      vec2 q = vec2(cos(alvo), sin(alvo)) * 0.58;
      float conta = disco(length(p - q), 0.085, 0.045) * aceso;
      a += conta * 0.9;
      c = mix(c, vec3(1.0), clamp(conta * 0.5, 0.0, 1.0));
    }
    return vec4(c, clamp(a, 0.0, 1.0));
  }

  vec4 glifoCiclone(vec2 p, float tempo, float fase, float fracao, vec3 cor, float giro) {
    float r = length(p);
    if (r > 1.0) return vec4(0.0);
    float ang = atan(p.y, p.x);
    // DUAS ESPIRAIS LOGARITMICAS girando: e a forma que a imagem de satelite
    // mostra, e ela diz o hemisferio pelo sentido do giro.
    float espiral = sin(2.0 * ang + log(max(r, 0.06)) * 5.0 - giro * tempo * 1.1 + fase * 6.28);
    float bracos = smoothstep(0.35, 0.95, espiral) * smoothstep(1.0, 0.72, r) * smoothstep(0.12, 0.30, r);
    // O OLHO: um buraco limpo no centro, com parede em volta. Sem ele o
    // simbolo vira um borrao e perde o que o torna reconhecivel.
    float parede = anelSuave(r, 0.20, 0.06);
    float olho = disco(r, 0.13, 0.04);
    float a = bracos * (0.55 + 0.45 * fracao) + parede * 0.9;
    vec3 c = mix(cor, vec3(1.0), 0.25 * parede + 0.15 * bracos);
    // O olho subtrai: fica escuro e vazado, como na imagem real.
    a *= (1.0 - olho * 0.92);
    return vec4(c, clamp(a, 0.0, 1.0));
  }

  vec4 glifoEstacao(vec2 p, float tempo, float fase, float fracao, vec3 cor) {
    // Losango: forma angular, que se distingue de todo o resto a 12 px.
    float d = abs(p.x) + abs(p.y);
    float a = (1.0 - smoothstep(0.62, 0.72, d)) * smoothstep(0.34, 0.44, d);
    a += disco(length(p), 0.18, 0.05);
    return vec4(mix(cor, vec3(1.0), 0.25), clamp(a, 0.0, 1.0));
  }

  vec4 glifoHospital(vec2 p, float tempo, float fase, float fracao, vec3 cor) {
    // Cruz dentro de um quadrado arredondado: o simbolo universal, e nao um
    // ponto colorido que precisa de legenda para dizer o que e.
    vec2 q = abs(p);
    float quadrado = 1.0 - smoothstep(0.62, 0.72, max(q.x, q.y));
    float cruz = max(1.0 - smoothstep(0.16, 0.22, q.x), 1.0 - smoothstep(0.16, 0.22, q.y));
    cruz *= 1.0 - smoothstep(0.46, 0.54, max(q.x, q.y));
    vec3 c = mix(cor, vec3(1.0), cruz);
    return vec4(c, clamp(quadrado, 0.0, 1.0));
  }

  vec4 glifoAviso(vec2 p, float tempo, float fase, float fracao, vec3 cor) {
    // Triangulo apontando para cima, com pulso lento: aviso pede atencao sem
    // roubar a tela.
    vec2 q = vec2(abs(p.x), p.y);
    float d = max(q.x * 0.866 + q.y * 0.5, -q.y * 0.5 + 0.0) ;
    float tri = 1.0 - smoothstep(0.42, 0.50, d);
    float pisca = 0.75 + 0.25 * sin(tempo * 2.0 + fase * 6.28);
    float exclamacao = (1.0 - smoothstep(0.05, 0.09, abs(p.x))) * smoothstep(-0.28, -0.22, p.y) * (1.0 - smoothstep(0.12, 0.18, p.y));
    vec3 c = mix(cor, vec3(0.12), exclamacao);
    return vec4(c, clamp(tri * pisca, 0.0, 1.0));
  }

  vec4 glifoExtremo(vec2 p, float tempo, float fase, float fracao, vec3 cor) {
    // A FORMA vem da fracao: 0 = maximo (triangulo para cima), 0,5 = sela (X),
    // 1 = minimo (triangulo para baixo). E a convencao da carta sinotica, e
    // ela nao depende de cor -- quem nao distingue vermelho de azul ainda le.
    float a;
    if (fracao < 0.25 || fracao > 0.75) {
      // Triangulo: para cima no maximo, invertido no minimo.
      vec2 q = vec2(abs(p.x), fracao > 0.75 ? -p.y : p.y);
      float d = max(q.x * 0.866 + q.y * 0.5, -q.y * 0.5);
      a = 1.0 - smoothstep(0.40, 0.48, d);
    } else {
      // Sela: duas barras cruzadas, sem preenchimento no meio.
      vec2 r45 = vec2(p.x + p.y, p.x - p.y) * 0.7071;
      float barra = min(1.0 - smoothstep(0.12, 0.18, abs(r45.x)),
                        1.0) * step(abs(r45.y), 0.62);
      float barra2 = min(1.0 - smoothstep(0.12, 0.18, abs(r45.y)),
                        1.0) * step(abs(r45.x), 0.62);
      a = max(barra, barra2);
    }
    return vec4(mix(cor, vec3(1.0), 0.18), clamp(a, 0.0, 1.0));
  }

  /** O glifo do tipo pedido, com o halo escuro que o faz sobreviver a qualquer base. */
  vec4 marcador(float tipo, vec2 p, float tempo, float fase, float fracao, vec3 cor, float giro) {
    vec4 g;
    if (tipo < 0.5)      g = glifoSismo(p, tempo, fase, fracao, cor);
    else if (tipo < 1.5) g = glifoAr(p, tempo, fase, fracao, cor);
    else if (tipo < 2.5) g = glifoFogo(p, tempo, fase, fracao, cor);
    else if (tipo < 3.5) g = glifoCiclone(p, tempo, fase, fracao, cor, giro);
    else if (tipo < 4.5) g = glifoEstacao(p, tempo, fase, fracao, cor);
    else if (tipo < 5.5) g = glifoHospital(p, tempo, fase, fracao, cor);
    else if (tipo < 6.5) g = glifoAviso(p, tempo, fase, fracao, cor);
    else if (tipo < 7.5) g = glifoExtremo(p, tempo, fase, fracao, cor);
    else                 g = glifoGrupo(p, tempo, fase, fracao, cor);

    // O HALO. Escuro, largo e fraco: ele nao aparece como forma, mas separa o
    // glifo de qualquer fundo. Fica ATRAS (alfa somado por baixo).
    float r = length(p);
    float halo = smoothstep(1.0, 0.45, r) * 0.45;
    float a = g.a + halo * (1.0 - g.a);
    if (a < 0.004) discard;
    vec3 c = mix(vec3(0.02, 0.03, 0.05), g.rgb, g.a / max(a, 1e-4));
    return vec4(c, a);
  }
`;

/**
 * O FRAGMENTO DO MARCADOR: desenha o glifo do tipo que veio no atributo.
 *
 * `gl_PointCoord` cresce para baixo, e os glifos são escritos com o y para
 * cima -- a inversão está aqui, num lugar só, para não ser esquecida num dos
 * dois motores e sair com o ciclone girando ao contrário.
 */
/** Cabeçalho do fragmento: o que o glifo precisa receber do vértice. */
const MARCA_FRAG_CABECA = /* glsl */ `
  precision highp float;
  uniform float uTempo;
  varying vec3 vCor;
  varying float vTipo, vFase, vFracao, vGiro, vFrente;
`;

/** Corpo: inverte o y do sprite e desenha o glifo do tipo que veio. */
const MARCA_FRAG_CORPO = /* glsl */ `
  void main() {
    // Do lado de la do planeta nao ha o que desenhar: sai antes de tudo.
    if (vFrente < 0.01) discard;
    vec2 p = vec2(gl_PointCoord.x - 0.5, 0.5 - gl_PointCoord.y) * 2.0;
    vec4 c = marcador(vTipo, p, uTempo, vFase, vFracao, vCor, vGiro);
    gl_FragColor = vec4(c.rgb, c.a * vFrente);
    #include <colorspace_fragment>
  }
`;

/**
 * O FRAGMENTO DO MARCADOR: cabeçalho, biblioteca de glifos e corpo.
 *
 * Montado por `join`, e não por concatenação de dois literais na mesma linha:
 * o verificador de shader (`test/cor-saida.mjs`) lê cada template literal
 * inteiro, e uma crase de fechamento seguida de outra de abertura na mesma
 * linha é exatamente o padrão que ele existe para acusar. Manter cada pedaço
 * como um literal próprio deixa o verificador certo e o código claro.
 *
 * `gl_PointCoord` cresce para baixo e os glifos são escritos com o y para
 * cima; a inversão está num lugar só, para não sair com o ciclone girando ao
 * contrário num dos motores.
 */
export const MARCA_FRAG = [MARCA_FRAG_CABECA, GLSL_GLIFOS, MARCA_FRAG_CORPO].join("\n");
