// src/bloco/estilo.ts
// -----------------------------------------------------------------------------
// O ESTILO DO BLOCO, SEPARADO DA GEOMETRIA.
// -----------------------------------------------------------------------------
// Cor, faixas de altitude e intervalo de curvas não mexem num único vértice.
// Eles decidem o que os shaders fazem com a altitude que já está na GPU.
//
// Estavam misturados ao caminho de construção: trocar a rampa de absoluta para
// adaptada disparava um turno completo de worker — decode, reamostragem,
// estatística, malha, upload — para produzir exatamente a mesma geometria com
// outra textura de 256 texels. É o que a E5.3 do guia de migração chama de
// "zero recriações de buffers de terreno para uma alteração exclusivamente de
// cor ou estilo".
//
// Aqui só há aritmética. Nenhum import de Three.js, DOM ou GPU — o que também
// permite testar a regra sem navegador, e foi o que tirou `test/bloco-rampa.mjs`
// da dependência do módulo de cena inteiro.
// -----------------------------------------------------------------------------

import { corDaRampa, sRGBparaLinear, type Parada } from "../malha/rampa.ts";

/**
 * RAMPA HIPSOMÉTRICA — a convenção cartográfica, não uma paleta inventada.
 *
 * Azul de profundidade abaixo do zero, verde de planície logo acima, ocre de
 * planalto, marrom de montanha, branco de neve permanente. É a mesma leitura
 * de qualquer atlas físico, e por isso não precisa de legenda para funcionar.
 *
 * O salto no zero é DELIBERADO e brusco: −1 m e +1 m são lados opostos da
 * linha d'água, e suavizar ali apagaria a costa, que é a feição mais
 * importante de um bloco costeiro.
 */
export const HIPSO: Parada[] = [
  [-8000, [8, 20, 48]],
  [-3000, [16, 46, 92]],
  [-600, [30, 84, 140]],
  [-60, [70, 132, 180]],
  [-1, [140, 190, 214]],
  [0, [92, 138, 84]],
  [200, [126, 158, 88]],
  [700, [186, 176, 98]],
  [1600, [166, 130, 78]],
  [2800, [140, 106, 84]],
  [4200, [186, 178, 172]],
  [6000, [246, 248, 250]],
];

/** As duas metades da rampa, separadas no zero — ver `rampaDoRecorte`. */
const MAR = HIPSO.filter(([v]) => v < 0);
const TERRA = HIPSO.filter(([v]) => v >= 0);

/**
 * A RAMPA ESTICADA PARA O RECORTE, E POR QUE ISSO NÃO É TRAPAÇA.
 *
 * `HIPSO` é absoluta: de −8.000 a +6.000 m, como um atlas. Tem a virtude de
 * ser comparável entre lugares, e um defeito que aparece assim que o recorte é
 * estreito. Num bloco de 500 km a 13,6°S / 175,7°L, as altitudes vão de −4.695
 * a 165 m e quase tudo fica entre −4.000 e −4.700 — faixa em que a rampa
 * absoluta interpola entre dois azuis quase idênticos e quase pretos.
 *
 * Esticada, o zero continua no zero: a metade submarina é reescalada dentro de
 * [mínimo, 0] e a emersa dentro de [0, máximo], **cada uma por conta própria**.
 * Esticar as duas juntas moveria a linha d'água para o meio da faixa, e um
 * bloco sem terra exposta ganharia verde de planície no ponto mais raso —
 * inventando uma costa.
 *
 * O preço é declarado na tela: a cor deixa de ser comparável ENTRE blocos.
 */
