// src/globo/terra.ts
// -----------------------------------------------------------------------------
// A SUPERFÍCIE DA TERRA — dia, noite e a linha entre os dois
// -----------------------------------------------------------------------------
// O globo usava o material padrão do three-globe: um MeshPhong com a textura de
// dia e uma luz direcional apontada para o ponto subsolar. Funciona, e produz
// uma Terra que parece uma bola de bilhar iluminada por um abajur — o lado
// noturno some no preto, o terminador é uma borda dura de sombreamento de
// Lambert, e as luzes das cidades só existiam como uma troca de textura INTEIRA,
// que apagava o dia do outro lado do planeta.
//
// Este material faz as três coisas que aquele não fazia:
//
// 1. MISTURA dia e noite pelo ângulo solar, com uma banda de crepúsculo de
//    largura declarada, em vez de trocar a textura do planeta todo.
// 2. Acende as LUZES DE CIDADE só onde é noite, e as apaga progressivamente na
//    banda do crepúsculo — que é o que acontece de verdade.
// 3. Dá ao mar um GLINT especular na direção do Sol, usando a máscara de água
//    que o projeto já baixava para outra coisa. É o reflexo que faz o oceano
//    parecer líquido em vez de azul chapado.
//
// E acrescenta relevo por gradiente da topografia, calculado no shader: a
// diferença entre alturas vizinhas vira uma inclinação, e a inclinação escurece
// ou clareia conforme a direção do Sol. É a mesma informação do `bumpMap` do
// Phong, mas continua valendo no lado noturno e não custa uma passada extra.
//
// TUDO AQUI É ILUMINAÇÃO, NÃO DADO. Nenhuma medida do projeto passa por este
// arquivo: as camadas de dado desenham em cascas próprias, acima desta. O que
// esta superfície informa é uma coisa só, e ela é real — onde é noite agora.
// -----------------------------------------------------------------------------

import * as THREE from "three";

/**
 * Meia-largura do crepúsculo, em cosseno do ângulo zenital.
 *
 * O crepúsculo civil vai até 6° abaixo do horizonte e o náutico até 12°;
 * sin(9°) ≈ 0,156 põe a transição entre os dois, que é onde o céu de fato passa
 * de claro a escuro. Um valor muito menor devolve a borda dura que este arquivo
 * existe para eliminar; muito maior faz o planeta inteiro virar penumbra.
 */
export const CREPUSCULO = 0.156;

const VERT = /* glsl */ `
  varying vec2 vUv;
  varying vec2 vUvDia;
  varying vec3 vNormalW;
  varying vec3 vPosW;

  void main() {
    vUv = uv;
    vUvDia = uv;
    // Normal em espaço de mundo: o globo é girado pelo three-globe para alinhar
    // a textura, e usar a normal de objeto deixaria o terminador preso à malha
    // em vez de ao Sol.
    vNormalW = normalize(mat3(modelMatrix) * normal);
    vec4 p = modelMatrix * vec4(position, 1.0);
    vPosW = p.xyz;
    gl_Position = projectionMatrix * viewMatrix * p;
  }
`;

