// src/globo/janelaVento.ts
// -----------------------------------------------------------------------------
// QUANDO A SIMULAÇÃO DE VENTO DEVE SEGUIR A CÂMERA — E QUANDO NÃO DEVE.
// -----------------------------------------------------------------------------
// A janela de simulação nasceu para consertar o retângulo azul do zoom próximo:
// com o rastro cobrindo o mundo inteiro numa textura fixa, aproximar magnifica
// os texels até virarem blocos. Recortar a simulação na área visível devolve
// resolução onde ela está sendo olhada.
//
// Funcionou, e quebrou outra coisa. Na captura de 23/09/2026, a globo-escala,
// METADE DO PLANETA FICOU SEM VENTO — e girando o globo a metade vazia
// acompanhava. Duas falhas empilhadas, e vale separar porque os consertos são
// diferentes:
//
//   1. O CRITÉRIO DE TROCA era herdado do mapa plano: "mudou 25% de escala ou
//      35% de deslocamento". No plano isso é razoável, porque a janela e a
//      vista são o mesmo retângulo. Numa esfera, girar alguns graus muda QUAL
//      METADE se vê muito mais do que muda os números da janela. Com a janela
//      de 168° e o limiar em 35% dela, dava para girar 59° antes de ela se
//      mover — e tudo que saísse dela era descartado pelo fragmento.
//
//   2. A JANELA NÃO GANHAVA NADA ali. A globo-escala o rastro do mundo inteiro
//      já entrega mais texels do que a tela tem pixels sobre o disco; recortar
//      não aumenta resolução nenhuma e ainda cobra um apagamento de rastro a
//      cada giro. O preço sem o benefício.
//
// Daí as duas regras deste arquivo, e nenhuma delas é um limiar de gosto:
//
//   • A janela só existe enquanto o rastro do mundo inteiro estiver sendo
//     ESTICADO sobre a área visível. É uma comparação entre texels e pixels,
//     medida com os números do quadro — não uma altitude cravada.
//   • Enquanto ela existe, tem que CONTER a calota visível. Isso não é
//     heurística: é a condição de o vento aparecer inteiro. Trocar quando
//     deixa de conter é a única regra que não tem como falhar em silêncio.
// -----------------------------------------------------------------------------

import { janelaDaCalota, type Janela } from '../projecao.ts';
import type { JanelaVista } from '../calota.ts';

export const MUNDO_INTEIRO: Janela = Object.freeze({ x: 0, y: 0, w: 1, h: 1 });

/**
 * FOLGA MÍNIMA PARA A JANELA VALER A PENA.
 *
 * Trocar de janela APAGA o rastro acumulado. A folga é o que separa uma troca
 * da seguinte: com folga F a câmera gira (F−1)/2 larguras de vista antes de a
 * calota encostar na borda. Com F = 2 isso é meia vista — o mínimo em que
 * arrastar o globo não vira uma sequência de limpezas.
 *
 * ⟨A CONFIRMAR EM CAPTURA⟩ meia vista é o argumento, não a medição. O que está
 * medido é tudo o resto deste arquivo; este número merece uma captura de
 * arrasto contínuo, como a que revelou o defeito de 23/09.
 */
export const FOLGA_MINIMA = 2;

/**
 * A FOLGA QUE OS TEXELS PAGAM.
 *
 * Esta era a peça que faltava, e ela sai de uma conta em vez de um valor
 * escolhido. Dentro de uma janela de largura `w` (fração do mundo), o rastro
 * espalha os mesmos `trailW` texels sobre `w` do planeta, então sobre a área
 * visível ele entrega `trailW / folga` texels — e o esticamento resultante é
 * `pixels do planeta / (trailW / folga)`.
 *
 * Igualando a UM texel por pixel, que é o ponto em que o borrão some:
 *
 *     folga = trailW / pixelsDoPlaneta
 *
 * Tudo que sobra de textura depois de cobrir a tela vira SILÊNCIO: janela mais
 * larga, menos trocas, menos rastro apagado. Gastar esse excedente em nitidez
 * acima de um texel por pixel seria pagar em piscadas por uma diferença que a
 * tela não consegue mostrar.
 *
 * O resultado quase não depende do zoom — com o planeta preenchendo o canvas,
 * `pixelsDoPlaneta` é constante — e depende MUITO do degrau de qualidade, que
 * é exatamente quem controla `trailW`.
 */
export function folgaDisponivel(q: QuadroDaVista): number {
  return q.trailW / pixelsDoPlaneta(q);
}

export interface QuadroDaVista {
  /** largura angular da calota visível, em graus */
  larguraGraus: number;
  /** altitude da câmera em raios terrestres (globe.gl) */
  altitude: number;
  /** meia-abertura vertical da câmera, em graus */
  fovGraus: number;
  /** altura do canvas em pixels CSS */
  alturaPx: number;
  /** densidade de pixels do renderizador */
  dpr: number;
  /** largura da textura de rastro, em texels — muda com o degrau de qualidade */
  trailW: number;
  /**
   * A posição das partículas está em float de 32 bits?
   *
   * Sem `EXT_color_buffer_float` ela cai para half-float, que tem 10 bits de
   * mantissa — e o passo de um quadro fica abaixo do menor valor
   * representável. A janela PIORA isso: ela multiplica o passo pela própria
   * largura, e a 0,1 raio o deslocamento fica onze vezes abaixo do
   * representável. O campo congela e o que resta na tela é o reticulado das
   * partículas paradas.
   *
   * Então nessas máquinas não há janela. Perde-se nitidez no zoom próximo e
   * ganha-se um campo que se move, que é a informação inteira.
   */
  posicaoEmFloat?: boolean;
  /**
   * A superfície aceita janela? Padrão sim.
   *
   * O globo passa NÃO. Ver `JANELA_NO_GLOBO` em `globe.ts`: a janela de
   * simulação produziu quatro regressões visuais distintas na esfera, e
   * nenhuma delas aparece no mapa plano, onde a mesma janela funciona.
   */
  permitirJanela?: boolean;
}