export function rampaDoRecorte(minimoM: number, maximoM: number): Parada[] {
  const lo = Number.isFinite(minimoM) ? minimoM : -8000;
  const hi = Number.isFinite(maximoM) ? maximoM : 6000;
  if (!(hi > lo)) return HIPSO;

  /**
   * Espalha as CORES uniformemente, e não em proporção às posições originais.
   *
   * As paradas de `MAR` estão concentradas perto do zero — −8000, −3000, −600,
   * −60, −1 — porque num atlas a plataforma continental merece mais cores que
   * a planície abissal. Reescalar as posições preserva essa concentração: num
   * bloco de −4.695 a 0, a parada de −3000 cai em −1.761 e os dois azuis mais
   * escuros continuam cobrindo 63% da faixa. Foi a primeira tentativa, e não
   * resolveu nada.
   */
  const espalhar = (orig: Parada[], b0: number, b1: number): Parada[] => {
    if (!(b1 > b0) || orig.length === 0) return [];
    if (orig.length === 1) return [[b0, orig[0][1]] as Parada];
    return orig.map(([, c], i) =>
      [b0 + (i / (orig.length - 1)) * (b1 - b0), c] as Parada);
  };

  const saida: Parada[] = [];
  if (lo < 0) saida.push(...espalhar(MAR, lo, Math.min(0, hi)));
  if (hi > 0) saida.push(...espalhar(TERRA, Math.max(0, lo), hi));
  return saida.length >= 2 ? saida : HIPSO;
}

/** O que o recorte tem de estatística, para o estilo decidir. */
export interface EstatisticaDoRecorte {
  minimo: number | null;
  maximo: number | null;
  p2: number | null;
  p98: number | null;
}

export interface OpcoesDeEstilo {
  /** usar p2–p98 em vez de mínimo–máximo */
  percentis: boolean;
  /** esticar a rampa para a faixa do recorte */
  adaptativa: boolean;
  /** cor em faixas discretas de altitude */
  faixas: boolean;
  /** multiplicador da equidistância automática */
  multiploCurvas: number;
}

export interface EstiloDoBloco {
  rampa: Parada[];
  /** a faixa que a textura da rampa cobre, em metros */
  lo: number;
  hi: number;
  /** intervalo das curvas de nível e dos estratos da parede, em metros */
  estratoM: number;
  /** metros por faixa de cor; 0 = rampa contínua */
  passoFaixaM: number;
}

export const TEXELS_DA_RAMPA = 256;

/**
 * Intervalos REDONDOS, na sequência que qualquer carta topográfica usa.
 *
 * A escada existe porque uma equidistância tem que ser somável de cabeça:
 * contar de 250 em 250 é trivial, de 267 em 267 é inútil. Os valores são os
 * múltiplos de 1, 2 e 5 em cada década, que é a mesma regra de um eixo de
 * gráfico bem feito.
 */
const ESCADA = [1, 2, 5, 10, 20, 25, 50, 100, 200, 250, 500, 1000, 2000, 5000];

/** Quantas curvas se quer ver na faixa do terreno. */
const CURVAS_ALVO = 12;

/**
 * A EQUIDISTÂNCIA ESCOLHIDA PELA CONTAGEM, e não por limiares fixos.
 *
 * `estratoPara` decide por faixas de amplitude — acima de 4.000 usa 1.000,
 * acima de 1.200 usa 500 — e isso produz saltos ruins perto das fronteiras.
 * Sobre os 3.000 m em que o terreno do Rio vive, ela escolhe 500 e entrega
 * **seis curvas**, enquanto as faixas de cor do mesmo recorte se ajustam para
 * caber entre 8 e 24.
 *
 * Era uma incoerência entre duas leituras que o bloco apresenta como sendo a
 * mesma régua. Aqui as duas passam a mirar a mesma contagem.
 */
export function escolherEquidistancia(amplitudeM: number): number {
  if (!Number.isFinite(amplitudeM) || amplitudeM <= 0) return ESCADA[0];
  let melhor = ESCADA[0], erro = Infinity;
  for (const passo of ESCADA) {
    const n = amplitudeM / passo;
    if (n < 4 || n > 40) continue;          // longe demais para ser escolha
    const d = Math.abs(n - CURVAS_ALVO);
    if (d < erro) { erro = d; melhor = passo; }
  }
  // Amplitude fora do alcance da escada: cai no extremo mais próximo em vez de
  // devolver o primeiro degrau, que daria milhares de curvas num bloco alpino.
  if (erro === Infinity) {
    melhor = amplitudeM / ESCADA[ESCADA.length - 1] > 40
      ? ESCADA[ESCADA.length - 1] : ESCADA[0];
  }
  return melhor;
}

