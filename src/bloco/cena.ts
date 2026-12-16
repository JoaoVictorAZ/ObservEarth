// src/bloco/cena.ts
// -----------------------------------------------------------------------------
// O BLOCO: um pedaço do planeta arrancado e posto sobre a mesa.
// -----------------------------------------------------------------------------
// POR QUE UM BLOCO, E NÃO MAIS UMA CAMADA NO GLOBO
//
// O globo é ótimo para ver ONDE, e ruim para ver QUANTO em vertical. Ele
// mostra o planeta de fora, a câmera orbita o centro da Terra, e a única coisa
// que se pode fazer com o relevo ali é levantá-lo alguns milésimos de raio —
// invisível — ou exagerá-lo até o planeta virar uma bola de espinhos.
//
// A vertical é a dimensão que a meteorologia usa mais e que o globo dá pior. O
// bloco resolve trocando a pergunta: em vez de "onde no planeta", passa a ser
// "como é a coluna de atmosfera sobre ESTE lugar".
//
// É o diagrama de bloco da geologia, que existe há um século e meio pela mesma
// razão: quando o eixo vertical importa, recorta-se um paralelepípedo do
// terreno, levanta-se ele, e as paredes do corte passam a mostrar o que a
// vista de cima escondia.
//
// -----------------------------------------------------------------------------
// AS DUAS VERTICAIS, E POR QUE ELAS NÃO PODEM SER A MESMA
// -----------------------------------------------------------------------------
// O bloco carrega DOIS eixos verticais, e confundi-los seria mentir:
//
//   O TERRENO está em METROS, e é altitude de verdade. O único ajuste é o
//   exagero, que é uma escolha de visualização e aparece declarado na tela —
//   como em qualquer diagrama de bloco desde o século XIX.
//
//   A MALHA DO CAMPO está em unidade do campo — hPa, °C, mm — e a altura dela
//   é o VALOR normalizado, não altitude. Uma superfície de pressão desenhada a
//   "3 km" não está a três quilômetros de nada.
//
// Por isso a malha flutua numa faixa própria, separada do terreno por um vão
// visível, e a interface nomeia as duas coisas de formas diferentes. Encostar
// uma na outra faria parecer que a superfície de pressão é uma nuvem pousada
// no morro.
//
// -----------------------------------------------------------------------------
// UMA MEDIDA SÓ, EM QUATRO LUGARES
// -----------------------------------------------------------------------------
// A primeira versão deste arquivo afirmava que "as paredes são a escala" e que
// contar estratos dava a altura sem eixo nem legenda. **Não dá.** Contar faixas
// em perspectiva, com o bloco girando, é estimar com passos a mais — e foi
// justamente essa premissa que produziu um recorte que ninguém conseguia ler.
//
// O que funciona não é uma leitura melhor: são leituras REDUNDANTES, todas na
// mesma medida. O intervalo de estrato aparece em quatro lugares ao mesmo
// tempo:
//
//   a parede      faixas horizontais no corte
//   o terreno     curvas de nível sobre a superfície, mestra a cada cinco
//   a cor         faixas hipsométricas alinhadas às curvas
//   a régua       traços numa aresta, longo na mestra
//
// Nenhuma delas sozinha é uma escala; juntas, dispensam contar. Basta ver onde
// o morro cruza o traço comprido.
//
// E o nível do mar é a exceção que confirma a regra: ele não vem de intervalo
// nenhum, tem cor própria em todas as quatro, e é a única altura do bloco que
// não é escolha nossa.
// -----------------------------------------------------------------------------

import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { type CampoEscalar, medido } from "../malha/campo.ts";
import { materialDoCampo, geometriaDoCampo, type EscalaCampo } from "./campoShader.ts";
import { type Parada } from "../malha/rampa.ts";
// `export { ... } from` reexporta sem trazer o nome para este escopo — por
// isso HIPSO também é importado.
import { calcularEstilo, texelsDaRampa, TEXELS_DA_RAMPA, HIPSO } from "./estilo.ts";
import {
  type RelevoPronto,
  latDaLinhaDoBloco, lngDaColunaDoBloco, tamanhoKm,
} from "./relevo.ts";
import {
  malhaDoTerreno, saiaDoBloco, aguaDoBloco, faixaDoCampo, estratoPara,
  kmDeMetros, metricaDa,
  type MalhaBruta,
} from "./geometria.ts";
import { tomarRenderizador, devolverRenderizador } from "./renderizador.ts";
import { inscreverSuperficie, deveDesenhar, contarQuadro } from "../render/quadro.ts";
import { terrainMetrics, TERRAIN_CONFIG } from "../diagnostics/terrainMetrics.ts";
import { TerrainGpuTimer, observeTerrainPage } from "../diagnostics/terrainBrowser.ts";
import { glslCoresDasCamadas, INDICE_DA_CAMADA, type Camada } from "../terrain/analysis/atlas.ts";

/**
 * As cores das camadas de análise, as MESMAS do caminho por tiles. (passo 1)
 * Geradas por concatenação em atlas.ts -- sem template literal, sem crase.
 */
const GLSL_CORES = glslCoresDasCamadas();
import { geometryBytes, observeUploads } from "../diagnostics/terrainResources.ts";
import { gpuResources, type GPUAsset, type GPUResourceManager } from '../terrain/resources/gpu.ts';
import { cpuResources } from '../terrain/resources/memory.ts';
import { LatestOperation } from '../terrain/pipeline/latest.ts';
import type { Lease } from '../terrain/pipeline/scheduler.ts';

// A rampa hipsométrica e o esticamento por recorte mudaram para
// `src/bloco/estilo.ts`: são aritmética pura, e ali podem ser testados sem
// navegador. Reexportados porque `test/bloco-rampa.mjs` e o painel os usam.
export { HIPSO, rampaDoRecorte } from './estilo.ts';

/**
 * AS DUAS CONVENÇÕES DE COR QUE CONVIVIAM NESTE PROJETO, E A QUE ESTAVA ERRADA.
 *
 * `sRGBparaLinear` converte as paradas das rampas (escolhidas olhando uma tela,
 * logo em sRGB) para o espaço LINEAR em que se deve iluminar e interpolar. Isso
 * está certo — misturar cor em sRGB produz meio-tom sujo.
 *
 * O que faltava é a volta. O framebuffer é sRGB, e quem converte linear→sRGB na
 * saída é o chunk `<colorspace_fragment>`. Materiais embutidos do three o
 * recebem automaticamente; **ShaderMaterial não**. `src/globo/terra.ts` e
 * `src/globo/atmosfera.ts` incluem o chunk à mão. Os quatro shaders deste
 * arquivo não incluíam.
 *
 * Efeito: todo o terreno saía com o valor linear escrito como se fosse sRGB —
 * verde de planície `[92,138,84]` virava `[0.10,0.26,0.09]` e aparecia como
 * `[27,66,22]`. Quase preto.
 *
 * E as PAREDES escapavam, porque as cores delas são constantes escritas dentro
 * do shader que nunca passaram pela ida. Resultado visível: parede clara,
 * terreno na sombra — e o bloco inteiro lido como cinza espinhoso, com a rampa
 * hipsométrica invisível.
 *
 * A correção tem dois lados, e os dois são necessários:
 *   1. incluir o chunk nos shaders que produzem cor;
 *   2. levar as constantes da parede para linear ANTES, senão elas passam a ser
 *      clareadas uma vez a mais e o problema só troca de lado.
 */
const PARA_LINEAR = /* glsl */ `
  vec3 paraLinear(vec3 c) {
    return mix(c / 12.92,
               pow((c + 0.055) / 1.055, vec3(2.4)),
               step(vec3(0.04045), c));
  }
`;

/**
 * O EXAGERO APLICADO NO VÉRTICE — E5.2.
 *
 * A malha chega com `y = altitude/1000`, sem exagero nenhum. Multiplicar aqui
 * significa que mexer no controle custa **um uniform**, e não um turno de
 * worker com decode, reamostragem, estatística, malha e upload.
 *
 * A NORMAL NÃO PODE SER MULTIPLICADA JUNTO, e este é o ponto delicado.
 * Escalar as posições por `diag(1, k, 1)` transforma as normais pela inversa
 * transposta — `diag(1, 1/k, 1)`. Multiplicar a normal por `k` inclinaria a
 * iluminação para o lado errado, e o erro cresceria com o exagero: a encosta
 * ficaria mais clara quanto mais esticada, que é o oposto do que o olho espera.
 *
 * Com a divisão, o sombreado continua exato em qualquer exagero e a malha
 * guardada na GPU serve a todos eles.
 */
const EXAGERO_GLSL = /* glsl */ `
  uniform float uExagero;
  vec3 exagerar(vec3 p) { return vec3(p.x, p.y * uExagero, p.z); }
  vec3 normalExagerada(vec3 n) { return normalize(vec3(n.x, n.y / uExagero, n.z)); }
`;

const TERRENO_VERT = /* glsl */ `
  varying vec3 vN;
  varying float vAlt;
  varying vec2 vUV;             // posicao na grade do recorte, 0..1, v = 0 no norte
  attribute float alt;          // altitude em METROS, para a parede e os estratos
  uniform vec4 uCaixa;          // xMin, zMin, 1/largura, 1/altura -- em km de cena
${EXAGERO_GLSL}
  void main() {
    vN = normalize(normalMatrix * normalExagerada(normal));
    vAlt = alt;
    vUV = vec2((position.x - uCaixa.x) * uCaixa.z, (position.z - uCaixa.y) * uCaixa.w);
    gl_Position = projectionMatrix * modelViewMatrix * vec4(exagerar(position), 1.0);
  }
`;

/**
 * Luz de estúdio, presa à cena e não ao Sol.
 *
 * O bloco é um instrumento sobre a mesa, não uma fotografia do planeta: a
 * sombra aqui serve para revelar FORMA do terreno, e uma luz na posição solar
 * real deixaria metade dos blocos do mundo ilegíveis por serem de madrugada.
 *
 * A direção vem do noroeste alto, que é a convenção do sombreamento de relevo
 * desde o mapa impresso — o olho lê vale como vale só quando a luz vem de cima
 * e da esquerda. Com a luz do outro lado o cérebro inverte, e a montanha vira
 * cratera.
 */
