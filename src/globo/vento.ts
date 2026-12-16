// src/globo/vento.ts
// -----------------------------------------------------------------------------
// O PESO DE CADA PARTÍCULA, E O COMPRIMENTO DO RASTRO
// -----------------------------------------------------------------------------
// O campo de vento desenhava todas as partículas com o mesmo peso. Uma brisa de
// 2 m/s sobre a Amazônia recebia a mesma opacidade que a corrente de jato a
// 60 m/s, e a diferença ficava só na cor. O resultado é um tapete uniforme onde
// as estruturas que importam — jato, ciclone, convergência — não se destacam do
// fundo, porque tudo tem o mesmo brilho.
//
// A opacidade por velocidade resolve isso sem inventar nada: velocidade é dado
// medido, e usá-la para decidir quanto uma partícula pesa na imagem é a mesma
// escolha que usar cor. O vento fraco continua desenhado, só que discreto; o
// forte fica evidente à distância.
//
// POR QUE NÃO BLENDING ADITIVO
//
// Seria o caminho óbvio para "mais vivo", e é o errado aqui. Aditivo soma a
// cor da partícula ao que já está no quadro: sobre o lado NOTURNO do planeta,
// que é quase preto, os rastros ganham brilho; sobre o lado DIURNO da textura
// Blue Marble, que tem nuvens e deserto perto do branco, a soma satura e o
// rastro DESAPARECE justo onde o fundo é mais claro. Trocaríamos legibilidade
// em metade do planeta por brilho na outra metade.
// -----------------------------------------------------------------------------

/**
 * Quanto uma partícula pesa na imagem, de 0 a 1, pela velocidade normalizada.
 *
 * O piso de 0,35 é deliberado: zero apagaria as regiões calmas, e uma região
 * calma é uma informação — a zona de convergência intertropical, o olho de um
 * ciclone e a sombra de vento de uma cordilheira são todos ausência de vento, e
 * some se o desenho decidir que vento fraco não merece pixel.
 */
export const PESO_MINIMO = 0.35;

const suave = (a: number, b: number, x: number) => {
  const t = Math.max(0, Math.min(1, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

export function pesoPorVelocidade(vNormalizada: number): number {
  return PESO_MINIMO + (1 - PESO_MINIMO) * suave(0.05, 0.55, vNormalizada);
}

// -----------------------------------------------------------------------------
// ATE ONDE O CAMPO AINDA TEM O QUE DIZER
// -----------------------------------------------------------------------------
// O rastro continuava com a mesma forca em qualquer zoom. A 10 m/px, sobre a
// imagem Sentinel-2, ele desenhava riscos com detalhe que o dado nao tem: o
// GFS entrega 0,25 grau, ou seja ~27 km de celula. Tudo abaixo disso e a
// interpolacao inventando, e inventando POR CIMA da unica camada do aplicativo
// que de fato enxerga 10 m.
//
// O limite nao e de gosto, e de amostragem. Uma estrutura precisa de DUAS
// celulas para existir (Nyquist): com menos de duas celulas atravessando a
// tela inteira, o que se ve e um gradiente de uma interpolacao so -- zero
// informacao. E para ler um CAMPO, e nao uma seta, e preciso algumas
// estruturas: oito celulas dao quatro, o minimo em que ainda se reconhece um
// padrao. Entre esses dois pontos o vento se apaga.
//
// Para o GFS 0,25 grau isso cai em 2,0 grau de vista (comeca a apagar) e
// 0,5 grau (apagado). Medido com calotaVisivel a fov 50 e aspecto 16/10: sao
// as altitudes 0,0213 e 0,0054 do globe.gl. Ver test/vento-janela.mjs.
//
// Isto NAO e o conserto do retangulo azul da captura de 23/09/2026: aquilo
// acontecia a 0,35 raio, onde a vista tem 37 graus e 150 celulas de grade --
// o campo ali ainda tem tudo a dizer, quem estava errada era a resolucao da
// textura de rastro. Ver janelaDaCalota em src/projecao.ts.

/** Estruturas por celula de grade abaixo das quais nao ha o que mostrar. */
export const CELULAS_MINIMAS = 2;
/** E acima das quais o campo aparece inteiro. */
export const CELULAS_CHEIAS = 8;

/**
 * Quanto do vento sobrevive a este zoom, de 0 a 1.
 *
 * `nx` e a largura da grade recebida -- LIDA do campo, nao suposta: quando o
 * servidor cai para o recuo de 3 graus a grade tem 120 colunas, e o limite
 * precisa subir junto.
 */
export function fatorDeResolucao(larguraGraus: number, nx: number): number {
  if (!(nx > 0) || !(larguraGraus > 0)) return 1;
  const celulas = larguraGraus / (360 / nx);
  return suave(CELULAS_MINIMAS, CELULAS_CHEIAS, celulas);
}

/**
 * Quantos quadros um rastro sobrevive, dado o fator de decaimento por quadro.
 *
 * O rastro é uma textura que é multiplicada por `fade` a cada quadro. Depois de
 * n quadros, o que restou é fade^n. Tomando 1% como o limite do que ainda se vê
 * sobre o fundo, o comprimento é log(0,01) / log(fade).
 *
 * A conta importa porque a intuição erra feio nessa faixa: 0,985 dá ~305
 * quadros e 0,992 dá ~573 — quase o dobro, para uma diferença de sete
 * milésimos que ninguém adivinha olhando o número.
 */
export const LIMIAR_VISIVEL = 0.01;

export function quadrosDeRastro(fade: number, limiar = LIMIAR_VISIVEL): number {
  if (!(fade > 0) || fade >= 1) return Infinity;
  return Math.log(limiar) / Math.log(fade);
}

/** Decaimento que produz um rastro do comprimento pedido, em quadros. */
export function fadeParaQuadros(quadros: number, limiar = LIMIAR_VISIVEL): number {
  if (!(quadros > 0)) return 0;
  return Math.pow(limiar, 1 / quadros);
}