/**
 * Tudo que muda quando alguém mexe em cor, faixas ou equidistância.
 *
 * É aritmética pura sobre quatro números do recorte. Nenhum deles depende de
 * vértice, índice ou buffer — e é por isso que aplicar o resultado não precisa
 * reconstruir geometria nenhuma.
 */
export function calcularEstilo(
  st: EstatisticaDoRecorte, o: OpcoesDeEstilo,
): EstiloDoBloco {
  // A FAIXA DE COR É A DOS PERCENTIS, e não a do mínimo ao máximo.
  //
  // Num recorte de 500 km sobre o Rio, o mínimo é uma fossa a −3.114 m e o
  // máximo é Itatiaia a 2.224, mas a Baixada, a baía e a serra litorânea vivem
  // entre 0 e 800. Com min–max, esses 800 m ficam com 15% da escala de cor — e
  // o relevo sai plano. O que passa dos percentis satura na cor da ponta, que
  // é a leitura certa para um extremo.
  const lo = (o.percentis ? st.p2 : st.minimo) ?? st.minimo ?? -8000;
  const hi = (o.percentis ? st.p98 : st.maximo) ?? st.maximo ?? 6000;

  // O INTERVALO DAS CURVAS SAI DA MESMA FAIXA QUE A COR.
  //
  // Calculado sobre a amplitude total, um recorte do Rio com 5.338 m de
  // amplitude recebia intervalo de 1.000 m — e a terra emersa, de 0 a 800,
  // ficava com UMA curva na área inteira. Parecia que o recurso não
  // funcionava.
  const estratoM = Math.max(1, escolherEquidistancia(hi - lo) * o.multiploCurvas);

  // Teto e PISO de faixas de cor.
  //
  // Acima de ~24 elas ficam mais finas que o sombreado e a hipsometria vira
  // ruído listrado; abaixo de ~8 a cor deixa de medir coisa nenhuma. Nos dois
  // casos o passo anda até caber.
  let passo = estratoM;
  const amp = hi - lo;
  if (amp > 0) {
    while (amp / passo > 24) passo *= 2;
    while (passo > 1 && amp / passo < 8) passo /= 2;
  }

  return {
    rampa: o.adaptativa ? rampaDoRecorte(lo, hi) : HIPSO,
    lo, hi, estratoM,
    passoFaixaM: o.faixas ? passo : 0,
  };
}

/**
 * A rampa como texels LINEARES, prontos para a textura 1D.
 *
 * Guarda LINEAR porque é o espaço em que o shader ilumina; a volta para o
 * espaço de exibição é do chunk `<colorspace_fragment>`. Guardar sRGB aqui
 * repetiria o defeito que escureceu o bloco inteiro.
 *
 * Devolve RGBA, e não RGB: `THREE.RGBFormat` foi removido do three há várias
 * versões, e passá-lo entrega `undefined` como formato — a textura
 * simplesmente não funciona, sem erro, sem aviso, sem cor.
 */
export function texelsDaRampa(
  paradas: Parada[], lo: number, hi: number,
  // `Uint8Array<ArrayBufferLike>` e não `Uint8Array`: o buffer de uma
  // `DataTexture` do three é tipado assim, e o tipo estreito recusaria um
  // `SharedArrayBuffer`. Aqui só se escreve byte a byte, então a distinção não
  // importa — e fechá-la obrigaria o chamador a uma conversão inútil.
  destino: Uint8Array<ArrayBufferLike> = new Uint8Array(TEXELS_DA_RAMPA * 4),
): Uint8Array<ArrayBufferLike> {
  const faixa = hi > lo ? hi - lo : 1;
  for (let i = 0; i < TEXELS_DA_RAMPA; i++) {
    const v = lo + (i / (TEXELS_DA_RAMPA - 1)) * faixa;
    const [r, g, b] = corDaRampa(paradas, v);
    destino[i * 4] = Math.round(sRGBparaLinear(r) * 255);
    destino[i * 4 + 1] = Math.round(sRGBparaLinear(g) * 255);
    destino[i * 4 + 2] = Math.round(sRGBparaLinear(b) * 255);
    destino[i * 4 + 3] = 255;
  }
  return destino;
}