const FRAG = /* glsl */ `
  precision highp float;

  uniform sampler2D uDia;
  uniform sampler2D uNoite;
  uniform sampler2D uAgua;      // máscara: branco = água
  uniform sampler2D uRelevo;    // topografia, para o gradiente
  uniform vec3  uSol;           // direção do ponto subsolar, unitária, em mundo
  uniform vec3  uCamera;
  uniform float uCiclo;         // 1 = terminador vivo, 0 = tudo iluminado
  uniform float uCidades;       // intensidade das luzes de cidade
  // Quanto das luzes sobrevive ao zoom, e quanto do halo. Ver fatorDeLuzes
  // logo abaixo: a textura noturna tem 9,8 km de texel e nao aguenta ser
  // ampliada por cima de uma imagem de 10 m.
  uniform float uNitidezLuzes;
  uniform float uNitidezHalo;
  uniform vec3  uLuar;          // cor do lado noturno, multiplicando a textura diurna
  uniform float uRelevoForca;
  uniform sampler2D uNormalTile;   // normal do tile, do dado de altitude real
  uniform float uTemNormalTile;
  uniform float uRelevoTileForca;
  uniform float uCrepusculo;
  uniform float uAtenuar;   // 0 = normal, 1 = fundo de análise
  // A ENTRADA DO TILE do mapa de base: 0 a 1. Na esfera do globo vale 1, e a
  // superfície continua opaca. Ver piramideGlobo.tick.
  uniform float uOpacidadeTile;
  uniform vec2  uTexel;         // 1/tamanho da textura de relevo

  varying vec2 vUv;
  varying vec2 vUvDia;
  varying vec3 vNormalW;
  varying vec3 vPosW;

  void main() {
    vec3 N = normalize(vNormalW);
    vec3 L = normalize(uSol);
    vec3 V = normalize(uCamera - vPosW);

    // DUAS COORDENADAS: vUvDia le a imagem de dia, vUv le as texturas GLOBAIS
    // (noite, agua, relevo). Na esfera do globo sao a mesma. Num tile do mapa
    // de base, vUvDia e a do tile e vUv sai da faixa de lat/lng dele -- e e
    // assim que o tile de 10 m ganha a MESMA luz do planeta, sem uma segunda
    // regra de iluminacao para divergir desta.
    vec3 dia = texture2D(uDia, vUvDia).rgb;
    vec3 noite = texture2D(uNoite, vUv).rgb;
    float agua = texture2D(uAgua, vUv).r;

    // ---- relevo -----------------------------------------------------------
    // Gradiente central da topografia. As derivadas são em espaço de textura,
    // então precisam da direção leste/norte na superfície para virar uma
    // inclinação no espaço do mundo.
    vec3 leste = normalize(cross(vec3(0.0, 1.0, 0.0), N));
    vec3 norte = normalize(cross(N, leste));
    vec3 Nr;
    if (uTemNormalTile > 0.5) {
      // A NORMAL VEM DO DADO DE ALTITUDE (server/relevoTiles.js), a ~35 m --
      // nao do gradiente de uma textura de 2.048 px, que da 19,6 km por pixel.
      // Alfa 0 e tile sem cobertura: ali a superficie e lisa, e nao inventada.
      vec4 nm = texture2D(uNormalTile, vUvDia);
      vec3 tg = nm.xyz * 2.0 - 1.0;
      Nr = nm.a < 0.5 ? N : normalize(N * max(tg.z, 0.05)
        + leste * tg.x * uRelevoTileForca + norte * tg.y * uRelevoTileForca);
    } else {
    float hL = texture2D(uRelevo, vUv - vec2(uTexel.x, 0.0)).r;
    float hR = texture2D(uRelevo, vUv + vec2(uTexel.x, 0.0)).r;
    float hD = texture2D(uRelevo, vUv - vec2(0.0, uTexel.y)).r;
    float hU = texture2D(uRelevo, vUv + vec2(0.0, uTexel.y)).r;
    // O cosseno da latitude comprime os texels em longitude perto dos polos;
    // sem isso o relevo vira listras horizontais na Groenlândia e na Antártida.
    float coslat = max(0.15, sqrt(max(0.0, 1.0 - N.y * N.y)));
    Nr = normalize(N
      - leste * ((hR - hL) / coslat) * uRelevoForca
      - norte * (hU - hD) * uRelevoForca);
    }

    // ---- terminador -------------------------------------------------------
    float cosSol = dot(N, L);
    // A mistura usa a normal GEOMETRICA, nao a do relevo: o terminador e uma
    // linha astronomica e nao pode serrilhar em cima de cada cordilheira.
    float dia01 = smoothstep(-uCrepusculo, uCrepusculo, dot(N, L));

    // ======================================================================
    // COM CICLO: a luz do Sol
    // ======================================================================
    // A COR DA LUZ muda com a altura do Sol -- e nao a cor do chao. Perto do
    // horizonte a luz atravessa muito mais ar e perde o azul, e o que ela
    // ilumina fica ambar. Antes havia uma faixa laranja SOMADA por cima de
    // tudo, inclusive do oceano escuro, onde virava tinta rosada numa captura
    // de 21/09. Multiplicando a luz, o que e escuro continua escuro e so o que
    // recebe Sol esquenta.
    vec3 corDaLuz = mix(vec3(1.0, 0.52, 0.26), vec3(1.0, 0.98, 0.95), smoothstep(-0.02, 0.32, cosSol));
    float lambert = clamp((dot(Nr, L) + 0.42) / 1.42, 0.0, 1.0);
    vec3 diurno = dia * corDaLuz * (0.10 + 0.95 * lambert);

    // O LADO NOTURNO E LUAR, nao o mapa de dia apagado. O piso anterior, 26%
    // da textura diurna em todo o hemisferio escuro, deixava a noite com cara
    // de dia nublado e afogava as luzes de cidade. O tom azulado (uLuar) e o
    // que o olho le como noite, e ele ainda deixa costas e relevo legiveis.
    // Quem precisa LER o planeta inteiro desliga o ciclo, e sem ciclo o disco
    // todo fica iluminado (abaixo).
    vec3 noturno = dia * uLuar;

    // O brilho do ceu logo depois do por do Sol: uma faixa estreita no lado
    // ESCURO do terminador, multiplicada pela superficie -- o mar escuro nao
    // ganha cor, o continente ganha um resto de luz violacea.
    float poente = (1.0 - dia01) * smoothstep(-0.34, -0.02, cosSol);
    noturno += dia * vec3(0.30, 0.16, 0.20) * poente * 0.55;

    vec3 comCiclo = mix(noturno, diurno, dia01);

    // ---- luzes de cidade --------------------------------------------------
    // A CURVA SAI DE UMA MEDICAO, e a anterior apagava as cidades. Medido na
    // propria textura (21/09), em sRGB: o veu que cobre os continentes chega a
    // 0,188 no percentil 97 da terra firme, e o nucleo de Sao Paulo, Rio e
    // Brasilia fica em 0,42-0,44. A textura chega aqui ja LINEARIZADA -- o que
    // equivale a elevar a ~2,2 -- e o codigo elevava de novo ao quadrado: uma
    // potencia de ~4,4, que levava Sao Paulo a 0,06. Na captura, o Brasil
    // noturno nao tinha uma luz sequer.
    //
    // Agora: desconta o veu (0,188 sRGB = 0,030 linear) e normaliza pelo nucleo
    // das cidades (0,44 sRGB = 0,16 linear). O veu vira zero, a cidade vira 1.
    // Tom de SODIO, e nao branco: e a cor das fotos noturnas da ISS.
    //
    // Sobre a LUMINANCIA, e nao por canal. O veu da textura e AZULADO: com o
    // limiar aplicado canal a canal, o azul do veu passava e o Nordeste e a
    // Amazonia saiam salpicados de roxo (captura de 21/09). A cor da luz nao
    // vem da textura -- vem do sodio, abaixo.
    //
    // O CANAL VERMELHO, E NAO MAIS A LUMINANCIA. (15/10/2026)
    //
    // Captura de 15/10: um disco bege com aneis cobrindo o Artico inteiro,
    // lido como "uma copia da Antartida no polo norte". Na bancada, zerar
    // uCidades apaga o disco (cap/polo5). Era o GELO AO LUAR acendendo como
    // cidade -- e as manchas pardas do Saara noturno, na captura de Africa do
    // mesmo dia, sao a AREIA ao luar pelo mesmo caminho.
    //
    // O limiar de 21/09 foi medido em luminancia sRGB (0,188) e convertido
    // como se fosse um canal so. Para um pixel azul as duas contas divergem: o
    // veu medido em luminancia LINEAR (p99,9, 15/10) chega a 0,043 no gelo
    // acima de 80N, 0,040 na Groenlandia, 0,041 na Antartida e 0,050 no Saara
    // -- todos acima de 0,030. A textura e uma noite ao luar, e o luar sobre
    // gelo e areia e o veu mais claro que ha nela.
    //
    // No VERMELHO as duas populacoes se separam por uma ordem de grandeza. O
    // veu e azul puro: vermelho linear abaixo de 0,020 no p99,9 de gelo,
    // deserto, floresta e mar. A luz eletrica e branca: o nucleo de Sao
    // Paulo, Toquio, Paris e Cairo vai de 0,15 a 0,19, e cidades medias como
    // Cuiaba, Anchorage e Murmansk passam de 0,13. O descarte do roxo de 21/09
    // continua valendo: o vermelho so MEDE a luz, e a cor vem do sodio.
    //
    // Por que so agora: as luzes sao multiplicadas pela fracao NOTURNA, e no
    // polo norte ela era 0,01 em 01/09, 0,58 no equinocio e 1,00 em 15/10
    // (Sol a -9,5 graus; vetorSolar + fracaoDiurna). O defeito sempre
    // existiu; a noite polar lhe deu palco. Em marco ele mudaria de polo.
    //
    // A escala mantem a regra de 21/09 -- o pico do nucleo urbano vira 1 --
    // com o pico medido no vermelho: Sao Paulo 0,153 da 1,02.
    vec3 luzes = vec3(clamp((noite.r - 0.020) / 0.130, 0.0, 1.6));
    // Halo: a mesma textura num nivel de mipmap mais borrado, com o mesmo
    // desconto do veu. E o que faz uma metropole BRILHAR em vez de ser um
    // punhado de pixels -- o equivalente barato de um bloom, so onde ha luz.
    // No nivel 3 (8x8 texels) o veu cai a 0,0085 de vermelho no maximo, e o
    // pico de Sao Paulo fica em 0,077, Paris em 0,094, Brasilia em 0,030. A
    // escala fica perto do halo de antes: Sao Paulo 0,53 -> 0,61 e Paris
    // 0,83 -> 0,76 -- sem o veu, que antes dava 0,14 ao gelo inteiro.
    vec3 halo = vec3(clamp((texture2D(uNoite, vUv, 3.0).r - 0.010) / 0.110, 0.0, 1.0));
    luzes += halo * 0.50 * uNitidezHalo;
    comCiclo += luzes * (1.0 - dia01) * uCidades * uNitidezLuzes
              * vec3(1.0, 0.78, 0.48) * 0.95;

    // ---- glint no mar -----------------------------------------------------
    // POTENCIA 220, E NAO 90. Com 90 o lobulo especular cobria um pedaco
    // grande do oceano e virava um borrao branco. E ele MORRE com o Sol
    // rasante: perto do terminador a luz chega quase paralela a superficie, o
    // reflexo real fica fraco e avermelhado -- e na captura ele aparecia como
    // uma mancha leitosa colada na borda do disco.
    vec3 H = normalize(L + V);
    //
    // 900, E NAO 220, pela mesma razao que 220 substituiu 90: o lobulo ainda
    // saia como uma mancha leitosa de uns 1.000 km. cos^900 cai a metade em
    // ~2,2 graus de normal -- um reflexo da ordem de 500 km, a escala do glint
    // real visto da orbita --, mais nitido e com o miolo mais forte.
    // 23/09/2026: 3.500 em vez de 900, e intensidade 0,5 em vez de 1,10.
    //
    // Com 900 e 1,10 o lobulo saturava e virava uma MANCHA BRANCA de uns 2.400
    // km, cobrindo a America Central inteira -- visivel na captura
    // lupa-branco-limpo.png. O expoente controla o tamanho do reflexo; a
    // intensidade controla quanto dele estoura para branco. O que saturava era
    // a intensidade, e era ela que espalhava a mancha muito alem do lobulo.
    //
    // A mascara de agua entra AO QUADRADO: ela tem 1.600 px (25 km por texel),
    // e na costa o valor intermediario deixava o brilho vazar para terra.
    // A NORMAL DO GLINT E A GEOMETRICA, E NAO A DO RELEVO. (23/09/2026)
    //
    // Estava Nr aqui, e era errado por construcao: Nr carrega o gradiente da
    // topografia, que sobre o mar e BATIMETRIA. O fundo do oceano nao inclina
    // a superficie da agua -- o mar e nivelado, aconteca o que acontecer cinco
    // mil metros abaixo. Refletir pela normal do fundo e fazer o leito do
    // oceano servir de espelho.
    //
    // O sintoma: o expoente 3.500 cai a metade em 2,2 graus de normal, ou
    // seja, e praticamente uma funcao degrau. O relevo perturbava a normal em
    // GRAUS, entao o lobulo do reflexo era picotado em manchas com o formato
    // das feicoes do fundo -- dorsal meso-atlantica, zonas de fratura -- e
    // como H depende da camera, o desenho dessas manchas MUDAVA a cada
    // movimento. Capturas de 23/09: manchas em forma de lente sobre o
    // Atlantico, so no lado diurno, piscando ao arrastar o globo.
    //
    // So no lado diurno porque ha dia01; so no mar porque ha agua ao quadrado.
    // As duas restricoes do proprio termo eram a assinatura de onde procurar.
    float esp = pow(max(dot(N, H), 0.0), 3500.0) * agua * agua * dia01;
    esp *= smoothstep(0.02, 0.30, cosSol);
    comCiclo += corDaLuz * vec3(0.85, 0.92, 1.0) * esp * 0.5 * (1.0 - uAtenuar);

    // ======================================================================
    // SEM CICLO: o planeta inteiro iluminado
    // ======================================================================
    // Era aqui o defeito que fazia "com" e "sem" ciclo parecerem iguais: o
    // interruptor so trocava a textura noturna pela diurna, e o sombreamento
    // continuava vindo do SOL -- metade do planeta em penumbra mesmo com o
    // ciclo desligado. Sem ciclo nao ha Sol: a luz vem de frente, da camera,
    // e o disco inteiro fica legivel. O relevo continua aparecendo porque a
    // normal usada e a do relevo.
    float frente = clamp((dot(Nr, V) + 0.35) / 1.35, 0.0, 1.0);
    vec3 semCiclo = dia * (0.62 + 0.48 * frente);

    vec3 cor = mix(semCiclo, comCiclo, uCiclo);

    // MODO ANÁLISE. Com a malha 3D levantada acima do planeta, a superfície
    // deixa de ser o assunto e vira o CHÃO da leitura. Atenuada, ela continua
    // dando referência geográfica — costa, relevo, onde é noite — sem competir
    // com a superfície de análise que está por cima.
    //
    // Dessaturar antes de escurecer, e não só escurecer: um azul-marinho escuro
    // continua sendo azul e ainda briga com a rampa de cor da malha.
    //
    // MUITO MAIS SUAVE DO QUE ERA. Com 0,55 de luminância o planeta virava uma
    // bola quase preta com fronteiras brancas — e como a malha agora é OPACA e
    // tapa o que está atrás, quase nada disto aparece de qualquer forma. O que
    // sobra visível é o anel no limbo e os buracos onde falta dado, e esses
    // dois precisam continuar legíveis como Terra.
    float cinza = dot(cor, vec3(0.2126, 0.7152, 0.0722));
    cor = mix(cor, vec3(cinza) * 0.78, uAtenuar * 0.75);

    gl_FragColor = vec4(cor, uOpacidadeTile);
    #include <colorspace_fragment>
  }
`;

