// src/terrain/analysis/servico.ts
// -----------------------------------------------------------------------------
// O CACHE DA ANÁLISE, E O QUE CADA PARÂMETRO INVALIDA. (E7.3)
// -----------------------------------------------------------------------------
// Dois produtos, duas chaves, e a separação é o ponto da etapa:
//
//   GRADIENTE  -- declividade, orientação e máscara. Depende das altitudes do
//                 tile, das dos oito vizinhos (halo) e do fator Z.
//   SOMBRA     -- depende de tudo isso E do sol.
//
// Mover o sol, portanto, invalida só a sombra. E refazer a sombra não precisa
// de DEM nem de halo: sai do gradiente guardado (`sombrear`). Mudar o fator Z
// invalida os dois. Mudar a câmera não invalida nada -- a câmera não é
// parâmetro de nada aqui (E7.2).
//
// As chaves usam `derivedKey`, que estava em `core/spatial.ts` desde a E1
// esperando por isto: identidade completa do tile (dataset, versão, esquema,
// z/x/y) + algoritmo + versão do algoritmo + parâmetros. Trocar a versão do
// dataset ou do algoritmo invalida sozinho, sem ninguém lembrar de limpar.
//
// -----------------------------------------------------------------------------
// NÃO HÁ UMA SEGUNDA FILA
// -----------------------------------------------------------------------------
// O gradiente roda no MESMO escalonador do terreno, e fica residente no MESMO
// cache de CPU. É a decisão da E7.1 levada até o fim: um segundo mecanismo
// teria os próprios limites, e a pergunta "por que a memória passou do teto?"
// passaria a ter duas respostas. A deduplicação vem de graça -- dois pedidos
// simultâneos da mesma chave viram UM cálculo, que é o que o escalonador já
// fazia com tiles.
//
// O HALO ENTRA NO ORÇAMENTO por dois caminhos, e os dois são os de sempre: os
// vizinhos são lidos como qualquer tile de DEM (reserva no escalonador de
// tiles, residência no cache de CPU, protegidos por lease só enquanto a grade
// é montada), e a grade montada mais as saídas são reservadas no estágio.
// -----------------------------------------------------------------------------

import type { SourceInfo, TileCoord, TileResult, TerrainPayload } from '../core/contracts.ts';
import { derivedKey, tileIdentity } from '../core/spatial.ts';
import { abortError, type Lease, type PriorityScheduler } from '../pipeline/scheduler.ts';
import { BudgetError, type ResourceCache } from '../resources/memory.ts';
import { OPCOES_PADRAO, type Derivadas, type EntradaDeDerivadas, type GradienteGuardado, type OpcoesDeDerivadas } from './derivadas.ts';
import { ALGORITMO, VERSAO_DO_ALGORITMO, montarEntrada, vizinhos, resumirRecorte,
  type PlanoDeAnalise, type ResumoDoRecorte } from './plano.ts';
import type { GeoExtent } from '../core/contracts.ts';

export interface DependenciasDaAnalise {
  info: SourceInfo;
  /** lê um tile de DEM pelo caminho de sempre (escalonador de tiles + cache) */
  ler(coord: TileCoord, signal: AbortSignal): Promise<Lease<TileResult>>;
  /** Horn completo; em produção, num worker */
  calcular(entrada: EntradaDeDerivadas, signal: AbortSignal): Promise<Derivadas>;
  /** só a luz, a partir do gradiente guardado; em produção, num worker */
  sombrear(gradiente: GradienteGuardado, opcoes: OpcoesDeDerivadas, signal: AbortSignal): Promise<Float32Array>;
  escalonador: PriorityScheduler;
  cache: ResourceCache<unknown>;
}

export interface Gradiente extends GradienteGuardado {
  largura: number;
  planas: number;
  semDado: number;
  fatorZ: number;
}

