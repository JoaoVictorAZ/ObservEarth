// src/terrain/analysis/plano.ts
// -----------------------------------------------------------------------------
// A RESOLUÇÃO DA ANÁLISE NÃO É A DO DESENHO. (E7.2)
// -----------------------------------------------------------------------------
// O terreno por tiles escolhe o nível de cada pedaço pela câmera: perto,
// fino; longe, grosso. Para DESENHAR isso é o certo. Para ANALISAR é um
// desastre silencioso, porque declividade depende da resolução -- o mesmo
// morro medido em células de 150 m e de 20 m dá números diferentes, e ambos
// estão corretos para a sua escala.
//
// Se a análise seguisse o nível visual, aproximar a câmera mudaria a
// declividade média do recorte. Ninguém veria o motivo: o número simplesmente
// seria outro. É o que a E7.2 existe para impedir, e a forma de impedir aqui é
// ESTRUTURAL, não disciplinar:
//
//   `planejarAnalise` não recebe câmera. Recebe o recorte, a fonte e um teto
//   de tiles, e nada mais. Não há como o LOD visual influir no resultado,
//   porque ele não chega até aqui.
//
// A escolha do nível é a mais fina cujo recorte cabe no teto. O teto é o
// controle de custo, e é declarado junto com o resultado: quem lê "resolução
// de 153 m" precisa saber que foi o teto que a limitou, e não a fonte.
//
// -----------------------------------------------------------------------------
// O HALO VEM DOS VIZINHOS DE VERDADE
// -----------------------------------------------------------------------------
// A E7.1 provou que calcular em pedaços com halo dá o mesmo que calcular a
// região inteira -- com halo MONTADO À MÃO no teste. Faltava quem montasse o
// halo a partir dos tiles lidos, e é `montarEntrada`, abaixo.
//
// Dois cuidados que só aparecem nas bordas do mundo:
//
//   ANTIMERIDIANO: o vizinho a oeste de x = 0 é x = n − 1. Sem isso a coluna
//   de 180° sairia sem dado num lugar onde o dado existe.
//
//   POLOS DO MERCATOR: acima de y = 0 não há tile. Ali o halo é AUSENTE, e a
//   janela 3x3 da borda sai sem resultado -- nunca com uma fileira repetida,
//   que inventaria declividade zero.
// -----------------------------------------------------------------------------

import { mercY, latDeMercY } from '../../tiles.ts';
import type { GeoExtent, SourceInfo, TerrainPayload, TileCoord } from '../core/contracts.ts';
import { canonicalCoord, splitExtent, WORLD_METERS } from '../core/spatial.ts';
import type { EntradaDeDerivadas, OpcoesDeDerivadas } from './derivadas.ts';
import { CLASSES_DE_RELEVO, classeDeDeclividade } from './atlas.ts';

/** Algoritmo e versão entram na chave do cache (E7.3) e na declaração da tela. */
export const ALGORITMO = 'horn-1981';
export const VERSAO_DO_ALGORITMO = '1';

/**
 * Teto padrão de tiles INTERIORES por análise.
 *
 * Com Terrarium (256 x 256) são 16 x 65.536 = 1.048.576 células. O halo
 * acrescenta a moldura de vizinhos: num quadrado 4 x 4 são mais 20 tiles
 * lidos só pela borda. Nos dois extremos -- 16 interiores num quadrado e 16
 * numa fileira -- a leitura total fica entre 36 e 54 tiles, e é essa conta que
 * decide o valor, não a aparência do resultado.
 */
export const TETO_PADRAO = 16;

export interface PedidoDeAnalise {
  extent: GeoExtent;
  /** tiles interiores no máximo; o halo é acréscimo declarado, não conta aqui */
  teto?: number;
}

export interface DeclaracaoDaAnalise {
  dataset: string;
  versao: string;
  algoritmo: string;
  versaoDoAlgoritmo: string;
  nivel: number;
  /** passo da grade em metros PROJETADOS de Mercator */
  passoProjetadoM: number;
  /**
   * Passo em metros de CHÃO na latitude central do recorte.
   *
   * É o número que a pessoa entende como "resolução". Varia com a latitude
   * dentro do próprio recorte -- a conta usa o fator de cada linha --, e por
   * isso a declaração diz EM QUE latitude ele vale.
   */
  resolucaoChaoM: number;
  latitudeDaResolucao: number;
  /** o que limitou o nível: o teto de custo ou o nível máximo da fonte */
  limitadoPor: 'teto' | 'fonte';
  unidades: { declividade: string; orientacao: string; sombreamento: string };
  /** afirmações que a tela precisa repetir para não atribuir precisão falsa */
  ressalvas: string[];
}