/**
 * O vértice de um TILE do mapa de base: a coordenada global sai da faixa do
 * tile (oeste, sul, largura, altura, em graus), a do dia é a do próprio tile.
 * Global em equirretangular, u = (lng+180)/360 e v = (lat+90)/180 -- a mesma
 * convenção da textura única do globo.
 */
const VERT_TILE = /* glsl */ `
  uniform vec4 uFaixa;
  varying vec2 vUv;
  varying vec2 vUvDia;
  varying vec3 vNormalW;
  varying vec3 vPosW;

  void main() {
    vUvDia = uv;
    vUv = vec2((uFaixa.x + uv.x * uFaixa.z + 180.0) / 360.0, (uFaixa.y + uv.y * uFaixa.w + 90.0) / 180.0);
    vNormalW = normalize(mat3(modelMatrix) * normal);
    vec4 p = modelMatrix * vec4(position, 1.0);
    vPosW = p.xyz;
    gl_Position = projectionMatrix * viewMatrix * p;
  }
`;

/**
 * Material de um tile do mapa de base, com a luz do globo.
 *
 * Os uniformes de luz são OS MESMOS OBJETOS do material da superfície: o
 * relógio move o Sol uma vez e todos os tiles acompanham, sem laço nenhum.
 * Só a imagem de dia e a faixa são do tile.
 */