export interface ProdutoDeAnalise {
  coord: TileCoord;
  gradiente: Gradiente;
  sombreamento: Float32Array;
  opcoes: OpcoesDeDerivadas;
  chaves: { gradiente: string; sombra: string };
}

export type ResultadoDeAnalise =
  | { kind: 'data'; lease: Lease<ProdutoDeAnalise> }
  | { kind: 'absent'; reason: 'outside-coverage' | 'not-found' | 'no-data' };

export interface RecorteAnalisado {
  declaracao: PlanoDeAnalise['declaracao'];
  resumo: ResumoDoRecorte;
  /** em uso por quem pediu; soltar cada um quando não precisar mais */
  produtos: Lease<ProdutoDeAnalise>[];
  /** tiles do plano que a fonte declarou sem dado */
  ausentes: TileCoord[];
}

export interface EstatisticasDaAnalise {
  /** Horn completo executado: leitura de 9 tiles, montagem do halo, derivadas */
  calculosDeGradiente: number;
  /** só a luz refeita sobre um gradiente já pronto */
  calculosDeSombra: number;
  /** pedidos atendidos sem cálculo nenhum */
  acertos: number;
  /** resultados entregues sem ficar residentes, por falta de orçamento */
  semResidencia: number;
}

/** Bytes que um gradiente ocupa residente: duas saídas em float32 e a máscara. */
const bytesDoGradiente = (g: Gradiente) =>
  g.declividadeGraus.byteLength + g.orientacaoGraus.byteLength + g.valido.byteLength;

interface Tarefa { gradiente: Gradiente; sombra: Float32Array | null; chaveDaSombra: string; ausente: ResultadoDeAnalise | null }

export class ServicoDeAnalise {
  private readonly d: DependenciasDaAnalise;
  private readonly estat: EstatisticasDaAnalise = { calculosDeGradiente: 0, calculosDeSombra: 0, acertos: 0, semResidencia: 0 };

  constructor(dependencias: DependenciasDaAnalise) { this.d = dependencias; }

  estatisticas(): EstatisticasDaAnalise { return { ...this.estat }; }

  /** A fonte cujas chaves este serviço produz. O plano tem que ser feito sobre ela. */
  get info(): SourceInfo { return this.d.info; }

  /** As duas chaves de um tile. Públicas porque a interface as usa para dizer o que está pronto. */
  chaves(coord: TileCoord, opcoes: OpcoesDeDerivadas) {
    const id = tileIdentity(this.d.info.identity, coord);
    return {
      gradiente: derivedKey(id, `${ALGORITMO}:gradiente`, VERSAO_DO_ALGORITMO, [opcoes.fatorZ]),
      sombra: derivedKey(id, `${ALGORITMO}:sombra`, VERSAO_DO_ALGORITMO,
        [opcoes.fatorZ, opcoes.azimuteGraus, opcoes.elevacaoGraus]),
    };
  }

