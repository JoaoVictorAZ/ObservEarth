// src/terrain/core/estatistica.ts
// -----------------------------------------------------------------------------
// A ESTATÍSTICA DO RECORTE, ESTÁVEL POR CONSTRUÇÃO. (E5.6)
// -----------------------------------------------------------------------------
// O bloco por grade integral calcula mínimo, máximo e percentis sobre o recorte
// inteiro, de uma vez, porque o recorte inteiro chega de uma vez. Por tiles ele
// chega aos pedaços — e recalcular a cada chegada faria a paleta se mexer
// sozinha durante o carregamento: a mesma montanha mudaria de cor três vezes
// enquanto o usuário olha parado para ela.
//
// A saída do guia é "amostra grosseira declarada ou redução incremental com
// política de atualização, sem varrer todo o dataset". Aqui é a primeira, e a
// escolha tem uma razão que vale mais que a simplicidade:
//
//   A AMOSTRA GROSSEIRA JÁ ESTÁ SENDO BAIXADA DE QUALQUER JEITO.
//
// O `TerrainManager` começa pelas raízes da região e só depois refina. As
// raízes são no máximo quatro tiles e cobrem o recorte inteiro — então a
// estatística sai de dado que já ia chegar, sem um download a mais, e fica
// pronta antes de existir detalhe nenhum para colorir. Calcular sobre os tiles
// finos custaria varredura crescente para responder a mesma pergunta.
//
// O preço é honesto e tem que ser dito na tela: os percentis são os de uma
// amostra na resolução das raízes, não os do terreno que está sendo desenhado.
// Num recorte de 500 km isso é uma grade de ~2 km por amostra. Para decidir
// faixa de cor, sobra; para afirmar "o percentil 98 deste recorte é 2.224 m",
// falta — e por isso `aproximada` não é opcional nem configurável.
// -----------------------------------------------------------------------------

import { latDeMercY } from '../../tiles.ts';
import type { Bounds, DatasetIdentity, TerrainPayload, TileCoord } from './contracts.ts';
import { tileEmMercator, WORLD_METERS } from './spatial.ts';
import { mascaraDoMar, type MascaraDoMar } from './mar.ts';

export interface EntradaDeAmostra {
  readonly payload: TerrainPayload;
  readonly coord: TileCoord;
}

export interface AmostraDoRecorte {
  minimo: number | null;
  maximo: number | null;
  p2: number | null;
  p98: number | null;
  mediana: number | null;
  /** quantas amostras VÁLIDAS e dentro da região entraram na conta */
  amostras: number;
  /** nível de tile de onde a amostra saiu */
  nivel: number;
  /** metros de chão por amostra, no centro do recorte */
  resolucaoM: number;
  /**
   * Raízes que fecharam SEM carga (ausentes ou falha depois das tentativas).
   * Zero é amostra completa; acima disso a amostra, a rampa e a máscara de mar
   * não viram parte do recorte, e o painel diz isso.
   */
  raizesAusentes?: number;
  /**
   * Sempre verdadeiro, e de propósito não configurável.
   *
   * Um campo que pudesse ser falso convidaria alguém a apresentar este número
   * como o percentil do recorte. Ele não é: é o percentil de uma amostra na
   * resolução declarada em `resolucaoM`.
   */
  readonly aproximada: true;
}

export const AMOSTRA_VAZIA: AmostraDoRecorte = Object.freeze({
  minimo: null, maximo: null, p2: null, p98: null, mediana: null,
  amostras: 0, nivel: 0, resolucaoM: 0, aproximada: true,
});

/**
 * Percentil por POSTO MAIS PRÓXIMO, a mesma regra de `relevoCalculo`.
 *
 * Não é o tipo 7 do R nem o do Spark, e a diferença importa menos que a
 * coerência: as duas leituras de altitude do aplicativo — a do bloco por grade
 * e a do bloco por tiles — têm que responder a mesma pergunta do mesmo jeito.
 * Duas convenções de percentil para o mesmo recorte produziriam duas rampas
 * ligeiramente diferentes, e a diferença apareceria como "a cor mudou quando
 * troquei de modo".
 */
function percentil(ordenadas: Float64Array, p: number): number | null {
  if (!ordenadas.length) return null;
  const i = Math.min(ordenadas.length - 1, Math.max(0, Math.round(p * (ordenadas.length - 1))));
  return ordenadas[i];
}