export interface PlanoDeAnalise {
  nivel: number;
  /** tiles cujo interior cobre o recorte */
  tiles: TileCoord[];
  /** vizinhos lidos SÓ para o halo; nenhum deles é analisado */
  halo: TileCoord[];
  declaracao: DeclaracaoDaAnalise;
}

const chave = (c: TileCoord) => `${c.z}/${c.x}/${c.y}`;

/** Tiles de um nível que tocam o recorte, com o antimeridiano resolvido. */
export function tilesDoRecorte(extent: GeoExtent, z: number): TileCoord[] {
  const n = 2 ** z, vistos = new Map<string, TileCoord>();
  for (const e of splitExtent(extent)) {
    // `ceil - 1` e não `floor`: um recorte que termina EXATAMENTE numa borda
    // de tile não deve puxar o tile seguinte, que não tem célula dentro dele.
    const x0 = Math.floor((e.west + 180) / 360 * n);
    const x1 = Math.max(x0, Math.ceil((e.east + 180) / 360 * n) - 1);
    const y0 = Math.floor(mercY(e.north) * n);
    const y1 = Math.max(y0, Math.ceil(mercY(e.south) * n) - 1);
    for (let y = Math.max(0, y0); y <= Math.min(n - 1, y1); y++) {
      for (let x = x0; x <= x1; x++) {
        const c = canonicalCoord({ z, x, y });
        vistos.set(chave(c), c);
      }
    }
  }
  return [...vistos.values()];
}

/**
 * Os oito vizinhos de um tile, na ordem da janela (NO, N, NE, O, L, SO, S, SE).
 *
 * `null` onde não há tile -- acima do primeiro ou abaixo do último, nos polos
 * do Mercator. Em x o mundo dá a volta.
 */
export function vizinhos(coord: TileCoord): (TileCoord | null)[] {
  const c = canonicalCoord(coord), n = 2 ** c.z, fora: (TileCoord | null)[] = [];
  for (const dy of [-1, 0, 1]) for (const dx of [-1, 0, 1]) {
    if (!dx && !dy) continue;
    const y = c.y + dy;
    fora.push(y < 0 || y >= n ? null : canonicalCoord({ z: c.z, x: c.x + dx, y }));
  }
  return fora;
}

/**
 * O plano de uma análise. Função do recorte, da fonte e do teto -- e só deles.
 */
