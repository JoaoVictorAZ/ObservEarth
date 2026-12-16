// src/bloco/analise.ts
// -----------------------------------------------------------------------------
// DECLIVIDADE, ORIENTAÇÃO E SOMBREAMENTO NO RECORTE 3D PADRÃO.
// -----------------------------------------------------------------------------
// A E7 fez as camadas de análise, mas só no caminho por tiles, que abre com um
// parâmetro na URL. Quem usa o aplicativo nunca as viu. Este módulo leva a
// mesma conta (Horn 1981, `terrain/analysis/derivadas.ts`) para a grade do
// bloco padrão.
//
// A análise é feita NA GRADE DO RECORTE, e isso é declarado: a grade é uma
// reamostragem bilinear do DEM, com o espaçamento que aparece no painel como
// "Amostra". Mais fina que a fonte, ela não inventa detalhe -- a declividade
// sai suave; mais grossa, ela sai menor do que a do terreno real. As duas
// frases vão para a tela.
//
// A grade do bloco é GEOGRÁFICA (passo constante em graus), e não Mercator.
// `derivadas` tem um modo para isso: o chão sai de Δλ·R·cos(φ) e Δφ·R, linha a
// linha.
// -----------------------------------------------------------------------------

import { derivadas, type Derivadas, type EntradaDeDerivadas } from '../terrain/analysis/derivadas.ts';
import { codificarBloco, CLASSES_DE_RELEVO, classeDeDeclividade } from '../terrain/analysis/atlas.ts';
import type { RelevoPronto } from './relevoCalculo.ts';

export interface ResumoDoBloco {
  celulas: number;
  comResultado: number;
  /** células com resultado e orientação indefinida (declive exatamente zero) */
  planas: number;
  declividadeMedia: number | null;
  declividadeP50: number | null;
  declividadeP90: number | null;
  declividadeMaxima: number | null;
  /** fração da ÁREA em cada classe de relevo da EMBRAPA, na ordem de CLASSES_DE_RELEVO */
  fracaoPorClasse: number[];
  resolucaoDosQuantis: number;
}

export interface AnaliseDoBloco {
  nx: number;
  ny: number;
  /** RG8, linha 0 = norte, pronto para a textura */
  dados: Uint8Array;
  resumo: ResumoDoBloco;
  declaracao: { algoritmo: string; resolucaoM: number; nivelDaFonte: number; ressalvas: string[] };
}

/** A grade do recorte como entrada de Horn, com uma fileira de halo que é a própria borda. */
export function entradaDoBloco(r: RelevoPronto): EntradaDeDerivadas {
  const { nx, ny } = r.campo;
  const c = r.caixa;
  const alturas = r.campo.valores instanceof Float32Array ? r.campo.valores : Float32Array.from(r.campo.valores as ArrayLike<number>);
  const valido = r.campo.valido ?? new Uint8Array(nx * ny).fill(1);
  return {
    largura: nx, altura: ny, halo: 1, alturas, valido,
    passoX: 1, passoY: 1, norteY: 0,
    geografica: {
      dLngGraus: (c.lngLeste - c.lngOeste) / (nx - 1),
      dLatGraus: (c.latNorte - c.latSul) / (ny - 1),
      latNorte: c.latNorte,
    },
  };
}

const CLASSES_HIST = 900, LARGURA = 90 / CLASSES_HIST;

/**
 * Do resultado de Horn (interior) para a grade inteira do bloco.
 *
 * A borda do recorte fica SEM RESULTADO: a janela 3x3 de uma célula de borda
 * precisaria de uma fileira de fora do recorte, que não foi baixada. Repetir a
 * borda inventaria declividade zero numa moldura inteira.
 */
export function completarAnalise(r: RelevoPronto, d: Derivadas): AnaliseDoBloco {
  const { nx, ny } = r.campo;
  const n = nx * ny;
  const decl = new Float32Array(n), orient = new Float32Array(n).fill(NaN), valido = new Uint8Array(n);
  for (let j = 0; j < d.altura; j++) for (let i = 0; i < d.largura; i++) {
    const a = j * d.largura + i, b = (j + 1) * nx + (i + 1);
    decl[b] = d.declividadeGraus[a]; orient[b] = d.orientacaoGraus[a]; valido[b] = d.valido[a];
  }
  const dados = new Uint8Array(n * 2);
  codificarBloco(decl, orient, valido, dados);

  // RESUMO PONDERADO POR ÁREA. Numa grade de passo constante em graus, a célula
  // encolhe com cos(lat); num recorte de 500 km no sentido norte-sul isso já
  // pesa. Quantis por histograma de 0,1°, declarado.
  const c = r.caixa, dLat = (c.latNorte - c.latSul) / (ny - 1);
  const hist = new Float64Array(CLASSES_HIST + 1), porClasse = new Float64Array(CLASSES_DE_RELEVO.length);
  let soma = 0, somaDecl = 0, max = -Infinity, com = 0, planas = 0;
  for (let j = 0; j < ny; j++) {
    const peso = Math.cos((c.latNorte - dLat * j) * Math.PI / 180);
    for (let i = 0; i < nx; i++) {
      const k = j * nx + i;
      if (!valido[k]) continue;
      com++;
      if (Number.isNaN(orient[k])) planas++;
      const g = decl[k];
      soma += peso; somaDecl += peso * g; if (g > max) max = g;
      hist[Math.min(CLASSES_HIST, Math.floor(g / LARGURA))] += peso;
      porClasse[classeDeDeclividade(g)] += peso;
    }
  }
  const quantil = (q: number) => {
    if (!soma) return null;
    let acc = 0;
    for (let b = 0; b <= CLASSES_HIST; b++) { acc += hist[b]; if (acc >= q * soma) return (b + 0.5) * LARGURA; }
    return 90;
  };

  const resolucaoM = r.resolucaoM;
  const ressalvas = [
    `Calculada na grade deste recorte (~${Math.round(resolucaoM)} m por célula), reamostrada do relevo de nível ${r.nivel}.`,
    'Em outra resolução o mesmo terreno dá outra declividade: grade mais grossa suaviza as encostas.',
    'A borda do recorte fica sem resultado: a conta precisa de um vizinho de cada lado.',
  ];
  return {
    nx, ny, dados,
    resumo: {
      celulas: n, comResultado: com, planas,
      declividadeMedia: soma ? somaDecl / soma : null,
      declividadeP50: quantil(0.5), declividadeP90: quantil(0.9),
      declividadeMaxima: com ? max : null,
      fracaoPorClasse: [...porClasse].map(x => soma ? x / soma : 0),
      resolucaoDosQuantis: LARGURA,
    },
    declaracao: { algoritmo: 'Horn (1981)', resolucaoM, nivelDaFonte: r.nivel, ressalvas },
  };
}

/** Tudo de uma vez, na linha principal. O store usa o worker quando existe. */
export function analisarBloco(r: RelevoPronto): AnaliseDoBloco {
  return completarAnalise(r, derivadas(entradaDoBloco(r)));
}