/**
 * Amostra o recorte a partir das cargas que já chegaram, recortando à região.
 *
 * O recorte à região NÃO é detalhe: uma raiz cobre bem mais chão que o recorte
 * pedido. Num bloco de 500 km sobre o Rio, a raiz pode incluir a fossa do
 * Atlântico e os Andes — e os percentis sairiam de um terreno que o usuário não
 * está vendo, esticando a rampa sobre uma faixa que não existe na tela.
 */
export function amostrarRecorte(entradas: readonly EntradaDeAmostra[], region: Bounds): AmostraDoRecorte {
  const valores: number[] = [];
  let nivel = 0;

  for (const { payload, coord } of entradas) {
    const t = tileEmMercator(coord, region);
    if (t.vazio) continue;
    nivel = Math.max(nivel, coord.z);
    const { width: w, height: h, heights, valid } = payload;
    for (let row = 0; row < h; row++) {
      // Centro do pixel, que é a convenção declarada da fonte
      // (`registration: 'pixel-center'`). Usar o canto deslocaria a amostra
      // meio pixel e, perto da borda da região, incluiria ou excluiria uma
      // fileira inteira.
      const y = t.north - t.span * (row + 0.5) / h;
      if (y < t.bottom || y > t.top) continue;
      for (let col = 0; col < w; col++) {
        const x = t.west + t.span * (col + 0.5) / w;
        if (x < t.left || x > t.right) continue;
        const i = row * w + col;
        if (!valid[i]) continue;
        const v = heights[i];
        if (Number.isFinite(v)) valores.push(v);
      }
    }
  }

  if (!valores.length) return AMOSTRA_VAZIA;

  const ordenadas = Float64Array.from(valores);
  ordenadas.sort();

  // Resolução de chão no centro do recorte. O fator `cos(lat)` não é enfeite:
  // em Mercator um pixel a 60° de latitude cobre METADE do chão que cobre no
  // equador, e declarar o número projetado inflaria a resolução anunciada
  // justamente onde ela é pior.
  const yCentro = (region.min[1] + region.max[1]) / 2;
  const latCentro = latDeMercY(0.5 - yCentro / WORLD_METERS);
  const lado = entradas[0]?.payload.width ?? 256;
  const resolucaoM = (WORLD_METERS / (2 ** nivel * lado)) * Math.cos(latCentro * Math.PI / 180);

  return {
    minimo: ordenadas[0],
    maximo: ordenadas[ordenadas.length - 1],
    p2: percentil(ordenadas, 0.02),
    p98: percentil(ordenadas, 0.98),
    mediana: percentil(ordenadas, 0.5),
    amostras: ordenadas.length,
    nivel,
    resolucaoM,
    aproximada: true,
  };
}

/**
 * COLETOR DE RAÍZES: junta as cargas esperadas e só fecha a conta uma vez.
 *
 * A política de atualização que o guia pede, no menor formato que responde à
 * pergunta: a estatística é calculada quando TODAS as raízes se resolveram —
 * com dado, sem dado ou com falha — e depois disso não muda mais.
 *
 * Esperar todas, e não a primeira, é o que garante UMA troca de paleta em vez
 * de uma por raiz. Contar as que falharam, e não só as que trouxeram dado, é o
 * que impede a conta de nunca fechar num recorte onde a fonte não cobre tudo.
 */
export class AmostraDeRaizes {
  private readonly esperadas: Set<string>;
  private readonly vistas = new Set<string>();
  private readonly entradas: EntradaDeAmostra[] = [];
  private readonly region: Bounds;
  private resultado: AmostraDoRecorte | null = null;
  private ausentes = 0;
  private mascara: MascaraDoMar | null = null;

  constructor(raizes: readonly TileCoord[], region: Bounds) {
    this.esperadas = new Set(raizes.map(chaveDe));
    this.region = region;
    if (!this.esperadas.size) this.resultado = AMOSTRA_VAZIA;
  }

  /** Registra uma raiz resolvida. `payload` nulo = ausente ou falha. */
  registrar(coord: TileCoord, payload: TerrainPayload | null): void {
    if (this.resultado) return;
    const chave = chaveDe(coord);
    if (!this.esperadas.has(chave) || this.vistas.has(chave)) return;
    this.vistas.add(chave);
    if (payload) this.entradas.push({ payload, coord }); else this.ausentes++;
    if (this.vistas.size === this.esperadas.size) {
      // As duas leituras da amostra saem do MESMO passe, porque as cargas das
      // raízes só estão na mão neste instante: depois daqui elas voltam a ser
      // do cache, e pedi-las de novo seria download repetido para responder
      // uma pergunta que já dava para responder.
      this.resultado = { ...amostrarRecorte(this.entradas, this.region), raizesAusentes: this.ausentes };
      this.mascara = mascaraDoMar(this.entradas, this.region);
      this.entradas.length = 0;   // as cargas pertencem ao cache, não a nós
    }
  }