  async tile(coord: TileCoord, parcial: Partial<OpcoesDeDerivadas>, signal: AbortSignal,
    prioridade = 0, vista = ''): Promise<ResultadoDeAnalise> {
    signal.throwIfAborted();
    const opcoes: OpcoesDeDerivadas = { ...OPCOES_PADRAO, ...parcial };
    const chaves = this.chaves(coord, opcoes);

    // 1. Os dois já residentes: nada a fazer.
    const gCache = this.d.cache.acquire(chaves.gradiente) as Lease<Gradiente> | null;
    const sCache = gCache ? this.d.cache.acquire(chaves.sombra) as Lease<Float32Array> | null : null;
    if (gCache && sCache) {
      this.estat.acertos++;
      return { kind: 'data', lease: this.juntar(coord, gCache, sCache, opcoes, chaves) };
    }

    // 2. Gradiente: do cache ou do escalonador (que deduplica pedidos simultâneos).
    let gLease: Lease<Gradiente>, sombraPronta: Float32Array | null = null;
    if (gCache) gLease = gCache;
    else {
      const T = this.d.info.tileSize;
      // Grade com halo (float32 + máscara), três saídas e a cópia que viaja ao
      // worker. As leituras dos nove tiles NÃO entram aqui: já são reservadas
      // pelo escalonador de tiles, que é por onde `ler` passa.
      const reserva = (T + 2) ** 2 * 5 * 2 + T ** 2 * 13 * 2 + 64 * 1024;
      const lease = await this.d.escalonador.request<Tarefa>(chaves.gradiente, 'analise', reserva, prioridade, signal,
        s => this.calcularGradiente(coord, opcoes, chaves.sombra, s),
        t => t.ausente ? 0 : bytesDoGradiente(t.gradiente) + (t.sombra?.byteLength ?? 0), vista).result;
      try {
        signal.throwIfAborted();
        if (lease.value.ausente) return lease.value.ausente;
        gLease = this.residir(chaves.gradiente, lease.value.gradiente, bytesDoGradiente(lease.value.gradiente));
        // A tarefa já traz a sombra do sol de QUEM A DISPAROU. Se foi este
        // pedido, aproveita; se foi outro com outro sol, refaz só a luz.
        if (lease.value.chaveDaSombra === chaves.sombra) sombraPronta = lease.value.sombra;
      } finally { lease.release(); }
    }

    // 3. Sombra: do cache, da tarefa, ou refeita a partir do gradiente.
    try {
      let sLease = sCache ?? this.d.cache.acquire(chaves.sombra) as Lease<Float32Array> | null;
      if (!sLease) {
        let sombra = sombraPronta;
        if (!sombra) {
          this.estat.calculosDeSombra++;
          sombra = await this.d.sombrear(gLease.value, opcoes, signal);
          signal.throwIfAborted();
        }
        sLease = this.residir(chaves.sombra, sombra, sombra.byteLength);
      }
      return { kind: 'data', lease: this.juntar(coord, gLease, sLease, opcoes, chaves) };
    } catch (erro) { gLease.release(); throw erro; }
  }

  /**
   * O recorte inteiro, com no máximo DOIS tiles em curso.
   *
   * O estágio do terreno tem fila de 4 e concorrência de 2. Pedir os dezesseis
   * tiles de uma vez faria doze serem recusados com "fila cheia" -- que é o
   * comportamento certo do escalonador e o errado para quem pediu. Dois de
   * cada vez é o que o estágio consegue executar; mais que isso só ocupa fila.
   *
   * Devolve os produtos COM os leases: quem desenha (E7.4) precisa deles
   * residentes, e é quem desenha que sabe quando pode soltá-los. O resumo sai
   * junto porque é a "conclusão analítica" da E7.2, e é calculado sobre o
   * nível do plano -- nunca sobre o que a câmera está mostrando.
   */
  async recorte(plano: PlanoDeAnalise, extent: GeoExtent, parcial: Partial<OpcoesDeDerivadas>,
    signal: AbortSignal, vista = '',
    /** chamado a cada tile resolvido, para quem desenha à medida que chega (E7.4) */
    aoChegar?: (coord: TileCoord, produto: ProdutoDeAnalise | null) => void): Promise<RecorteAnalisado> {
    const produtos: Lease<ProdutoDeAnalise>[] = [], ausentes: TileCoord[] = [];
    let proximo = 0;
    try {
      await Promise.all([0, 1].map(async () => {
        while (proximo < plano.tiles.length) {
          signal.throwIfAborted();
          const c = plano.tiles[proximo++];
          const r = await this.tile(c, parcial, signal, 0, vista);
          if (r.kind === 'data') produtos.push(r.lease); else ausentes.push(c);
          aoChegar?.(c, r.kind === 'data' ? r.lease.value : null);
        }
      }));
      signal.throwIfAborted();
    } catch (erro) {
      for (const p of produtos) p.release();
      throw erro;
    }
    const resumo = resumirRecorte(produtos.map(p => ({
      coord: p.value.coord, largura: p.value.gradiente.largura, valido: p.value.gradiente.valido,
      declividadeGraus: p.value.gradiente.declividadeGraus, orientacaoGraus: p.value.gradiente.orientacaoGraus,
    })), extent);
    return { declaracao: plano.declaracao, resumo, produtos, ausentes };
  }