export function materialDoTileDeBase(terra: THREE.ShaderMaterial, tex: THREE.Texture,
  faixa: { oeste: number; sul: number; largura: number; altura: number }): THREE.ShaderMaterial {
  const u = terra.uniforms;
  return new THREE.ShaderMaterial({
    vertexShader: VERT_TILE,
    fragmentShader: FRAG,
    // TRANSPARENTE porque o tile ENTRA: a opacidade sobe de 0 a 1 por cima do
    // nível grosso, que continua desenhado embaixo. Ver piramideGlobo.tick.
    transparent: true,
    // TESTE DE PROFUNDIDADE LIGADO, e isto é correção de 23/09/2026.
    //
    // No three, tudo que é transparente desenha DEPOIS de todo objeto opaco,
    // qualquer que seja a ordem declarada. Com o teste desligado, o tile do
    // mapa de base passava por cima da MALHA 3D -- que é opaca e está
    // fisicamente à frente -- e a queixa foi exata: "a malha volta a mostrar a
    // imagem da Terra". Com o teste ligado, a malha escreve profundidade no
    // passo opaco e o tile atrás dela é recusado, como manda a geometria.
    //
    // `depthWrite` continua desligado: os níveis do mapa se sobrepõem de
    // propósito (o grosso sustenta o fino durante a troca), e escrever
    // profundidade entre eles traria de volta a briga por z.
    depthWrite: false, depthTest: true,
    uniforms: {
      ...u,
      uDia: { value: tex },
      // Próprios do tile: a imagem, a normal e a entrada. O resto são os
      // mesmos objetos de uniform da superfície, e por isso o Sol move os
      // tiles e a esfera juntos.
      uNormalTile: { value: null },
      uTemNormalTile: { value: 0 },
      uOpacidadeTile: { value: 0 },
      uFaixa: { value: new THREE.Vector4(faixa.oeste, faixa.sul, faixa.largura, faixa.altura) },
    },
  });
}