  /** A amostra, ou `null` enquanto faltar raiz. Nunca muda depois de existir. */
  get pronta(): AmostraDoRecorte | null { return this.resultado; }
  /** Onde há mar ligado à borda do recorte. Fecha junto com a amostra. */
  get mar(): MascaraDoMar | null { return this.mascara; }
  get faltam(): number { return this.esperadas.size - this.vistas.size; }
}

const chaveDe = (c: TileCoord) => `${c.z}/${c.x}/${c.y}`;

/**
 * CACHE POR RECORTE E VERSÃO, que é o que o guia pede em "estatísticas estáveis
 * por recorte E VERSÃO".
 *
 * Sem ele, fechar e reabrir o painel no mesmo lugar recomeçaria a coleta — e
 * pior: os tiles já estariam residentes na GPU, então as cargas não passariam
 * de novo pelo coletor e a conta nunca fecharia. O recorte reabriria preso na
 * rampa absoluta, sem erro nenhum, e a explicação seria invisível.
 *
 * A chave inclui a versão do dataset porque a mesma área numa fonte diferente é
 * outro terreno. Não inclui exagero, qualidade nem estilo: nenhum deles muda a
 * altitude de nada.
 */
export interface ResumoDoRecorte { amostra: AmostraDoRecorte; mar: MascaraDoMar | null }

/**
 * QUANTOS RECORTES FICAM LEMBRADOS. (E8.4)
 *
 * O cache nasceu como um `Map` sem limite, e a E8.4 o pegou: cada recorte
 * visitado deixava uma entrada de ~32 KiB (a máscara de mar tem 128 x 128 em
 * duas camadas) que NINGUÉM removia -- e fora do orçamento de CPU, porque não
 * passa pelo `cpuResources`. Medido em 50 ciclos de painel, cada um num recorte
 * novo: o heap fora do cache de terreno subiu 1,59 MiB, ~32 KiB por ciclo, o
 * tamanho exato de uma entrada. Numa sessão longa de exploração isso não para.
 *
 * 64 recortes = 2 MiB no pior caso, 1,6% do orçamento de CPU de referência.
 * O custo de esquecer é declarado, não silencioso: um recorte revisitado depois
 * de 64 outros recoleta a amostra; se os tiles dele ainda estiverem residentes
 * na GPU, a coleta pode não fechar e a paleta fica na rampa absoluta -- com a
 * linha "aguardando a amostra do recorte" na tela, que é o que o painel já diz.
 *
 * Por que não pôr isto no `cpuResources`: lá o despejo é por PRESSÃO, e ele
 * poderia esquecer o recorte que está aberto AGORA assim que o terreno pedisse
 * espaço. Aqui o despejo é só por ANTIGUIDADE, e o recorte aberto é sempre o
 * mais recente.
 */
export const RECORTES_LEMBRADOS = 64;
const cache = new Map<string, ResumoDoRecorte>();

export function chaveDaAmostra(identidade: DatasetIdentity, region: Bounds): string {
  return JSON.stringify(['amostra-v1', identidade.dataset, identidade.version,
    region.min[0], region.min[1], region.max[0], region.max[1]]);
}
export function amostraEmCache(chave: string): ResumoDoRecorte | null {
  const r = cache.get(chave);
  if (!r) return null;
  // LRU pela ordem de inserção do Map: reler move a entrada para o fim.
  cache.delete(chave); cache.set(chave, r);
  return r;
}
export function guardarAmostra(chave: string, resumo: ResumoDoRecorte): void {
  // Amostra vazia não é resposta: é a ausência de uma. Guardá-la prenderia o
  // recorte na rampa absoluta para sempre, mesmo depois de a fonte voltar.
  if (!(resumo.amostra.amostras > 0)) return;
  cache.delete(chave);
  cache.set(chave, resumo);
  while (cache.size > RECORTES_LEMBRADOS) cache.delete(cache.keys().next().value!);
}
/** Para diagnóstico e teste: quantos recortes estão lembrados. */
export function recortesLembrados(): number { return cache.size; }
export function limparAmostras(): void { cache.clear(); }