const TERRENO_FRAG = /* glsl */ `
  precision highp float;
  varying vec3 vN;
  varying float vAlt;
  uniform sampler2D uRampa;    // a rampa hipsometrica como textura 1D
  uniform float uLo;           // altitude do inicio da rampa
  uniform float uHi;           // altitude do fim da rampa
  uniform float uPassoFaixa;   // metros por faixa de cor; 0 = rampa continua
  uniform float uOpacidade;
  uniform float uPasso;        // intervalo entre curvas de nivel, em metros
  uniform float uCurvas;       // 0 desliga
  uniform float uBaixo;        // altitude do piso do bloco, em metros
  uniform float uAlto;         // altitude do topo do terreno, em metros
  uniform float uCamada;       // 0 elevacao, 1 declividade, 2 orientacao, 3 sombreamento
  uniform sampler2D uAnalise;  // RG8: declividade e rumo, na grade do recorte
  uniform float uTemAnalise;
  uniform vec2 uTam;           // nx, ny da grade
  uniform float uSolAz;
  uniform float uSolEl;
  varying vec2 vUV;
${PARA_LINEAR}
${GLSL_CORES}
  void main() {
    // A FACE DE BAIXO É ROCHA, E NÃO UM BURACO.
    //
    // O terreno e' uma casca fina, e a saia so' fecha as QUATRO BORDAS do
    // recorte. Por dentro o bloco e' oco. Com FrontSide as faces viradas para
    // baixo eram descartadas, entao bastava a camera descer um pouco para
    // olhar por baixo de uma crista e enxergar ATRAVES da casca -- direto para
    // o interior vazio, que e' escuro porque a parede nao tem iluminacao.
    //
    // O efeito era um recorte cheio de rasgos pretos entre os morros, e ele
    // aparecia justamente na vista rasante, que e' a mais util para ler relevo.
    //
    // Desenhar a face de tras como rocha fecha o solido: o que se ve por baixo
    // de um morro passa a ser o interior dele, com o mesmo gradiente da parede.
    // O bloco deixa de ser uma casca e vira um bloco.
    // ATENCAO AO SINAL: este ramo e' o INTERIOR do bloco, visto por baixo de um
    // morro. Se a malha for gerada com a orientacao trocada, ele passa a
    // pintar o TOPO -- e a rampa, as curvas e as faixas nunca executam. Foi o
    // que aconteceu: o bloco inteiro saiu marrom uniforme, sem erro nenhum.
    // test/bloco-normais.mjs mede a orientacao para isso nao voltar.
    if (!gl_FrontFacing) {
      float fx = max(1.0, uAlto - uBaixo);
      float tr = clamp((vAlt - uBaixo) / fx, 0.0, 1.0);
      vec3 rocha = mix(vec3(0.13, 0.14, 0.17), vec3(0.42, 0.38, 0.34), tr);
      // Mais escura que a parede externa: e' interior, esta' na sombra do
      // proprio morro, e a diferenca ajuda a ler o que e' dentro e o que e' fora.
      gl_FragColor = vec4(paraLinear(rocha * 0.72), uOpacidade);
      #include <colorspace_fragment>
      return;
    }

    // A COR SAI DA RAMPA AQUI, NO FRAGMENTO -- e nao mais interpolada entre
    // vertices.
    //
    // Com cor por vertice, dois vertices vizinhos em altitudes parecidas dao
    // cores parecidas, e a interpolacao entre elas apaga qualquer degrau. Num
    // relevo suave o resultado e' uma superficie de UMA cor -- exatamente o
    // marrom uniforme que aparecia num planalto.
    //
    // Com a rampa como textura e a busca no fragmento, cada pixel recebe a cor
    // da SUA altitude. E fica possivel QUANTIZAR: uNiveis > 0 arredonda para
    // faixas discretas, que e' a hipsometria de atlas -- a mesma que faz um
    // mapa de relevo suave ser legivel quando o sombreado sozinho nao seria.
    // A QUANTIZACAO E' EM METROS: cada faixa de cor comeca numa altitude
    // redonda, a mesma das curvas de nivel e dos estratos da parede. Quantizar
    // a fracao normalizada poria as bordas onde calhasse, e a cor deixaria de
    // concordar com as outras leituras.
    //
    // E o ZERO vira borda de graca: todos os passos de estrato (25, 100, 500,
    // 1.000) dividem zero, entao a ultima faixa submersa acaba exatamente na
    // linha d'agua.
    float alt = vAlt;
    if (uPassoFaixa > 0.5) alt = (floor(vAlt / uPassoFaixa) + 0.5) * uPassoFaixa;
    float t = clamp((alt - uLo) / max(1.0, uHi - uLo), 0.0, 1.0);
    vec3 base = texture2D(uRampa, vec2(t, 0.5)).rgb;

    vec3 luz = normalize(vec3(-0.55, 0.78, 0.30));
    float d = max(dot(normalize(vN), luz), 0.0);
    float amb = 0.42;
    // A textura ja vem LINEAR (montada com sRGBparaLinear no lado do JS), entao
    // iluminar aqui e' correto. A volta para sRGB e' do chunk no fim.
    vec3 cor = base * (amb + 0.72 * d);

    // CAMADAS DE ANALISE NO RECORTE PADRAO (passo 1).
    //
    // A textura tem uma celula por VERTICE da grade. O ajuste de meia celula
    // poe o centro de cada texel exatamente sobre o seu vertice; com NEAREST,
    // cada fragmento le a celula do vertice mais proximo.
    //
    // Sem resultado e LISTRADO, nunca a rampa de elevacao por baixo de um
    // rotulo de declividade. A luz de estudio entra fraca (30 por cento) em
    // declividade e orientacao; no sombreamento nao entra, porque ele ja e luz.
    if (uCamada > 0.5) {
      vec4 ca = vec4(0.0);
      if (uTemAnalise > 0.5) {
        vec2 st = (vUV * (uTam - 1.0) + 0.5) / uTam;
        ca = corDaAnaliseDoBloco(texture2D(uAnalise, st).rg, uCamada, uSolAz, uSolEl);
      }
      if (ca.a < 0.5) cor = corSemResultado(gl_FragCoord.xy);
      else if (uCamada < 2.5) cor = ca.rgb * mix(1.0, amb + 0.72 * d, 0.3);
      else cor = ca.rgb;
    }

    // CURVAS DE NIVEL, NO MESMO INTERVALO DOS ESTRATOS DA PAREDE.
    //
    // Nao sao enfeite: sao o que amarra a superficie a' escala. A parede diz
    // "cada faixa vale 500 m"; a curva poe essa mesma medida em cima do
    // terreno, onde a pessoa esta olhando. Duas leituras da mesma regua.
    //
    // E resolvem de brinde o que a rampa sozinha nao resolve: num fundo
    // oceanico quase plano, a cor varia pouco e a forma some. A curva aparece
    // justamente onde ha declive, porque ela e' densa onde o gradiente e' alto.
    //
    // fwidth mantem a espessura constante em qualquer zoom -- sem ele a linha
    // engorda ao aproximar e desaparece ao afastar. E acima de certa densidade
    // a curva vira ruido: o segundo smoothstep apaga a linha onde ela ficaria
    // mais fina que um pixel, em vez de produzir moire.
    if (uCurvas > 0.5) {
      float f = fract(vAlt / uPasso);
      float larg = fwidth(vAlt / uPasso);
      // A ESPESSURA TEM UM PISO. O larg sozinho produz uma linha de
      // sub-pixel quando a encosta e' suave, e sub-pixel nao e' visivel: e' um
      // clareamento de alguns por cento que o sombreado engole.
      // Nas camadas de analise, so em pixels: o piso em altitude vira MANCHA
      // em terreno quase plano junto de uma cota -- medido nas capturas da E7.
      float esp = max(larg * 1.2, uCamada > 0.5 ? 1e-6 : 0.035);
      float linha = (1.0 - smoothstep(0.0, esp, min(f, 1.0 - f)))
                  * (1.0 - smoothstep(0.22, 0.48, larg));
      // Escurece em vez de clarear: o traco lido como sombra nao compete com a
      // rampa hipsometrica, que e' quem carrega o valor. Mas escurece DE
      // VERDADE -- 30% sumia sobre um terreno ja sombreado.
      cor = mix(cor, cor * 0.28, linha * 0.9);

      // CURVA MESTRA a cada cinco -- a convencao de qualquer carta topografica.
      //
      // Ela existe porque contar curvas finas numa encosta densa e' impossivel:
      // o olho perde a conta em quatro ou cinco. A mestra da' ancoras, e o
      // intervalo entre duas delas e' 5 x uPasso, que e' um numero redondo e
      // facil de somar de cabeca.
      float fm = fract(vAlt / (uPasso * 5.0));
      float largm = fwidth(vAlt / (uPasso * 5.0));
      float espm = max(largm * 1.6, uCamada > 0.5 ? 1e-6 : 0.012);
      float mestra = (1.0 - smoothstep(0.0, espm, min(fm, 1.0 - fm)))
                   * (1.0 - smoothstep(0.22, 0.48, largm));
      cor = mix(cor, cor * 0.12, mestra * 0.95);
    }

    // A ABSORCAO DA AGUA NAO MORA MAIS AQUI.
    //
    // Houve um trecho que escurecia o terreno submerso pela profundidade. Era a
    // conta certa no lugar errado: quem tem espessura e' a COLUNA D'AGUA, e ela
    // agora existe como geometria propria (ver aguaDoBloco). Manter as duas
    // somaria as absorcoes e o fundo ficaria preto duas vezes.
    //
    // Com a agua desligada, o terreno mostra a cor hipsometrica limpa -- que e'
    // o que se quer para ler batimetria direto, sem nada por cima.

    // A LINHA D'AGUA, sobre a propria superficie.
    //
    // A parede ja marca o zero, mas so' na borda do corte. Num bloco com ilha,
    // a costa e' a feicao mais informativa que existe, e ela esta no MEIO da
    // superficie -- onde nenhuma parede alcanca.
    float dz = abs(vAlt);
    float costa = 1.0 - smoothstep(0.0, fwidth(vAlt) * 2.0 + (uCamada > 0.5 ? 1e-3 : 6.0), dz);
    cor = mix(cor, paraLinear(vec3(0.42, 0.78, 0.94)), costa * 0.8);

    gl_FragColor = vec4(cor, uOpacidade);
    #include <colorspace_fragment>
  }
`;

const PAREDE_VERT = /* glsl */ `
  varying float vAlt;
  attribute float alt;
${EXAGERO_GLSL}
  void main() {
    vAlt = alt;
    // A parede nao tem normal -- e' cor chapada por altitude -- entao aqui so'
    // a posicao precisa do exagero. E ela e' exata: cada vertice da saia,
    // inclusive os do piso, tem alt em metros, e y = alt/1000 * k vale para
    // todos sem excecao. Ver a nota de E5.2 em EXAGERO_GLSL.
    gl_Position = projectionMatrix * modelViewMatrix * vec4(exagerar(position), 1.0);
  }
`;

/**
 * A PAREDE DO CORTE, com estratos legíveis.
 *
 * Uma faixa a cada `uPasso` metros e uma linha forte no nível do mar. Contar
 * faixas dá a altura sem eixo nem legenda — que é a razão de a parede existir.
 */