export interface OpcoesTerra {
  dia: THREE.Texture;
  noite: THREE.Texture;
  agua: THREE.Texture;
  relevo: THREE.Texture;
}

/**
 * O material da superfície.
 *
 * Os uniformes ficam expostos porque quem os move é o relógio da aplicação —
 * a linha do tempo do projeto varre horas e dias, e o terminador tem que
 * acompanhar sem reconstruir material nenhum.
 */
export function materialTerra(o: OpcoesTerra): THREE.ShaderMaterial {
  // O tamanho real da textura de relevo: o gradiente amostra os texels
  // vizinhos, e um passo errado devolve relevo borrado ou serrilhado.
  const img = o.relevo.image as { width?: number; height?: number } | undefined;
  const w = img?.width || 2048;
  const h = img?.height || 1024;

  return new THREE.ShaderMaterial({
    vertexShader: VERT,
    fragmentShader: FRAG,
    uniforms: {
      uDia: { value: o.dia },
      uNoite: { value: o.noite },
      uAgua: { value: o.agua },
      uRelevo: { value: o.relevo },
      uSol: { value: new THREE.Vector3(0, 0, 1) },
      uCamera: { value: new THREE.Vector3() },
      uCiclo: { value: 1 },
      uCidades: { value: 1 },
      uNitidezLuzes: { value: 1 },
      uNitidezHalo: { value: 1 },
      // Luar: ~13% de luminância, puxado para o azul. É o valor que ainda deixa
      // costa e relevo legíveis no lado escuro sem que ele pareça dia nublado.
      uLuar: { value: new THREE.Vector3(0.11, 0.14, 0.22) },
      uRelevoForca: { value: 0.75 },
      // O tile de normal so existe no mapa de base; a esfera do globo segue no
      // gradiente da textura global.
      uNormalTile: { value: null },
      uTemNormalTile: { value: 0 },
      // 2,2: a inclinacao REAL a 35 m e suave, e sem exagero a serra some.
      // Medido em 22/09/2026 (Serra do Mar, Sol a 20 h UTC): de 0 para 1,6
      // mudam 58.578 pixels acima de 5 niveis; 2,2 marca as cristas sem que a
      // sombra coma a cor da imagem.
      uRelevoTileForca: { value: 2.2 },
      uCrepusculo: { value: CREPUSCULO },
      uAtenuar: { value: 0 },
      // A esfera é opaca; só os tiles do mapa de base entram por transparência.
      uOpacidadeTile: { value: 1 },
      uTexel: { value: new THREE.Vector2(1 / w, 1 / h) },
    },
  });
}