export function planejarAnalise(info: SourceInfo, pedido: PedidoDeAnalise): PlanoDeAnalise {
  const teto = pedido.teto ?? TETO_PADRAO;
  if (!Number.isSafeInteger(teto) || teto < 1) throw new RangeError('Teto de tiles inválido');

  let nivel = info.minLevel as number, tiles = tilesDoRecorte(pedido.extent, nivel);
  let limitadoPor: DeclaracaoDaAnalise['limitadoPor'] = 'fonte';
  // Do mais fino para o mais grosso: o primeiro que cabe é o escolhido. O
  // número de tiles cresce com o nível, então a busca poderia ser binária --
  // com no máximo 15 níveis, a linear é mais simples de ler e custa nada.
  for (let z = info.maxLevel; z >= info.minLevel; z--) {
    const candidatos = tilesDoRecorte(pedido.extent, z);
    if (candidatos.length <= teto) {
      nivel = z; tiles = candidatos;
      limitadoPor = z === info.maxLevel ? 'fonte' : 'teto';
      break;
    }
  }

  const dentro = new Set(tiles.map(chave)), halo = new Map<string, TileCoord>();
  for (const t of tiles) for (const v of vizinhos(t)) {
    if (v && !dentro.has(chave(v))) halo.set(chave(v), v);
  }

  const passoProjetadoM = WORLD_METERS / (2 ** nivel * info.tileSize);
  const partes = splitExtent(pedido.extent);
  const latMeio = (partes[0].south + partes[0].north) / 2;
  // O fator de chão no Mercator é cos(lat) -- o mesmo que `derivadas` aplica
  // linha a linha. Aqui ele só serve para DECLARAR a resolução.
  const resolucaoChaoM = passoProjetadoM * Math.cos(latMeio * Math.PI / 180);

  const ressalvas = [
    'O nível da análise é fixado pelo recorte e não acompanha o zoom da câmera.',
    `Declividade calculada na grade de ${resolucaoChaoM.toFixed(0)} m; em outra resolução o mesmo terreno dá outro número.`,
  ];
  if (limitadoPor === 'teto') {
    ressalvas.push(`Resolução limitada pelo teto de ${teto} tiles, não pela fonte (que chega ao nível ${info.maxLevel}).`);
  }
  if (info.verticalDatum === 'unspecified') {
    ressalvas.push('A fonte não declara o datum vertical; altitudes absolutas não são comparáveis a outro modelo sem conversão.');
  }
  ressalvas.push('Células sem dado em qualquer ponto da janela 3x3 ficam sem resultado; nada é preenchido.');

  return {
    nivel, tiles, halo: [...halo.values()],
    declaracao: {
      dataset: info.identity.dataset, versao: info.identity.version,
      algoritmo: ALGORITMO, versaoDoAlgoritmo: VERSAO_DO_ALGORITMO,
      nivel, passoProjetadoM, resolucaoChaoM, latitudeDaResolucao: latMeio, limitadoPor,
      unidades: {
        declividade: 'graus (0 = plano, 90 = parede)',
        orientacao: 'graus de bússola, rumo ladeira abaixo; indefinida em área plana',
        sombreamento: 'adimensional, 0 (sombra) a 1 (luz de frente)',
      },
      ressalvas,
    },
  };
}

/**
 * A grade de UM tile com uma fileira de halo tirada dos vizinhos.
 *
 * `vizinhanca` tem nove posições, na ordem da janela (NO, N, NE, O, CENTRO,
 * L, SO, S, SE); `null` é vizinho ausente -- fora do mundo, sem cobertura ou
 * sem dado. As células de halo desse lado ficam INVÁLIDAS, e a derivada da
 * borda sai sem resultado em vez de inventada.
 */
export function montarEntrada(
  coord: TileCoord,
  tamanho: number,
  vizinhanca: readonly (TerrainPayload | null)[],
  opcoes?: Partial<OpcoesDeDerivadas>,
): EntradaDeDerivadas {
  if (vizinhanca.length !== 9) throw new Error('A vizinhança tem nove posições');
  const centro = vizinhanca[4];
  if (!centro) throw new Error('Tile central ausente: não há o que analisar');
  for (const p of vizinhanca) {
    if (p && (p.width !== tamanho || p.height !== tamanho)) throw new Error('Tile vizinho com outro tamanho');
  }

  const c = canonicalCoord(coord), n = 2 ** c.z, T = tamanho, W = T + 2;
  const alturas = new Float32Array(W * W), valido = new Uint8Array(W * W);

  for (let gj = 0; gj < W; gj++) {
    const py = gj - 1, dy = py < 0 ? -1 : py >= T ? 1 : 0, ly = py - dy * T;
    for (let gi = 0; gi < W; gi++) {
      const px = gi - 1, dx = px < 0 ? -1 : px >= T ? 1 : 0, lx = px - dx * T;
      const fonte = vizinhanca[(dy + 1) * 3 + (dx + 1)];
      const g = gj * W + gi;
      if (!fonte) { alturas[g] = NaN; continue; }
      const k = ly * T + lx;
      alturas[g] = fonte.heights[k];
      valido[g] = fonte.valid[k];
    }
  }

  // y projetado do centro da PRIMEIRA linha da grade -- que é a de halo, meia
  // célula acima da borda norte do tile. É o que alinha a latitude de cada
  // linha com a do mesmo pixel lido em qualquer outro tile.
  const norteY = (0.5 - (c.y - 0.5 / T) / n) * WORLD_METERS;
  const passo = WORLD_METERS / (n * T);
  return { largura: W, altura: W, halo: 1, alturas, valido, passoX: passo, passoY: passo, norteY, opcoes };
}

// -----------------------------------------------------------------------------
// O RESUMO DO RECORTE -- a "conclusão analítica" que a E7.2 protege.
// -----------------------------------------------------------------------------