/**
 * Quantos pixels de dispositivo o planeta ocupa na vertical.
 *
 * O disco do globo subtende 2·asin(1/d) a partir da câmera. Enquanto isso cabe
 * no campo de visão, é essa fração da tela que ele ocupa; quando passa, o
 * planeta transborda e quem limita é o canvas.
 *
 * É o número que faltava na primeira tentativa: ela comparou os texels com a
 * largura do CANVAS, como se o planeta ocupasse a tela inteira. A globo-escala
 * ele ocupa bem menos, e a conta dava magnificação onde não havia.
 */
export function pixelsDoPlaneta(q: QuadroDaVista): number {
  const d = 1 + Math.max(0.001, q.altitude);
  const discoGraus = 2 * Math.asin(Math.min(1, 1 / d)) * 180 / Math.PI;
  const fracao = Math.min(1, discoGraus / Math.max(1e-6, q.fovGraus));
  return Math.max(1, q.alturaPx * fracao * Math.max(0.1, q.dpr));
}

/**
 * Quantos pixels cada texel do rastro do MUNDO INTEIRO cobre na tela.
 *
 * Acima de 1 o rastro está sendo esticado — é o caso em que recortar a
 * simulação devolve nitidez. Abaixo de 1 ele está sendo reduzido, e recortar
 * não acrescenta nada que o olho veja.
 */
export function magnificacaoDoRastro(q: QuadroDaVista): number {
  const texeis = Math.max(1e-6, q.trailW * (q.larguraGraus / 360));
  return pixelsDoPlaneta(q) / texeis;
}

/**
 * A janela de simulação para este quadro, ou o mundo inteiro.
 *
 * `atual` é a janela em vigor: se ela ainda contém a calota, ela é devolvida
 * inalterada — e devolver a MESMA referência é o sinal de "não troque nada",
 * que é o que evita o apagamento de rastro.
 */
export function janelaDeSimulacao(
  vista: JanelaVista, q: QuadroDaVista, atual: Janela,
): Janela {
  // DUAS CONDIÇÕES, e as duas precisam valer.
  //
  //   o rastro do mundo está esticado  -> há o que ganhar recortando;
  //   sobram texels para comprar folga -> dá para recortar sem piscar.
  //
  // A primeira falha a globo-escala, que é o defeito de 23/09: lá o rastro do
  // mundo inteiro já entrega mais texels do que a tela tem pixels, e recortar
  // cobrava um apagamento por giro para não melhorar nada.
  const folga = folgaDisponivel(q);
  if (q.permitirJanela === false || q.posicaoEmFloat === false
      || magnificacaoDoRastro(q) <= 1 || folga < FOLGA_MINIMA) {
    return ehMundo(atual) ? atual : MUNDO_INTEIRO;
  }
  if (!ehMundo(atual) && contemCalota(atual, vista)) return atual;

  const nova = janelaDaCalota(
    vista.latSul, vista.latNorte,
    (vista.lngOeste + vista.lngLeste) / 2, vista.larguraGraus,
    folga,
  );
  // Recortar 90% do mundo não é recortar: a contabilidade da volta em x passa a
  // valer mais que o ganho. Melhor declarar mundo e não trocar nunca mais.
  return nova.w >= 0.9 || nova.h >= 0.9 ? MUNDO_INTEIRO : nova;
}

export const ehMundo = (j: Janela) => j.w >= 0.999 && j.h >= 0.999;

/**
 * A janela contém a calota visível inteira?
 *
 * É a condição de correção da E6-em-diante para esta camada: o que fica fora da
 * janela é descartado pelo fragmento, então calota fora da janela é vento que
 * some. O teste do centro deslocado — o antigo `mudouBastante` — respondia
 * outra pergunta: "a janela está muito fora de centro?". Uma janela pode estar
 * perfeitamente centrada e ainda não conter a calota, e foi o que aconteceu.
 *
 * A comparação em longitude é feita com a volta do mundo: a distância do oeste
 * da calota até o oeste da janela, andando para LESTE, mais a largura da
 * calota, tem que caber na largura da janela.
 */
export function contemCalota(j: Janela, vista: JanelaVista): boolean {
  if (ehMundo(j)) return true;

  // Latitude: a janela é medida de norte para sul em UV (y cresce para o sul).
  const yNorte = (90 - vista.latNorte) / 180;
  const ySul = (90 - vista.latSul) / 180;
  if (yNorte < j.y - 1e-9 || ySul > j.y + j.h + 1e-9) return false;

  if (j.w >= 0.999) return true;
  const oesteCalota = (((vista.lngOeste + 180) / 360) % 1 + 1) % 1;
  const desde = ((oesteCalota - j.x) % 1 + 1) % 1;
  return desde + Math.min(1, vista.larguraGraus / 360) <= j.w + 1e-9;
}