/**
 * Fração iluminada de um ponto, para a mesma conta poder ser feita fora do
 * shader — em teste, e por qualquer parte da tela que precise dizer se um ponto
 * está no dia, na noite ou no crepúsculo, com o MESMO limiar.
 *
 * Duplicar essa regra em JavaScript e em GLSL com números diferentes é como um
 * rótulo passa a discordar do pixel.
 */
export function fracaoDiurna(cosZenital: number, crepusculo = CREPUSCULO): number {
  const t = (cosZenital + crepusculo) / (2 * crepusculo);
  const c = Math.max(0, Math.min(1, t));
  return c * c * (3 - 2 * c); // smoothstep, igual ao do GLSL
}

export type Momento = "dia" | "crepúsculo" | "noite";

export function momentoDe(cosZenital: number, crepusculo = CREPUSCULO): Momento {
  if (cosZenital > crepusculo) return "dia";
  if (cosZenital < -crepusculo) return "noite";
  return "crepúsculo";
}

// -----------------------------------------------------------------------------
// ATE ONDE AS LUZES DE CIDADE AINDA SAO CIDADES
// -----------------------------------------------------------------------------
// Captura de 23/09/2026 a 0,02 raio sobre Sao Paulo: manchas cor de creme com
// dezenas de pixels de borda macia cobrindo a mancha urbana inteira, e a
// imagem Sentinel-2 de 10 m por baixo delas. A causa e a mesma do retangulo
// azul do vento -- textura global ampliada muito alem do que ela mede -- e a
// correcao tem a mesma forma: recuar quando o texel cresce demais na tela.
//
// A MEDIDA e earth-night.jpg do three-globe: 4096x2048 (medido no arquivo,
// 715 kB). Sao 360/4096 = 0,0879 grau por texel, ou ~9,8 km no equador.
//
// Os dois limites, em PIXEL DE TELA por texel:
//
//   2 px  -- abaixo disso a textura ainda entrega detalhe proprio: cada texel
//            tem para onde ir na tela. Luzes inteiras.
//   16 px -- um borrao desse tamanho ja e maior que o rotulo da cidade ao
//            lado. Deixou de marcar um lugar e passou a cobrir um.
//
// O HALO declara o proprio texel. Ele nao amostra a textura, amostra o nivel 3
// do mipmap dela -- 8 texels, ~78 km. E por isso que ele e o primeiro a sair,
// e e ele o responsavel pela borda macia da captura.

/** Largura, em texels, da textura noturna do three-globe. Medida no arquivo. */
export const LARGURA_NOITE = 4096;
/** O halo amostra o nivel 3 do mipmap: cada amostra dele vale 2^3 texels. */
export const TEXELS_DO_HALO = 8;

const LIMITE_NITIDO = 2;
const LIMITE_BORRAO = 16;

/** Quantos pixels de tela cobre um texel da textura noturna, nesta vista. */
export function texelDaNoiteEmPixels(larguraGraus: number, larguraPx: number): number {
  if (!(larguraGraus > 0) || !(larguraPx > 0)) return 0;
  return (larguraPx * 360) / (larguraGraus * LARGURA_NOITE);
}

/**
 * Quanto de uma camada de luz sobrevive, de 0 a 1.
 *
 * `texels` e o tamanho da amostra em texels: 1 para as luzes, 8 para o halo.
 */
export function fatorDeLuzes(texelPx: number, texels = 1): number {
  const px = texelPx * texels;
  if (!(px > 0)) return 1;
  const t = Math.max(0, Math.min(1, (px - LIMITE_NITIDO) / (LIMITE_BORRAO - LIMITE_NITIDO)));
  return 1 - t * t * (3 - 2 * t);
}