const PAREDE_FRAG = /* glsl */ `
  precision highp float;
  varying float vAlt;
  uniform float uPasso;
  uniform float uOpacidade;
  uniform float uBaixo;   // altitude do piso do bloco, em metros
  uniform float uAlto;    // altitude do topo do terreno, em metros
${PARA_LINEAR}
  void main() {
    // ROCHA MAIS CLARA PERTO DO TOPO — mas relativa ao BLOCO, e não a uma
    // faixa fixa.
    //
    // A versao anterior era clamp((vAlt + 2000) / 8000): ela supunha que o
    // terreno vivesse acima de −2.000 m. Num recorte oceânico a −4.700 m o
    // termo satura em ZERO na parede inteira, e ela vira um bloco de uma cor
    // só — a mais escura do shader. Medido em 16/09/2026: parede preta ocupando
    // metade da tela, sem nenhuma informação de profundidade.
    //
    // uBaixo e uAlto vêm do recorte, então a parede sempre usa a variação
    // toda que tem — como a rampa hipsométrica passou a fazer.
    float faixa = max(1.0, uAlto - uBaixo);
    float t = clamp((vAlt - uBaixo) / faixa, 0.0, 1.0);
    vec3 base = mix(vec3(0.13, 0.14, 0.17), vec3(0.42, 0.38, 0.34), t);

    // Estratos. fwidth mantem a linha com a mesma espessura em qualquer
    // zoom; sem ele a faixa some ao afastar e engorda ao aproximar.
    float f = fract(vAlt / uPasso);
    float largura = fwidth(vAlt / uPasso) * 1.2;
    float linha = 1.0 - smoothstep(0.0, largura, min(f, 1.0 - f));
    base = mix(base, base * 1.9 + 0.05, linha * 0.55);

    // O NÍVEL DO MAR é outra coisa, e tem que se distinguir de um estrato
    // qualquer: a batimetria entra no mesmo raster, e sem esta linha não se
    // sabe onde a água começa.
    float dz = abs(vAlt);
    float mar = 1.0 - smoothstep(0.0, fwidth(vAlt) * 2.0 + 8.0, dz);
    base = mix(base, vec3(0.36, 0.72, 0.92), mar * 0.85);

    // As constantes acima foram escolhidas olhando a tela, entao sao sRGB. A
    // conversao para linear acontece AQUI, no fim, para que os mix de estrato
    // e de nivel do mar continuem sendo feitos nos valores que foram
    // escolhidos -- e para que o chunk abaixo tenha o que converter de volta.
    gl_FragColor = vec4(paraLinear(base), uOpacidade);
    #include <colorspace_fragment>
  }
`;

/**
 * A LÂMINA D'ÁGUA.
 *
 * Um plano no zero, translúcido, cobrindo o recorte inteiro. Ele não carrega
 * dado nenhum — a altitude já está no terreno — e existe por uma razão de
 * leitura: **o nível do mar é a única referência absoluta que um bloco tem.**
 *
 * Toda outra altura no recorte é relativa a alguma escolha nossa: o exagero, a
 * profundidade da parede, o vão da faixa de análise. O zero não é escolha
 * nossa. Pôr a lâmina ali dá ao olho um plano de comparação, e a linha em que
 * ela encontra o terreno é a costa — que passa a ser desenhada pela GEOMETRIA,
 * e não por um traço que alguém pinta por cima.
 *
 * O brilho de borda (fresnel) não é enfeite: visto de raso, um plano
 * perfeitamente transparente some, e o bloco volta a parecer não ter água.
 */
const AGUA_VERT = /* glsl */ `
  varying vec3 vP;
  varying float vProf;
  varying float vSup;
  attribute float prof;        // coluna d'agua acima deste vertice, em metros
  attribute float superficie;  // 1 = topo no zero, 0 = secao na parede
${EXAGERO_GLSL}
  void main() {
    vProf = prof;
    vSup = superficie;
    // O TOPO FICA NO ZERO EM QUALQUER EXAGERO, de graca: y = 0 multiplicado
    // por k continua zero. So' a secao, que desce ate' o fundo, e' esticada --
    // e e' assim que a coluna d'agua continua batendo com o relevo que ela cobre.
    vec3 p = exagerar(position);
    vP = (modelViewMatrix * vec4(p, 1.0)).xyz;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0);
  }
`;

const AGUA_FRAG = /* glsl */ `
  precision highp float;
  varying vec3 vP;
  varying float vProf;
  varying float vSup;
  uniform float uOpacidade;
  uniform float uEscalaProf;   // profundidade em que a agua fecha, em metros
${PARA_LINEAR}
  void main() {
    // BEER-LAMBERT, ou a razao pela qual agua funda e' outra cor.
    //
    // A opacidade nao e' uma constante: ela cresce com a COLUNA acima do ponto.
    // Meio metro sobre um banco de areia e quarenta metros sobre um canal sao
    // a mesma agua, e so' a espessura os distingue -- exatamente como na foto
    // aerea de qualquer litoral.
    //
    // Sem isto o corpo d'agua vira uma tinta chapada e a batimetria, que o
    // bloco acabou de desenhar com tanto cuidado, some por baixo dela.
    float t = 1.0 - exp(-vProf / max(1.0, uEscalaProf));

    vec3 raso = vec3(0.38, 0.76, 0.86);
    vec3 fundo = vec3(0.03, 0.13, 0.30);
    vec3 cor = mix(raso, fundo, t);

    float a = uOpacidade * mix(0.18, 0.94, t);

    // A SUPERFICIE fecha na vista rasante e abre na vista de cima.
    //
    // Um plano perfeitamente transparente SOME quando visto de raso, e o bloco
    // volta a parecer nao ter agua. De cima, ao contrario, precisa abrir para
    // deixar ler o fundo. E' o comportamento da agua de verdade, e resolve os
    // dois problemas com o mesmo termo.
    if (vSup > 0.5) {
      float f = 1.0 - abs(normalize(vP).y);
      a = mix(a, min(0.96, a + 0.42), pow(clamp(f, 0.0, 1.0), 2.4));
      cor = mix(cor, vec3(0.55, 0.86, 0.98), pow(f, 4.0) * 0.5);
    }

    gl_FragColor = vec4(paraLinear(cor), a);
    #include <colorspace_fragment>
  }
`;

// A escala do campo mora com a superfície dele (campoShader.ts); reexportada
// aqui porque o painel e a malha global sempre a importaram deste arquivo.
export type { EscalaCampo };

export interface EstadoBloco {
  /** altitude mínima e máxima do recorte, em metros */
  minimoM: number | null;
  maximoM: number | null;
  larguraKm: number;
  alturaKm: number;
  /** intervalo entre estratos da parede E entre curvas de nível, em metros */
  estratoM: number;
  /** a rampa cobre esta faixa — declarado porque ela se move com o recorte */
  rampaDe: number | null;
  rampaAte: number | null;
  rampaAdaptativa: boolean;
  /** a cor cobre p2–p98 em vez de mínimo–máximo */
  percentis: boolean;
  saturadoPct: number;
  estiloAplicado: number;
  exageroAplicado: number;
  curvas: boolean;
  /** cor em faixas discretas de altitude */
  faixas: boolean;
  /** quantas faixas, quando ligadas */
  niveis: number;
  /** metros por faixa de cor */
  passoFaixaM: number;
  /** o campo está normalizado pela faixa do recorte? */
  campoLocal: boolean;
  /** a faixa de valor que a superfície do campo cobre, na unidade do campo */
  campoDe: number | null;
  campoAte: number | null;
  /** há profundidade no recorte? (geografia, não preferência) */
  temAgua: boolean;
  /** piso de profundidade para contar como mar, em metros */
  limiarMarM: number;
}

const CORES = {
  fundo: 0x070a10,
  grade: 0x1b2430,
  agulha: 0x5de0b0,
  /** o zero, e tudo que o marca — a mesma cor da lâmina d'água */
  agua: 0x6cc8ec,
  regua: 0x8fa6b8,
};

export class BlocoCena {
  private readonly geometryOperation = new LatestOperation<Lease<GPUAsset>>(lease => lease.release());
  private gpu: GPUResourceManager | null = null;
  private activeGPU: Lease<GPUAsset> | null = null;
  private releaseTexture?: () => void;
  // As camadas de análise do recorte padrão (passo 1).
  private texAnalise: THREE.DataTexture | null = null;
  private soltarAnalise: (() => void) | null = null;
  private releaseRelief?: () => void;
  private reliefGeneration = 0;
  private displayedDiagnosticId?: number;
  private readonly restoreManagedResources=()=>{if(!this.descartada&&this.relevo?.pipeline==='worker')this.reconstruir();};
  private ready: Promise<void> = Promise.resolve();
  private pendingFrame = false;
  private preparationError: string | null = null;
  onPreparation?: (loading: boolean, error: string | null) => void;
  private cena = new THREE.Scene();
  private camera: THREE.PerspectiveCamera;
  private renderer: THREE.WebGLRenderer;
  private controles: OrbitControls;
  private raf = 0;
  private descartada = false;
  private gpuTimer: TerrainGpuTimer | null = null;
  private stopObserving: (() => void) | null = null;
  private diagPreviousFrame = 0;
  private diagResourcesAt = 0;
  private diagBase: { position: THREE.Vector3; target: THREE.Vector3 } | null = null;

  private grupo = new THREE.Group();
  private terreno: THREE.Mesh | null = null;
  private paredes: THREE.Mesh | null = null;
  private campoMesh: THREE.Mesh | null = null;
  private agua: THREE.Mesh | null = null;
  private agulha: THREE.Group | null = null;
  private regua: THREE.Group | null = null;

  private matTerreno: THREE.ShaderMaterial;
  private matParede: THREE.ShaderMaterial;
  private matCampo: THREE.ShaderMaterial;
  private matAgua: THREE.ShaderMaterial;

  private relevo: RelevoPronto | null = null;
  private campo: CampoEscalar | null = null;
  private escala: EscalaCampo | null = null;

  private baixaDaSuperficie: (() => void) | null = null;
  private exagero = 12;
  private alturaCampoKm = 0;
  private mostrarCampo = true;
  private mostrarParedes = true;
  private estratoM = 500;