  private async calcularGradiente(coord: TileCoord, opcoes: OpcoesDeDerivadas, chaveDaSombra: string,
    signal: AbortSignal): Promise<Tarefa> {
    // Ordem da janela: NO, N, NE, O, CENTRO, L, SO, S, SE.
    const viz = vizinhos(coord);
    const posicoes: (TileCoord | null)[] = [...viz.slice(0, 4), coord, ...viz.slice(4)];
    const leituras = await Promise.allSettled(posicoes.map(c => c ? this.d.ler(c, signal) : Promise.resolve(null)));
    const leases = leituras.flatMap(r => r.status === 'fulfilled' && r.value ? [r.value] : []);
    try {
      if (signal.aborted) throw abortError();
      // O centro PRECISA vir; um vizinho que falhou vira halo ausente.
      //
      // Falha de vizinho não derruba a análise do tile: a borda daquele lado
      // sai sem resultado, que é a verdade -- não se sabe a derivada ali. Já a
      // falha do centro é falha da análise, e sobe como tal.
      const centro = leituras[4];
      if (centro.status === 'rejected') throw centro.reason;
      const r = centro.value!.value;
      if (r.kind === 'absent') return { gradiente: null!, sombra: null, chaveDaSombra, ausente: { kind: 'absent', reason: r.reason } };
      if (r.kind !== 'data') throw new Error(r.kind === 'error' ? r.message : 'Leitura do tile central cancelada');

      const payloads: (TerrainPayload | null)[] = leituras.map(l => {
        if (l.status !== 'fulfilled' || !l.value) return null;
        return l.value.value.kind === 'data' ? l.value.value.payload : null;
      });
      const entrada = montarEntrada(coord, this.d.info.tileSize, payloads, opcoes);
      this.estat.calculosDeGradiente++;
      const d = await this.d.calcular(entrada, signal);
      if (signal.aborted) throw abortError();
      return {
        gradiente: { largura: d.largura, declividadeGraus: d.declividadeGraus, orientacaoGraus: d.orientacaoGraus,
          valido: d.valido, planas: d.planas, semDado: d.semDado, fatorZ: opcoes.fatorZ },
        sombra: d.sombreamento, chaveDaSombra, ausente: null,
      };
    } finally {
      // Os nove tiles ficam protegidos SÓ durante a montagem. Depois voltam a
      // ser candidatos ao despejo como qualquer DEM residente.
      for (const l of leases) l.release();
    }
  }

  /**
   * Admite no cache; se não couber, entrega mesmo assim e conta.
   *
   * Recusar o resultado por falta de orçamento seria pior do que não
   * guardá-lo: o cálculo já foi feito e pago. Fica transitório, e a
   * estatística diz que ficou -- é o mesmo trato que `relief` dá à grade.
   */
  private residir<T>(chave: string, valor: T, bytes: number): Lease<T> {
    try { return this.d.cache.admit(chave, valor, bytes) as Lease<T>; }
    catch (erro) {
      if (!(erro instanceof BudgetError)) throw erro;
      this.estat.semResidencia++;
      return { value: valor, release() {} };
    }
  }

  private juntar(coord: TileCoord, g: Lease<Gradiente>, s: Lease<Float32Array>, opcoes: OpcoesDeDerivadas,
    chaves: { gradiente: string; sombra: string }): Lease<ProdutoDeAnalise> {
    let solto = false;
    return {
      value: { coord, gradiente: g.value, sombreamento: s.value, opcoes, chaves },
      release: () => { if (solto) return; solto = true; g.release(); s.release(); },
    };
  }
}