export interface ProdutoDoTile {
  coord: TileCoord;
  largura: number;
  declividadeGraus: Float32Array;
  valido: Uint8Array;
  orientacaoGraus: Float32Array;
}

export interface ResumoDoRecorte {
  /** células com centro dentro do recorte */
  celulas: number;
  comResultado: number;
  semResultado: number;
  /** células com resultado e orientação indefinida */
  planas: number;
  /** médias e quantis PONDERADOS por área de chão */
  declividadeMedia: number | null;
  declividadeP50: number | null;
  declividadeP90: number | null;
  declividadeMaxima: number | null;
  /** largura da classe do histograma: os quantis valem até meia classe */
  resolucaoDosQuantis: number;
  /** fração da ÁREA em cada classe de relevo da EMBRAPA -- a mesma barra do bloco padrão */
  fracaoPorClasse: number[];
}

/** Classes de 0,1° entre 0 e 90°. */
const CLASSES = 900, LARGURA_DA_CLASSE = 90 / CLASSES;

/**
 * Resumo da declividade SÓ nas células cujo centro cai dentro do recorte.
 *
 * Os tiles de análise passam das bordas do recorte -- às vezes por quase um
 * tile inteiro. Resumir o tile todo contaria terreno que a pessoa não
 * selecionou, e a média mudaria conforme o recorte cruzasse ou não uma
 * fronteira de tile.
 *
 * PONDERADO POR ÁREA. No Mercator uma célula perto do polo cobre menos chão
 * que uma no equador: o peso é cos²(lat), o fator de escala ao quadrado. Sem
 * isso, num recorte de 2.000 km no sentido norte-sul, as células do lado do
 * polo votariam mais do que o chão que representam.
 *
 * Quantis por HISTOGRAMA, e não por ordenação: um milhão de células ordenadas
 * custaria centenas de milissegundos; o histograma custa uma passada. O preço
 * é a resolução de 0,1°, que vai declarada no próprio resumo.
 */
export function resumirRecorte(produtos: readonly ProdutoDoTile[], extent: GeoExtent): ResumoDoRecorte {
  const partes = splitExtent(extent);
  const hist = new Float64Array(CLASSES + 1), porClasse = new Float64Array(CLASSES_DE_RELEVO.length);
  let celulas = 0, comResultado = 0, planas = 0, somaPeso = 0, somaPesoDecl = 0, maxima = -Infinity;

  for (const p of produtos) {
    const c = canonicalCoord(p.coord), n = 2 ** c.z, T = p.largura;
    for (let j = 0; j < T; j++) {
      const lat = latDeMercY((c.y + (j + 0.5) / T) / n);
      const peso = Math.cos(lat * Math.PI / 180) ** 2;
      for (let i = 0; i < T; i++) {
        const lng = (c.x + (i + 0.5) / T) / n * 360 - 180;
        if (!partes.some(e => lng >= e.west && lng < e.east && lat >= e.south && lat < e.north)) continue;
        celulas++;
        const k = j * T + i;
        if (!p.valido[k]) continue;
        comResultado++;
        const d = p.declividadeGraus[k];
        if (Number.isNaN(p.orientacaoGraus[k])) planas++;
        somaPeso += peso; somaPesoDecl += peso * d;
        if (d > maxima) maxima = d;
        hist[Math.min(CLASSES, Math.floor(d / LARGURA_DA_CLASSE))] += peso;
        porClasse[classeDeDeclividade(d)] += peso;
      }
    }
  }

  const quantil = (q: number): number | null => {
    if (!somaPeso) return null;
    let acum = 0;
    for (let b = 0; b <= CLASSES; b++) {
      acum += hist[b];
      if (acum >= q * somaPeso) return (b + 0.5) * LARGURA_DA_CLASSE;
    }
    return 90;
  };

  return {
    celulas, comResultado, semResultado: celulas - comResultado, planas,
    declividadeMedia: somaPeso ? somaPesoDecl / somaPeso : null,
    declividadeP50: quantil(0.5), declividadeP90: quantil(0.9),
    declividadeMaxima: comResultado ? maxima : null,
    resolucaoDosQuantis: LARGURA_DA_CLASSE,
    fracaoPorClasse: [...porClasse].map(x => somaPeso ? x / somaPeso : 0),
  };
}