  // O PISO É GUARDADO EM METROS, e convertido na hora. (E5.2)
  //
  // Era guardado já em unidades de cena (`saia.pisoY`), o que funcionava
  // enquanto a geometria trazia o exagero embutido. Sem ele, um `pisoY`
  // congelado colocaria a base da régua e da agulha a 1/exagero da
  // profundidade certa -- um desalinhamento que cresce com o controle e que
  // nenhum teste de geometria pegaria, porque a geometria está correta.
  private pisoM = 0;
  private get pisoY() { return this.alturaKm(this.pisoM); }
  /** a rampa em vigor — adaptada ao recorte, ou a absoluta do atlas */
  private rampa: Parada[] = HIPSO;
  private adaptarRampa = true;
  private curvas = true;
  /** cor em faixas discretas de altitude, como num atlas */
  private faixas = true;
  /** a cor usa a faixa dos percentis (p2–p98) em vez de mínimo–máximo */
  private percentis = true;
  /** multiplicador da equidistância automática: ¼, ½, 1, 2 ou 4 */
  private multiploCurvas = 1;
  /** o passo de cor em vigor, em metros — pode ser maior que o estrato */
  private passoFaixaM = 0;
  /**
   * Quantas vezes o estilo foi aplicado sem reconstruir geometria.
   *
   * Sai em `estado` para o laboratório e os testes de navegador poderem provar
   * a meta da E5.3: uma alteração exclusivamente de cor ou estilo aumenta este
   * contador e **não** aumenta `terrainRebuilds`.
   */
  private estiloAplicado = 0;
  /** Trocas de exagero atendidas por uniform, sem reconstrução — meta da E5.2. */
  private exageroAplicado = 0;
  private aguaLigada = true;
  private reguaLigada = true;
  /**
   * Piso de profundidade para uma célula contar como mar, em metros.
   *
   * Dois por padrão. Não é gosto: é o ruído do SRTM, cuja acurácia vertical
   * relativa é da ordem de metros. Com zero cru, toda restinga e toda baixada
   * costeira oscilam em torno do nível do mar e a cidade aparece alagada.
   */
  private limiarMarM = 2;
  /** normaliza o campo pela faixa DO RECORTE, e não pela mundial */
  private campoLocal = true;
  private faixaCampo: { lo: number; hi: number } | null = null;

  /**
   * A RAMPA COMO TEXTURA 1D.
   *
   * 256 texels em `LinearFilter`: a busca no fragmento sai contínua de graça, e
   * o degrau, quando se quer degrau, vem da quantização de `t` e não da
   * resolução da textura — assim a faixa fica exatamente onde a curva de nível
   * está, e não onde um texel calhou de cair.
   */
  private texRampa = (() => {
    // RGBA, e NÃO RGB. `THREE.RGBFormat` foi removido do three há várias
    // versões — passá-lo entrega `undefined` como formato, e a textura
    // simplesmente não funciona. O terreno saía de uma cor só, e a causa não
    // aparecia em lugar nenhum: sem erro, sem aviso, sem cor.
    const t = new THREE.DataTexture(
      new Uint8Array(TEXELS_DA_RAMPA * 4), TEXELS_DA_RAMPA, 1, THREE.RGBAFormat);
    t.minFilter = THREE.LinearFilter;
    t.magFilter = THREE.LinearFilter;
    t.needsUpdate = true;
    return t;
  })();

  /**
   * Escreve a rampa na textura, cobrindo a faixa DO RECORTE.
   *
   * `lo` e `hi` são do bloco, e não das paradas. A diferença era um defeito:
   * com a rampa absoluta, a textura cobria −8.000 a 6.000 m e a quantização em
   * N faixas repartia esses 14 km. Um recorte do Rio, que vai de −3.000 a
   * 2.800, caía dentro de DUAS faixas de 2.800 m — e saía de uma cor só.
   *
   * Cobrindo a faixa do bloco, as faixas de cor caem sempre onde há terreno,
   * seja a rampa adaptativa ou absoluta. O que a rampa absoluta preserva é a
   * COR de cada altitude; o que ela não precisa preservar é o desperdício de
   * textura em altitudes que o recorte não tem.
   */
  /**
   * COR, FAIXAS E EQUIDISTÂNCIA SEM RECONSTRUIR NADA.
   *
   * Este método escreve 1.024 bytes de textura e seis uniforms. Não cria
   * geometria, não pede tile, não acorda worker e não aloca buffer de GPU.
   *
   * Antes da E5.3, os quatro controles de estilo — rampa adaptativa, faixas de
   * altitude, percentis e equidistância — entravam na chave que dispara o
   * pipeline. Mudar a cor de absoluta para adaptada custava decode,
   * reamostragem, estatística, malha e upload completos, para produzir
   * exatamente os mesmos vértices com outra tabela de cores.
   *
   * A única geometria que o estilo ainda toca é a RÉGUA, e ela depende mesmo:
   * os traços caem nas altitudes do intervalo, então mudar a equidistância
   * muda onde eles ficam. São algumas dezenas de segmentos de linha.
   */
  private aplicarEstilo() {
    const r = this.relevo;
    if (!r || this.descartada) return;

    const e = calcularEstilo(r, {
      percentis: this.percentis,
      adaptativa: this.adaptarRampa,
      faixas: this.faixas,
      multiploCurvas: this.multiploCurvas,
    });

    this.rampa = e.rampa;
    this.estratoM = e.estratoM;
    this.passoFaixaM = e.passoFaixaM;

    texelsDaRampa(e.rampa, e.lo, e.hi, this.texRampa.image.data as Uint8Array);
    this.texRampa.needsUpdate = true;

    this.matTerreno.uniforms.uLo.value = e.lo;
    this.matTerreno.uniforms.uHi.value = e.hi;
    this.matTerreno.uniforms.uPasso.value = e.estratoM;
    this.matTerreno.uniforms.uPassoFaixa.value = e.passoFaixaM;
    // O MESMO passo na parede: ela e as curvas do terreno têm que ser a mesma
    // régua, senão contar faixas num lugar e curvas no outro daria alturas
    // diferentes para o mesmo morro.
    this.matParede.uniforms.uPasso.value = e.estratoM;

    this.estiloAplicado++;
    if (this.terreno) this.construirRegua();
  }

  /**
   * CAMPO EXPLÍCITO, e não parameter property.
   *
   * `constructor(private caixa: HTMLElement)` é açúcar do TypeScript que gera
   * a atribuição em tempo de compilação. O modo de remoção de tipos do Node
   * (`--experimental-strip-types`) apaga anotações sem transformar código, e
   * por isso REJEITA essa forma.
   *
   * O efeito não ficou nesta classe: `test/bloco-rampa.mjs` importa
   * `rampaDoRecorte` deste arquivo, e o módulo inteiro deixou de carregar. Um
   * teste de cor de rampa passou a falhar por causa da assinatura de um
   * construtor de cena — e o registro da migração o classificou como
   * "limitação do executor", quando bastava não usar o açúcar.
   */
  private caixa: HTMLElement;

  constructor(caixa: HTMLElement) {
    this.caixa = caixa;
    this.cena.background = new THREE.Color(CORES.fundo);

    this.camera = new THREE.PerspectiveCamera(42, 1, 0.05, 20000);
    // O renderizador é EMPRESTADO, não criado. Ver src/bloco/renderizador.ts:
    // criar um por abertura estourava o teto de contextos WebGL do navegador,
    // e a mensagem que sobrava — "Cannot read properties of null (reading
    // 'precision')" — não menciona WebGL em lugar nenhum.
    this.renderer = tomarRenderizador(this);
    this.baixaDaSuperficie = inscreverSuperficie('bloco');
    const canvas = this.renderer.domElement;
    canvas.className = "bloco-canvas";
    caixa.appendChild(canvas);

    this.controles = new OrbitControls(this.camera, canvas);
    this.controles.enableDamping = true;
    this.controles.dampingFactor = 0.08;
    // O bloco tem um "chão": deixar a câmera passar por baixo dele mostra a
    // face inferior, que não carrega informação nenhuma e desorienta.
    this.controles.maxPolarAngle = Math.PI * 0.495;
    this.controles.minDistance = 2;
    this.controles.screenSpacePanning = false;

    this.matTerreno = new THREE.ShaderMaterial({
      vertexShader: TERRENO_VERT, fragmentShader: TERRENO_FRAG,
      uniforms: {
        uOpacidade: { value: 1 },
        uPasso: { value: this.estratoM },
        uCurvas: { value: 1 },
        uBaixo: { value: -8000 }, uAlto: { value: 2000 },
        uExagero: { value: this.exagero },
        uRampa: { value: this.texRampa },
        uLo: { value: -8000 }, uHi: { value: 6000 },
        uPassoFaixa: { value: 0 },
        uCaixa: { value: new THREE.Vector4(0, 0, 1, 1) },
        uCamada: { value: 0 }, uAnalise: { value: null }, uTemAnalise: { value: 0 },
        uTam: { value: new THREE.Vector2(1, 1) }, uSolAz: { value: 315 }, uSolEl: { value: 45 },
      },
      // DoubleSide é o que fecha o sólido — ver a nota em TERRENO_FRAG. Sem
      // isto a vista rasante atravessa a casca.
      side: THREE.DoubleSide,
    });
    this.matParede = new THREE.ShaderMaterial({
      vertexShader: PAREDE_VERT, fragmentShader: PAREDE_FRAG,
      uniforms: {
        uPasso: { value: this.estratoM }, uOpacidade: { value: 1 },
        uBaixo: { value: -8000 }, uAlto: { value: 2000 },
        uExagero: { value: this.exagero },
      },
      side: THREE.DoubleSide,
    });
    this.matCampo = materialDoCampo();
    this.matAgua = new THREE.ShaderMaterial({
      vertexShader: AGUA_VERT, fragmentShader: AGUA_FRAG,
      uniforms: { uOpacidade: { value: 0.92 }, uEscalaProf: { value: 30 },
        uExagero: { value: this.exagero } },
      transparent: true, side: THREE.DoubleSide,
      // `depthWrite: false` é o que deixa a batimetria aparecer POR BAIXO da
      // lâmina. Com escrita de profundidade, o plano do zero apagaria todo o
      // fundo do mar — e o bloco costeiro perderia justamente a metade que
      // ninguém mais mostra.
      depthWrite: false,
    });

    this.cena.add(this.grupo);
    if(TERRAIN_CONFIG.active==='worker'){this.gpu=gpuResources(this.renderer);this.releaseTexture=this.gpu.retainTexture(this.texRampa);}
    this.renderer.domElement.addEventListener('webglcontextrestored',this.restoreManagedResources);
    if (terrainMetrics.enabled) {
      this.gpuTimer = new TerrainGpuTimer(this.renderer.getContext() as WebGL2RenderingContext);
      this.stopObserving = observeTerrainPage();
    }
    this.laco();
  }

  // --------------------------------------------------------------- geometria

  private alturaKm(metros: number) { return kmDeMetros(metros, this.exagero); }

  definirRelevo(relevo: RelevoPronto | null) {
    if (this.descartada) return;
    this.geometryOperation.cancel();
    const release=relevo?.residency?.retain();this.releaseRelief?.();this.releaseRelief=release;this.reliefGeneration++;
    const a=this.relevo?.caixa,b=relevo?.caixa;
    const sameArea=a&&b&&a.latSul===b.latSul&&a.latNorte===b.latNorte&&a.lngOeste===b.lngOeste&&a.lngLeste===b.lngLeste;
    if(this.relevo!==relevo&&!sameArea)this.limparMalhas();
    // A análise é DAQUELE relevo; outra grade exige outra análise. Decidido
    // ANTES de trocar this.relevo -- depois, a comparação é sempre falsa.
    if (this.relevo !== relevo) this.definirAnalise(null);
    this.relevo = relevo;
    if (!relevo) { this.onPreparation?.(false, null); return; }
    {
      const m = metricaDa(relevo.caixa), u = this.matTerreno.uniforms;
      (u.uCaixa.value as THREE.Vector4).set(-m.larguraKm / 2, -m.alturaKm / 2, 1 / Math.max(1e-9, m.larguraKm), 1 / Math.max(1e-9, m.alturaKm));
      (u.uTam.value as THREE.Vector2).set(relevo.campo.nx, relevo.campo.ny);
    }
    // O passo de estrato acompanha a amplitude: 500 m num bloco alpino é
    // legível, e num bloco de planície seria uma faixa só.
    // O intervalo definitivo é calculado em `reconstruir`, sobre a faixa dos
    // percentis — ver a nota longa lá. Aqui fica só um valor de partida para o
    // caso de alguém ler `estado` antes da primeira reconstrução.
    this.estratoM = estratoPara((relevo.maximo ?? 0) - (relevo.minimo ?? 0));
    this.pendingFrame = true;
    this.reconstruir();
  }

  /**
   * TROCA A CAMADA SEM TOCAR EM MALHA NENHUMA. (passo 1)
   *
   * Um uniform. Não chama `reconstruir`, não pede relevo, não refaz
   * geometria -- é a mesma regra da E7.4, agora no recorte padrão, e
   * `test/bloco-camadas.mjs` lê este corpo para garantir que continue assim.
   */
  definirCamada(c: Camada) {
    if (this.descartada) return;
    this.matTerreno.uniforms.uCamada.value = INDICE_DA_CAMADA[c];
  }

  /** Move o sol do sombreamento. Só uniforms: a luz é calculada no shader. */
  definirSol(azimuteGraus: number, elevacaoGraus = 45) {
    if (this.descartada) return;
    const u = this.matTerreno.uniforms;
    u.uSolAz.value = ((azimuteGraus % 360) + 360) % 360;
    u.uSolEl.value = Math.max(1, Math.min(90, elevacaoGraus));
  }

  /**
   * Entrega a análise do relevo atual: RG8, nx x ny, linha 0 = norte.
   *
   * `null` apaga. A textura conta no orçamento de GPU quando o gerente existe
   * (caminho worker); o maior bloco, 768 x 768, dá 1,18 MB -- dentro da
   * unidade de upload de 2 MiB da E3.4.
   */
  definirAnalise(a: { nx: number; ny: number; dados: Uint8Array } | null) {
    if (this.descartada) return;
    const u = this.matTerreno.uniforms;
    this.soltarAnalise?.(); this.soltarAnalise = null;
    if (this.texAnalise && !this.gpu) this.texAnalise.dispose();
    this.texAnalise = null;
    u.uAnalise.value = null; u.uTemAnalise.value = 0;
    if (a) {
      const t = new THREE.DataTexture(a.dados, a.nx, a.ny, THREE.RGFormat, THREE.UnsignedByteType);
      // NEAREST: interpolar o rumo atravessando 0/360 daria sul no meio de uma
      // encosta norte, e interpolar o código de "sem resultado" inventaria dado.
      t.minFilter = THREE.NearestFilter; t.magFilter = THREE.NearestFilter; t.generateMipmaps = false;
      t.colorSpace = THREE.NoColorSpace;   // é dado codificado, não cor
      t.unpackAlignment = 1;               // linhas de 2·nx bytes, não múltiplas de 4
      t.needsUpdate = true;
      if (this.gpu) this.soltarAnalise = this.gpu.retainTexture(t);
      this.texAnalise = t;
      u.uAnalise.value = t; u.uTemAnalise.value = 1;
    }
  }

  definirCampo(campo: CampoEscalar | null, escala: EscalaCampo | null) {
    if (this.descartada) return;
    this.campo = campo;
    this.escala = escala;
    this.reconstruirCampo();
  }

  private reconstruir() {
    const r = this.relevo;
    if (!r || this.descartada) return;
    if (r.pipeline !== 'worker') { this.aplicarGeometria(); return; }
    this.preparationError = null; this.onPreparation?.(true, null);
    // Mudanças no mesmo turno React são condensadas; somente a configuração final inicia trabalho.
    // A CHAVE SÓ CARREGA O QUE MUDA A GEOMETRIA.
    //
    // `percentis`, `adaptarRampa`, `faixas` e `multiploCurvas` saíram daqui na
    // E5.3: eles decidem cor e intervalo, que vivem em uniforms e numa textura
    // de 1 KiB. Enquanto estavam na chave, trocar a paleta disparava o pipeline
    // inteiro para devolver os mesmos vértices.
    //
    // `exagero` TAMBÉM saiu, na E5.2: ele passou a ser uniform no vértice, e a
    // malha é construída em y = altitude/1000. Sobra `limiarMarM`, que decide
    // quais células viram corpo d'água — e isso é geometria de verdade.
    const key = `${this.limiarMarM}`;
    this.ready = this.geometryOperation.run(key, async signal => {
      const gpu=this.gpu??=gpuResources(this.renderer);
      const resourceKey=`mesh-v2:${r.resourceKey??`${this.cena.uuid}:${this.reliefGeneration}`}:${this.limiarMarM}`;
      const hit=gpu.acquire(resourceKey);if(hit)return hit;
      const { terrainPipeline } = await import('../terrain/pipeline/service.ts');
      signal.throwIfAborted();
      const prepared = await terrainPipeline().mesh(r, this.limiarMarM, signal);
      let lease:Lease<GPUAsset>;
      try{lease=await gpu.prepare(resourceKey,prepared.value,signal);}finally{prepared.release();}
      // LatestOperation ignora publicação obsoleta; a reserva precisa ser liberada mesmo nesse caso.
      if (signal.aborted || this.descartada || this.relevo !== r) { lease.release(); signal.throwIfAborted(); throw new Error('Cena encerrada'); }
      return lease;
    }, lease => {
      try { this.aplicarGeometria(lease); this.onPreparation?.(false, null); }
      catch(error){this.limparMalhas();lease.release();throw error;}
    }, error => {
      this.preparationError = error instanceof Error ? error.message : String(error);
      this.onPreparation?.(false, this.preparationError);
    });
  }

  async aguardarPronto() {
    await this.ready;
    if (this.preparationError) throw new Error(this.preparationError);
  }

  private aplicarGeometria(lease?: Lease<GPUAsset>) {
    const reconstruirInicio = terrainMetrics.start();
    terrainMetrics.count('terrainRebuilds');
    this.limparMalhas();
    this.activeGPU=lease??null;const prepared=lease?.value;
    const r = this.relevo;
    if (!r) return;
    this.displayedDiagnosticId=r.diagnosticoId;

    const { nx, ny } = r.campo;
    // A GEOMETRIA MORA FORA DO MOTOR — ver src/bloco/geometria.ts. Aqui só se
    // pinta o que ela devolve e se entrega à GPU.
    const malhaInicio = terrainMetrics.start();
    const bruta = prepared ? null : malhaDoTerreno(r.campo, r.caixa, r.minimo ?? 0);
    terrainMetrics.end('terrainMeshMs', malhaInicio);

    // A rampa é montada para ESTE recorte, e não a absoluta do atlas. Ver a
    // nota longa em `rampaDoRecorte`: com a absoluta, um bloco oceânico usa 30%
    // da paleta, e justamente o trecho de menor contraste que ela tem.
    // A FAIXA DE COR É A DOS PERCENTIS, e não a do mínimo ao máximo.
    //
    // Terceira vez que este mesmo defeito aparece neste projeto, em três
    // grandezas: a rampa absoluta desperdiçava paleta, a escala mundial do
    // campo achatava a superfície, e aqui os extremos do relevo roubam a faixa
    // do terreno que a pessoa está olhando.
    //
    // Num recorte de 500 km sobre o Rio, o mínimo é uma fossa a −3.114 e o
    // máximo é Itatiaia a 2.224, mas a Baixada, a baía e a serra litorânea
    // vivem entre 0 e 800. Com min–max, esses 800 m ocupam 15% da escala de
    // cor — e o relevo sai plano, que foi exatamente o que apareceu na tela.
    //
    // O que passa dos percentis satura na cor da ponta, que é a leitura certa
    // para um extremo: "mais fundo que o resto", "mais alto que o resto".
    // O estilo é calculado por `src/bloco/estilo.ts` e aplicado por
    // `aplicarEstilo`, que NÃO toca em geometria. Ver a nota lá.
    this.aplicarEstilo();

    const geo = prepared?.terrain ?? new THREE.BufferGeometry();
    if(bruta){geo.setAttribute("position", new THREE.BufferAttribute(bruta.posicao, 3));
    geo.setAttribute("alt", new THREE.BufferAttribute(bruta.altitude, 1));
    geo.setIndex(new THREE.BufferAttribute(bruta.indice, 1));}
    const normaisInicio = terrainMetrics.start();
    if (!prepared) geo.computeVertexNormals();
    terrainMetrics.end('terrainNormalsMs', normaisInicio);
    if (!prepared) geo.computeBoundingSphere();

    this.terreno = new THREE.Mesh(geo, this.matTerreno);
    this.terreno.frustumCulled = false;
    this.grupo.add(this.terreno);

    this.construirParedes(bruta, nx, ny, prepared);
    this.construirAgua(bruta, nx, ny, prepared);
    this.reconstruirCampo();
    this.construirRegua();
    this.construirAgulha();
    terrainMetrics.end('sceneRebuildMs', reconstruirInicio);
    if (terrainMetrics.enabled) { observeUploads(this.grupo); this.medirRecursos(); }
    if (this.pendingFrame) { this.pendingFrame = false; this.enquadrar(); }
  }

  /**
   * A SAIA DO BLOCO: cada vértice da borda desce até o piso.
   *
   * Sem ela o terreno é uma casca fina e o recorte parece um tapete flutuando,
   * não um pedaço de planeta. Com ela o bloco ganha volume — e, mais
   * importante, ganha a superfície onde a escala vertical pode ser lida.
   */
  private construirParedes(bruta: MalhaBruta | null, nx: number, ny: number, prepared?: GPUAsset) {
    const r = this.relevo;
    if (!r) return;
    const saia = prepared ? null : saiaDoBloco(
      bruta!, nx, ny, r.minimo ?? 0, r.maximo ?? 0);

    const geo = prepared?.walls ?? new THREE.BufferGeometry();
    if(saia){geo.setAttribute("position", new THREE.BufferAttribute(saia.posicao, 3));
    geo.setAttribute("alt", new THREE.BufferAttribute(saia.altitude, 1));geo.computeBoundingSphere();}

    // A parede aprende a faixa do bloco: o piso e o topo do terreno. Sem isto
    // o gradiente de rocha satura e a parede vira uma cor só.
    this.matParede.uniforms.uBaixo.value = prepared?.pisoM ?? saia!.pisoM;
    this.matParede.uniforms.uAlto.value = r.maximo ?? 0;
    // O MESMO gradiente na face de baixo do terreno: o interior do morro tem
    // que ser contínuo com a parede que o corta, senão a junção fica visível.
    this.matTerreno.uniforms.uBaixo.value = prepared?.pisoM ?? saia!.pisoM;
    this.matTerreno.uniforms.uAlto.value = r.maximo ?? 0;

    this.paredes = new THREE.Mesh(geo, this.matParede);
    this.paredes.frustumCulled = false;
    this.paredes.visible = this.mostrarParedes;
    this.grupo.add(this.paredes);
    this.pisoM = prepared?.pisoM ?? saia!.pisoM;
  }

  /**
   * A LÂMINA D'ÁGUA no zero — só quando existe água no recorte.
   *
   * A condição é `minimo < 0`, e ela importa: um bloco inteiramente acima do
   * nível do mar não ganha plano nenhum. Desenhar uma lâmina num planalto a
   * 800 m afirmaria que há mar ali, e a única coisa que o bloco não pode fazer
   * é inventar geografia.
   *
   * O plano vai até as bordas do recorte, e não até onde a água "chega": onde o
   * terreno é mais alto que zero, ele simplesmente atravessa a lâmina e emerge.
   * A costa aparece sozinha, como interseção — que é o que ela é.
   */
  private construirAgua(bruta: MalhaBruta | null, nx: number, ny: number, prepared?: GPUAsset) {
    if (this.agua) {
      this.grupo.remove(this.agua);
      this.agua.geometry.dispose();
      this.agua = null;
    }
    const r = this.relevo;
    if (!r || (r.minimo ?? 0) >= 0) return;

    const ag = prepared ? null : aguaDoBloco(
      bruta!, nx, ny, this.limiarMarM, r.campo.valido);
    if (prepared ? !prepared.water : !ag?.triangulos) return;

    // A ESCALA DE ABSORÇÃO SAI DO RECORTE.
    //
    // Fixá-la faria uma enseada de 8 m parecer límpida do começo ao fim e uma
    // fossa de 6.000 m parecer tinta preta uniforme — nos dois casos a
    // batimetria desaparece. Um terço da profundidade máxima põe a transição
    // onde há dado para mostrar.
    this.matAgua.uniforms.uEscalaProf.value = Math.max(2, -(r.minimo ?? 0) / 3);

    const geo = prepared?.water ?? new THREE.BufferGeometry();
    if(ag){geo.setAttribute("position", new THREE.BufferAttribute(ag.posicao, 3));
    geo.setAttribute("prof", new THREE.BufferAttribute(ag.profundidade, 1));
    geo.setAttribute("superficie", new THREE.BufferAttribute(ag.superficie, 1));geo.computeBoundingSphere();}

    const malha = new THREE.Mesh(geo, this.matAgua);
    malha.frustumCulled = false;
    // Depois do terreno e antes do campo: a água tinge o que está submerso e
    // não pode tingir a superfície de análise, que flutua acima de tudo.
    malha.renderOrder = 1;
    malha.visible = this.aguaLigada;
    this.agua = malha;
    this.grupo.add(malha);
  }

  /**
   * A MALHA DO CAMPO, flutuando acima do terreno.
   *
   * A altura aqui é VALOR, não altitude — ver o cabeçalho deste arquivo. Ela
   * ocupa uma faixa própria, acima do pico mais alto do recorte, para que o vão
   * entre as duas superfícies deixe claro que são coisas diferentes.
   */
  private reconstruirCampo() {
    if (this.campoMesh) {
      this.grupo.remove(this.campoMesh);
      this.campoMesh.geometry.dispose();
      this.campoMesh = null;
    }
    const r = this.relevo, c = this.campo, e = this.escala;
    if (!r || !c || !e || c.nx < 2 || c.ny < 2) return;

    const m = metricaDa(r.caixa);
    const { largura } = tamanhoKm(r.caixa);
    const { base, espessura } = faixaDoCampo(
      r.maximo ?? 0, this.exagero, largura, this.alturaCampoKm, r.minimo ?? 0);

    const { nx, ny } = c;

    // A escala local, as cores e os índices moram em campoShader.ts, e o
    // bloco por tiles usa a MESMA montagem. Aqui só se diz onde cada vértice
    // fica: km de cena, Y para cima.
    const montado = geometriaDoCampo(c, e, this.campoLocal, (i, j, t) => {
      const lat = latDaLinhaDoBloco(j, ny, r.caixa), lng = lngDaColunaDoBloco(i, nx, r.caixa);
      return [(lng - m.lngC) * m.kmPorLng, base + t * espessura, (m.latC - lat) * m.kmPorLat];
    });
    if (!montado) return;
    this.faixaCampo = montado.faixa;
    const geo = montado.geo;

    this.campoMesh = new THREE.Mesh(geo, this.matCampo);
    this.campoMesh.frustumCulled = false;
    this.campoMesh.renderOrder = 2;
    this.campoMesh.visible = this.mostrarCampo;
    this.grupo.add(this.campoMesh);
  }

  /**
   * A AGULHA do ponto escolhido.
   *
   * Um bloco sem âncora é bonito e não responde "onde eu cliquei". A agulha
   * sobe do piso, atravessa o terreno e chega à malha do campo — é ela que
   * amarra as duas superfícies à MESMA coluna vertical, que é a leitura que o
   * bloco existe para permitir.
   */
  private construirAgulha() {
    if (this.agulha) { this.grupo.remove(this.agulha); this.agulha = null; }
    const r = this.relevo;
    if (!r) return;

    const { largura } = tamanhoKm(r.caixa);
    const faixa = faixaDoCampo(
      r.maximo ?? 0, this.exagero, largura, this.alturaCampoKm, r.minimo ?? 0);
    const topo = faixa.base + faixa.espessura;
    const piso = this.pisoY;
    const raio = Math.max(0.12, largura * 0.006);

    const g = new THREE.Group();
    const material = (op: number) => new THREE.LineBasicMaterial({
      color: CORES.agulha, transparent: true, opacity: op,
    });

    // -------------------------------------------------------------------------
    // A AGULHA NÃO É UM TRAÇO: É A COSTURA ENTRE AS CAMADAS.
    // -------------------------------------------------------------------------
    // Ela era uma linha contínua com uma bola no terreno, e dizia só "cliquei
    // aqui". Mas a pergunta que o bloco existe para responder tem três alturas
    // na MESMA coluna, e elas significam coisas diferentes:
    //
    //   o terreno   altitude, em metros de verdade
    //   a água      onde a coluna d'água começa, se começa
    //   o campo     VALOR, e não altitude — a superfície flutua de propósito
    //
    // Marcar as três, e desenhar de forma DIFERENTE o trecho entre o terreno e
    // o campo, é o que impede a leitura errada mais fácil de cometer aqui: a de
    // que a distância até a superfície de análise é uma distância física.
    // -------------------------------------------------------------------------
    const alturaTerreno = this.alturaDoCentro();
    const y0 = this.alturaKm(0);
    const submerso = (r.minimo ?? 0) < 0 && alturaTerreno < y0;

    // Trecho SÓLIDO, do piso ao terreno: aqui a linha atravessa rocha, e a
    // altura ao longo dela é altitude de verdade.
    g.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints([
      new THREE.Vector3(0, piso, 0), new THREE.Vector3(0, alturaTerreno, 0),
    ]), material(0.65)));

    // Trecho PONTILHADO, do terreno ao campo: aqui a altura já não é altitude.
    // O tracejado é a marca de que a régua mudou de significado no meio do
    // caminho — é a mesma convenção de um gráfico que troca de eixo.
    const tracos = 26;
    const pts: THREE.Vector3[] = [];
    for (let i = 0; i < tracos; i++) {
      const a = alturaTerreno + ((topo * 1.04 - alturaTerreno) * i) / tracos;
      const b = alturaTerreno + ((topo * 1.04 - alturaTerreno) * (i + 0.55)) / tracos;
      pts.push(new THREE.Vector3(0, a, 0), new THREE.Vector3(0, b, 0));
    }
    g.add(new THREE.LineSegments(
      new THREE.BufferGeometry().setFromPoints(pts), material(0.42)));

    /** Um anel horizontal marcando um cruzamento da coluna. */
    const anel = (y: number, rr: number, cor: number, op: number) => {
      const p: THREE.Vector3[] = [];
      for (let i = 0; i <= 48; i++) {
        const t = (i / 48) * Math.PI * 2;
        p.push(new THREE.Vector3(Math.cos(t) * rr, y, Math.sin(t) * rr));
      }
      const m = new THREE.LineBasicMaterial({ color: cor, transparent: true, opacity: op });
      g.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(p), m));
    };

    // No TERRENO: a bola cheia, porque é o único dos três que é um lugar.
    const bola = new THREE.Mesh(
      new THREE.SphereGeometry(raio, 14, 12),
      new THREE.MeshBasicMaterial({ color: CORES.agulha }),
    );
    bola.position.set(0, alturaTerreno, 0);
    g.add(bola);
    anel(alturaTerreno, raio * 3.2, CORES.agulha, 0.5);

    // No NÍVEL DO MAR, quando a coluna está submersa: é a leitura "há tantos
    // metros de água sobre este ponto", e ela só existe se houver água.
    if (submerso) anel(y0, raio * 4.6, CORES.agua, 0.75);

    // No CAMPO: anel vazado, e não bola. A diferença de forma é deliberada —
    // ali não há lugar nenhum, há um valor desenhado numa altura escolhida.
    anel(topo * 1.04, raio * 2.4, CORES.agulha, 0.6);

    this.agulha = g;
    this.grupo.add(g);
  }

  /**
   * A RÉGUA VERTICAL, numa aresta do bloco.
   *
   * O cabeçalho deste arquivo afirmava que as paredes eram a escala, e que
   * contar estratos dava a altura. Não dá: contar faixas em perspectiva, com o
   * bloco girando, é estimar com passos a mais.
   *
   * A régua não substitui os estratos — ela os ANCORA. Os traços caem nas
   * mesmas altitudes das faixas da parede e das curvas do terreno, e o traço
   * longo marca a curva mestra. Com três leituras na mesma medida, contar deixa
   * de ser necessário: basta olhar onde o morro cruza o traço comprido.
   *
   * Sem rótulo em 3D, de propósito. Texto em perspectiva é ilegível, e o
   * intervalo já está escrito no painel, em número.
   */
  private construirRegua() {
    if (this.regua) { this.grupo.remove(this.regua); this.regua = null; }
    const r = this.relevo;
    if (!r || this.estratoM <= 0) return;

    const { largura, altura } = tamanhoKm(r.caixa);
    const x = largura / 2, z = altura / 2;      // a aresta sudeste, de frente
    const curto = Math.max(0.25, largura * 0.012);
    const longo = curto * 2.6;

    const lo = Math.ceil((r.minimo ?? 0) / this.estratoM) * this.estratoM;
    const hi = r.maximo ?? 0;
    // Teto de traços: numa amplitude grande com estrato fino a régua vira uma
    // mancha, e mancha não é escala.
    if ((hi - lo) / this.estratoM > 400) return;

    const pts: THREE.Vector3[] = [];
    const ptsM: THREE.Vector3[] = [];
    for (let m = lo; m <= hi; m += this.estratoM) {
      const y = this.alturaKm(m);
      const mestre = Math.abs(m / (this.estratoM * 5) - Math.round(m / (this.estratoM * 5))) < 1e-6;
      const c = mestre ? longo : curto;
      (mestre ? ptsM : pts).push(
        new THREE.Vector3(x, y, z), new THREE.Vector3(x + c, y, z + c * 0.35));
    }

    const g = new THREE.Group();
    if (pts.length) {
      g.add(new THREE.LineSegments(
        new THREE.BufferGeometry().setFromPoints(pts),
        new THREE.LineBasicMaterial({ color: CORES.regua, transparent: true, opacity: 0.30 })));
    }
    if (ptsM.length) {
      g.add(new THREE.LineSegments(
        new THREE.BufferGeometry().setFromPoints(ptsM),
        new THREE.LineBasicMaterial({ color: CORES.regua, transparent: true, opacity: 0.62 })));
    }
    // O eixo da régua, do piso ao topo do terreno.
    g.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints([
      new THREE.Vector3(x, this.pisoY, z),
      new THREE.Vector3(x, this.alturaKm(hi), z),
    ]), new THREE.LineBasicMaterial({ color: CORES.regua, transparent: true, opacity: 0.35 })));

    // O ZERO ganha cor própria, como em toda parte do bloco: é a única altura
    // que não é escolha nossa.
    if ((r.minimo ?? 0) < 0 && hi > 0) {
      g.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints([
        new THREE.Vector3(x, this.alturaKm(0), z),
        new THREE.Vector3(x + longo * 1.5, this.alturaKm(0), z + longo * 0.5),
      ]), new THREE.LineBasicMaterial({ color: CORES.agua, transparent: true, opacity: 0.8 })));
    }

    g.visible = this.reguaLigada;
    this.regua = g;
    this.grupo.add(g);
  }

  private alturaDoCentro(): number {
    const r = this.relevo;
    if (!r) return 0;
    const { nx, ny } = r.campo;
    const k = Math.floor(ny / 2) * nx + Math.floor(nx / 2);
    return this.alturaKm(medido(r.campo, k) ? r.campo.valores[k] : (r.minimo ?? 0));
  }

  // ------------------------------------------------------------------ câmera

  /** Põe a câmera numa vista de três quartos que mostra topo e parede. */
  enquadrar() {
    const r = this.relevo;
    if (!r) return;
    const { largura, altura } = tamanhoKm(r.caixa);
    const d = Math.max(largura, altura);

    // O ALVO FICA NO MEIO DO QUE ESTÁ DESENHADO, e não a 40% do pico.
    //
    // `maximo * 0.4` ignora o mínimo, e isso quebra em qualquer recorte que
    // desça muito. Num bloco oceânico de −4.695 a 165 m o alvo caía perto de
    // ZERO, enquanto o terreno inteiro vivia 112 km abaixo: a câmera orbitava
    // um ponto muito acima da cena e o bloco aparecia espremido no rodapé.
    const topo = this.alturaKm(r.maximo ?? 0);
    const base = this.alturaKm(r.minimo ?? 0);
    this.controles.target.set(0, (topo + base) / 2, 0);

    // Do sudeste e de cima: mostra a parede sul e a leste ao mesmo tempo, que
    // é o enquadramento clássico do diagrama de bloco.
    const alcance = Math.max(d, Math.abs(topo - base));
    this.camera.position.set(alcance * 0.78, (topo + base) / 2 + alcance * 0.62, alcance * 0.95);

    // PRECISÃO DE PROFUNDIDADE. `near` fixo em 0,05 com `far` em 20.000 dá uma
    // razão de 400.000 — o buffer de profundidade perde resolução e superfícies
    // próximas começam a brigar por pixel, que aparece como cintilação nas
    // encostas. Atrelar os dois ao tamanho da cena mantém a razão em ~20.000.
    this.camera.near = Math.max(0.01, alcance * 0.002);
    this.camera.far = alcance * 40;
    this.camera.updateProjectionMatrix();

    this.controles.maxDistance = alcance * 6;
    this.controles.update();
  }

  redimensionar() {
    if (this.descartada) return;
    // A medida vem da CAIXA, e não do canvas. O canvas é compartilhado e o
    // `setSize` do três escreve o `style` dele — medir o próprio canvas faria
    // o tamanho realimentar a si mesmo e nunca acompanhar a janela.
    const l = Math.max(1, this.caixa.clientWidth);
    const a = Math.max(1, this.caixa.clientHeight);
    this.renderer.setSize(l, a, false);
    this.camera.aspect = l / a;
    this.camera.updateProjectionMatrix();
  }

  private laco() {
    const passo = (now: number) => {
      if (this.descartada) return;
      // A aba oculta não mostra nada; desenhar nela é trabalho puro. (E6.6)
      if (!deveDesenhar('bloco')) { this.raf = requestAnimationFrame(passo); return; }
      this.gpu?.tick();
      this.grupo.visible=!this.activeGPU||!!this.gpu?.drawable(this.activeGPU.value);
      const quadroInicio = terrainMetrics.start();
      if (terrainMetrics.enabled && this.diagPreviousFrame) {
        terrainMetrics.sample('frameIntervalMs', now - this.diagPreviousFrame);
        terrainMetrics.sample(`${terrainMetrics.phase}FrameIntervalMs`, now - this.diagPreviousFrame);
      }
      this.diagPreviousFrame = now;
      const cameraInicio = terrainMetrics.start();
      this.controles.update();
      terrainMetrics.end('cameraUpdateMs', cameraInicio);
      this.gpuTimer?.begin();
      const desenhoInicio = terrainMetrics.start();
      this.renderer.render(this.cena, this.camera);
      terrainMetrics.end('renderSubmitMs', desenhoInicio);
      this.gpuTimer?.end();
      if (terrainMetrics.enabled) {
        if (this.terreno?.geometry.index?.count) terrainMetrics.firstDraw(this.displayedDiagnosticId);
        terrainMetrics.sample('drawCalls', this.renderer.info.render.calls);
        terrainMetrics.sample('drawTriangles', this.renderer.info.render.triangles);
        if (now - this.diagResourcesAt > 1000) { this.diagResourcesAt = now; this.medirRecursos(); }
      }
      terrainMetrics.end('frameCpuMs', quadroInicio);
      contarQuadro('bloco', performance.now() - now);
      this.raf = requestAnimationFrame(passo);
    };
    this.raf = requestAnimationFrame(passo);
  }

  private medirRecursos() {
    if (this.gpu) {
      const cpu = cpuResources.snapshot(), gpu = this.gpu.snapshot();
      for (const [key, value] of Object.entries(cpu)) {
        if (typeof value === 'number') terrainMetrics.gauge(`cpuResources.${key}`, value);
      }
      for (const [prefix, budget] of Object.entries({ cpuBytes: cpu.bytes, cpuMetadata: cpu.metadata, gpuBytes: gpu.bytes, gpuMetadata: gpu.metadata })) {
        for (const [key, value] of Object.entries(budget)) terrainMetrics.gauge(`${prefix}.${key}`, value);
      }
    }
    const bytes = geometryBytes(this.grupo);
    for (const [key, value] of Object.entries(bytes)) terrainMetrics.gauge(key, value);
    terrainMetrics.gauge('rampTextureBytesEstimate', this.texRampa.image.data?.byteLength ?? 0);
    const c = this.relevo?.campo;
    terrainMetrics.gauge('residentGridBytes', (c && ArrayBuffer.isView(c.valores) ? c.valores.byteLength : 0) + (c?.valido?.byteLength ?? 0));
  }

  /** Apenas o laboratório opt-in usa câmera determinística; interação normal não muda. */
  prepararDiagnostico() {
    if (!terrainMetrics.enabled) throw new Error('Ative terrainDiagnostics=1');
    this.renderer.setPixelRatio(1);
    this.redimensionar(); this.enquadrar();
    this.controles.enableDamping = false;
    this.controles.enabled = false;
    this.diagPreviousFrame = 0;
    this.diagBase = { position: this.camera.position.clone(), target: this.controles.target.clone() };
  }

  percorrerDiagnostico(seconds: number) {
    const base = this.diagBase;
    if (!base) return;
    const p = Math.max(0, Math.min(60, seconds));
    terrainMetrics.phase = p < 10 || p >= 50 ? 'stationary' : 'interaction';
    const offset = base.position.clone().sub(base.target);
    let zoom = 1, angle = 0, pan = 0;
    if (p >= 10 && p < 20) zoom = 1 - .65 * Math.sin((p - 10) / 10 * Math.PI);
    if (p >= 20 && p < 30) angle = (p - 20) / 10 * Math.PI * 2;
    if (p >= 30 && p < 40) pan = Math.sin((p - 30) / 10 * Math.PI * 2) * offset.length() * .2;
    if (p >= 40 && p < 50) { angle = (p - 40) * 2; zoom = .65 + .25 * Math.cos((p - 40) * 3); }
    offset.multiplyScalar(zoom).applyAxisAngle(new THREE.Vector3(0, 1, 0), angle);
    this.controles.target.copy(base.target).add(new THREE.Vector3(pan, 0, 0));
    this.camera.position.copy(this.controles.target).add(offset);
    this.controles.update();
  }

  diagnostico() {
    const gl = this.renderer.getContext();
    const size = this.renderer.getDrawingBufferSize(new THREE.Vector2());
    return { viewportPhysical: { width: size.x, height: size.y }, dpr: this.renderer.getPixelRatio(),
      fov: this.camera.fov, camera: this.camera.position.toArray(), target: this.controles.target.toArray(),
      gpuTimerSupported: this.gpuTimer?.supported ?? false,
      webglVersion: gl.getParameter(gl.VERSION), renderer: gl.getParameter(gl.RENDERER),
      geometry: geometryBytes(this.grupo),
      managedResources:this.gpu?.snapshot()??null,
      scope: 'Cena do bloco: terreno, paredes, água, régua e agulha. Exclui globo, mapa e campo meteorológico no laboratório.' };
  }

  descartarRecursosOciosos() { this.gpu?.clear(); }

  // ---------------------------------------------------------------- controles

  /**
   * EXAGERO SEM RECONSTRUIR A MALHA — E5.2.
   *
   * Antes isto chamava `reconstruir()`: arrastar o controle disparava um turno
   * completo de worker por posição do cursor. O relevo não muda de forma quando
   * se estica a vertical; só a matriz do vértice muda.
   *
   * O que ainda é refeito aqui é o que **não** é terreno:
   *
   *   campo    a altura dele é VALOR, não altitude, e a faixa em que flutua é
   *            calculada a partir da extensão vertical do relevo — que acabou
   *            de mudar. Ele tem que acompanhar, senão a superfície encosta no
   *            pico ou se perde no alto.
   *   régua    os traços marcam metros absolutos em posições de cena.
   *   agulha   idem, e ela cruza as três superfícies.
   *
   * São três malhas de algumas dezenas a poucos milhares de vértices, montadas
   * na thread principal. O terreno, as paredes e a água — que somam centenas de
   * milhares — não são tocados.
   */
  definirExagero(x: number) {
    const novo = Math.max(1, Math.min(60, x));
    if (novo === this.exagero) return;
    this.exagero = novo;
    this.matTerreno.uniforms.uExagero.value = novo;
    this.matParede.uniforms.uExagero.value = novo;
    this.matAgua.uniforms.uExagero.value = novo;
    this.exageroAplicado++;
    if (!this.terreno) return;
    this.reconstruirCampo();
    this.construirRegua();
    this.construirAgulha();
  }
  definirAlturaCampo(km: number) {
    this.alturaCampoKm = Math.max(0, km);
    this.reconstruirCampo();
    this.construirAgulha();
  }

  /** A régua vertical, ancorada aos mesmos estratos da parede. */
  definirRegua(on: boolean) {
    this.reguaLigada = on;
    if (this.regua) this.regua.visible = on;
  }
  definirMostrarCampo(on: boolean) {
    this.mostrarCampo = on;
    if (this.campoMesh) this.campoMesh.visible = on;
  }
  definirMostrarParedes(on: boolean) {
    this.mostrarParedes = on;
    if (this.paredes) this.paredes.visible = on;
  }
  definirOpacidadeCampo(o: number) {
    this.matCampo.uniforms.uOpacidade.value = Math.max(0.1, Math.min(1, o));
  }

  /** Curvas de nível sobre o terreno, no intervalo dos estratos da parede. */
  definirCurvas(on: boolean) {
    this.curvas = on;
    this.matTerreno.uniforms.uCurvas.value = on ? 1 : 0;
  }

  /**
   * Afina a equidistância em torno do valor automático.
   *
   * Cartografia chama de equidistância, e ela é uma ESCOLHA: 1.000 m para um
   * país, 5 m para um município. O automático acerta a ordem de grandeza; quem
   * está lendo uma encosta específica quer mais fino, e quem está olhando a
   * forma geral quer mais grosso.
   */
  definirMultiploCurvas(m: number) {
    this.multiploCurvas = Math.max(0.125, Math.min(8, m));
    this.aplicarEstilo();
  }

  /**
   * Rampa esticada para a faixa do recorte, ou a absoluta do atlas.
   *
   * Vale a pena poder desligar: a absoluta é a única em que a mesma cor
   * significa a mesma altitude em blocos diferentes. Quem estiver comparando
   * dois lugares precisa dela; quem estiver lendo um lugar quer a adaptada.
   */
  definirRampaAdaptativa(on: boolean) {
    this.adaptarRampa = on;
    this.aplicarEstilo();
  }

  /** Cor em faixas discretas de altitude, alinhadas às curvas de nível. */
  definirFaixas(on: boolean) {
    this.faixas = on;
    this.aplicarEstilo();
  }

  /**
   * A cor cobre a faixa dos percentis, ou a do mínimo ao máximo.
   *
   * Desligado, os extremos voltam a ter cor exata — útil quando o extremo é
   * justamente o que se quer medir. Ligado, é o terreno do meio que rende.
   */
  definirPercentis(on: boolean) {
    this.percentis = on;
    this.aplicarEstilo();
  }

  /** A lâmina d'água no zero. Só aparece se houver profundidade no recorte. */
  definirAgua(on: boolean) {
    if (this.agua) this.agua.visible = on;
    this.aguaLigada = on;
  }

  /**
   * O piso de profundidade para uma célula contar como mar.
   *
   * Zero é o valor "cru" e produz alagamento falso em qualquer costa baixa —
   * o SRTM não distingue −1 m de +1 m. Subir o limiar recolhe a água para onde
   * ela é inequívoca; baixá-lo revela lâmina rasa às custas de ruído.
   */
  definirLimiarMar(m: number) {
    this.limiarMarM = Math.max(0, Math.min(30, m));
    this.reconstruir();
  }

  /**
   * Normaliza o campo pela faixa DO RECORTE.
   *
   * Desligado, a superfície volta a usar a escala mundial — o que a torna
   * comparável entre blocos e, na maioria dos recortes, plana.
   */
  definirCampoLocal(on: boolean) {
    this.campoLocal = on;
    this.reconstruirCampo();
  }

  get estado(): EstadoBloco {
    const r = this.relevo;
    const t = r ? tamanhoKm(r.caixa) : { largura: 0, altura: 0 };
    const p = this.rampa;
    return {
      minimoM: r?.minimo ?? null,
      maximoM: r?.maximo ?? null,
      larguraKm: t.largura,
      alturaKm: t.altura,
      estratoM: this.estratoM,
      // A faixa que a rampa cobre SAI para a tela. Com a rampa adaptativa a cor
      // deixa de ser comparável entre blocos, e isso não pode ficar implícito.
      rampaDe: p.length ? p[0][0] : null,
      rampaAte: p.length ? p[p.length - 1][0] : null,
      percentis: this.percentis,
      /** quanto do recorte satura fora da faixa de cor, em pontos percentuais */
      saturadoPct: this.percentis ? 4 : 0,
      /** aplicações de estilo sem reconstrução — a meta da E5.3 */
      estiloAplicado: this.estiloAplicado,
      /** trocas de exagero sem reconstrução — a meta da E5.2 */
      exageroAplicado: this.exageroAplicado,
      rampaAdaptativa: this.adaptarRampa,
      curvas: this.curvas,
      faixas: this.faixas,
      /** metros por faixa de cor — pode ser múltiplo do estrato, se couber mal */
      passoFaixaM: this.passoFaixaM,
      niveis: this.passoFaixaM > 0 && r
        ? Math.round(((r.maximo ?? 0) - (r.minimo ?? 0)) / this.passoFaixaM)
        : 0,
      campoLocal: this.campoLocal,
      campoDe: this.faixaCampo?.lo ?? null,
      campoAte: this.faixaCampo?.hi ?? null,
      // `temAgua` é sobre a GEOGRAFIA, não sobre o interruptor: diz se há
      // profundidade no recorte. O painel usa isto para não oferecer um
      // controle de água num bloco que não tem mar nenhum.
      temAgua: (r?.minimo ?? 0) < 0,
      limiarMarM: this.limiarMarM,
    };
  }

  // ------------------------------------------------------------------ limpeza

  private limparMalhas() {
    for (const o of [this.terreno, this.paredes, this.campoMesh, this.agua]) {
      if (!o) continue;
      this.grupo.remove(o);
      if(!this.activeGPU||o===this.campoMesh)o.geometry.dispose();
    }
    this.terreno = null; this.paredes = null; this.campoMesh = null;
    this.agua = null;
    this.activeGPU?.release();this.activeGPU=null;
    if (this.regua) {
      for (const f of this.regua.children) {
        const m = f as THREE.Line;
        m.geometry?.dispose?.();
        (m.material as THREE.Material)?.dispose?.();
      }
      this.grupo.remove(this.regua);
      this.regua = null;
    }
    if (this.agulha) {
      for (const f of this.agulha.children) {
        const m = f as THREE.Mesh | THREE.Line;
        m.geometry?.dispose?.();
        (m.material as THREE.Material)?.dispose?.();
      }
      this.grupo.remove(this.agulha);
      this.agulha = null;
    }
  }

  dispose() {
    this.definirAnalise(null);
    this.geometryOperation.cancel();
    this.stopObserving?.();
    this.gpuTimer?.dispose();
    this.descartada = true;
    this.baixaDaSuperficie?.();
    cancelAnimationFrame(this.raf);
    this.limparMalhas();
    this.releaseRelief?.();this.releaseRelief=undefined;
    this.relevo=null;this.campo=null;
    this.renderer.domElement.removeEventListener('webglcontextrestored',this.restoreManagedResources);
    this.matTerreno.dispose();
    this.matParede.dispose();
    this.matCampo.dispose();
    this.matAgua.dispose();
    if(this.releaseTexture)this.releaseTexture();else this.texRampa.dispose();
    this.controles.dispose();
    // O RENDERIZADOR NÃO É DESCARTADO, e é isso que conserta o defeito.
    //
    // Geometria, material e cena são baratos de criar e destruir. Um contexto
    // WebGL não é: é recurso do sistema, contado pelo navegador, e devolvê-lo
    // não é síncrono. Abrir e fechar o painel meia dúzia de vezes criava
    // contextos mais rápido do que o navegador os recolhia.
    devolverRenderizador(this);
  }

  // A NOTA QUE EXPLICA POR QUE `forceContextLoss` SAIU DAQUI.
  //
  // Havia aqui um `forceContextLoss()` + `dispose()` no renderer, com a
  // observação — correta — de que `dispose()` sozinho não devolve o contexto ao
  // navegador: ele só é recolhido quando o coletor de lixo chega no canvas.
  //
  // O que a nota não percebia é que `forceContextLoss` também não devolve na
  // hora. Ele marca o contexto como perdido; a devolução continua dependendo
  // do coletor. Com o painel abrindo e fechando — e o modo estrito do React
  // montando duas vezes por montagem — os contextos ainda se acumulavam, e o
  // sintoma mudou de "o painel não abre" para
  //
  //     Cannot read properties of null (reading 'precision')
  //
  // que é o three lendo capacidades de um contexto que o navegador recusou
  // criar. O conserto anterior atacou a velocidade do vazamento; este ataca a
  // existência dele.
}
