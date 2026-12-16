// src/render/contextos.ts
// -----------------------------------------------------------------------------
// UM CONTEXTO WEBGL POR SUPERFÍCIE, PARA SEMPRE. (E6.1)
// -----------------------------------------------------------------------------
// O sintoma, quando estoura:
//
//     Cannot read properties of null (reading 'precision')
//
// É o three lendo as capacidades de um contexto que não existe. `getContext`
// devolveu null e ninguém conferiu. A causa não é o three: é o NAVEGADOR
// recusando criar mais um. O teto de contextos simultâneos fica em torno de
// dezesseis, e quando estoura o mais antigo é derrubado ou o novo é negado.
//
// O bloco já pagou por isso e recebeu um renderer permanente. O que a E6.1
// achou é que ele não era o único, nem o pior:
//
//   `mapa2d.ts`  criava um `WebGLRenderer` a cada `mount`.
//   `globe.gl`   cria o dele por dentro, a cada construção.
//
// E `GlobeViewport` constrói um motor NOVO a cada troca entre globo e mapa. Ou
// seja: alternar as duas vistas oito vezes consome o orçamento de contextos da
// aba. Não é caso raro — é o que qualquer pessoa faz comparando as duas.
//
// -----------------------------------------------------------------------------
// O QUE NÃO DÁ, E O QUE DÁ
// -----------------------------------------------------------------------------
// A decisão D1 do plano de migração apurou que `three-render-objects` constrói
// o próprio `WebGLRenderer` e que `rendererConfig` são parâmetros de
// construção, não injeção. Continua verdade: NÃO é possível entregar um
// renderer pronto ao globe.gl sem bifurcar a biblioteca.
//
// Mas quem é dono do contexto não é o renderer — é o CANVAS. Um canvas tem no
// máximo um contexto WebGL, e `getContext` repetido devolve o mesmo objeto. E
// `rendererConfig` aceita `canvas`, porque ele é repassado inteiro ao
// construtor do `WebGLRenderer`.
//
// Então a saída é entregar sempre o MESMO canvas: o globe.gl constrói um
// renderer novo a cada montagem — o que é barato — sobre um contexto que já
// existe. Verificado em `node_modules/three-render-objects`: o `_destructor`
// chama `renderer.dispose()` e NÃO chama `forceContextLoss()`, então o
// contexto sobrevive à desmontagem.
//
// É a diferença entre "um contexto para todas as superfícies", que exigiria
// bifurcar, e "um contexto POR superfície, para sempre", que não exige nada e
// resolve o problema que de fato existe.
// -----------------------------------------------------------------------------

import * as THREE from 'three';

export type Superficie = 'bloco' | 'mapa' | 'globo';

interface Registro {
  nome: Superficie;
  tela: HTMLCanvasElement;
  criadoEm: number;
  perdas: number;
  restauracoes: number;
  emprestimos: number;
}

const registros = new Map<Superficie, Registro>();
const contagem = { criados: 0, recusados: 0, perdas: 0, restauracoes: 0, emprestimos: 0 };

/**
 * O canvas permanente de uma superfície. Cria na primeira chamada e não mais.
 *
 * Os ouvintes de perda e restauração ficam AQUI, e não em quem desenha: eles
 * pertencem ao canvas, sobrevivem a qualquer renderer, e uma superfície que
 * reconstrói o renderer não pode perder a capacidade de se recuperar.
 *
 * `preventDefault` na perda é o que permite ao navegador restaurar; sem ele o
 * canvas fica preto para sempre e parece defeito do aplicativo. Perder contexto
 * é NORMAL: o sistema troca de GPU, o driver reinicia, a máquina acorda.
 */
export function telaDaSuperficie(nome: Superficie): HTMLCanvasElement {
  const existente = registros.get(nome);
  if (existente) { zerarDesempacotamento(existente.tela); return existente.tela; }

  const tela = document.createElement('canvas');
  const reg: Registro = { nome, tela, criadoEm: Date.now(), perdas: 0, restauracoes: 0, emprestimos: 0 };
  tela.addEventListener('webglcontextlost', (ev) => {
    ev.preventDefault();
    reg.perdas++; contagem.perdas++;
    console.warn(`[${nome}] contexto WebGL perdido; aguardando restauração`);
  });
  tela.addEventListener('webglcontextrestored', () => {
    reg.restauracoes++; contagem.restauracoes++;
    console.warn(`[${nome}] contexto WebGL restaurado`);
  });
  registros.set(nome, reg);
  contagem.criados++;
  return tela;
}

/**
 * O ESTADO DE DESEMPACOTAMENTO NÃO SOBREVIVE À TROCA DE RENDERER. (26/09/2026)
 *
 * O contexto é reaproveitado, e com ele o `pixelStorei` que o renderer
 * anterior deixou -- tipicamente UNPACK_FLIP_Y ligado pela última textura de
 * imagem. O `WebGLState` do three cria, no construtor, texturas vazias 2D
 * array e 3D com `texImage3D`, e o WebGL RECUSA upload 3D com FLIP_Y ou
 * PREMULTIPLY_ALPHA ligados:
 *
 *   WebGL: INVALID_OPERATION: texImage3D: FLIP_Y or PREMULTIPLY_ALPHA isn't
 *   allowed for uploading 3D textures
 *
 * (console de 26/09, a cada volta ao globo). A textura vazia falha e fica sem
 * conteúdo; zerar os dois antes de devolver o canvas é o que um contexto novo
 * teria de fábrica.
 */
function zerarDesempacotamento(tela: HTMLCanvasElement): void {
  const gl = (tela.getContext('webgl2') ?? tela.getContext('webgl')) as WebGLRenderingContext | null;
  if (!gl || gl.isContextLost()) return;
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
  gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
}

/** Marca mais um empréstimo da superfície — o número que a E6.1 precisa ver. */
export function contarEmprestimo(nome: Superficie): void {
  const reg = registros.get(nome);
  if (reg) reg.emprestimos++;
  contagem.emprestimos++;
}

export function contarRecusa(): void { contagem.recusados++; }

/**
 * O QUE A E6.1 AFIRMA, EM NÚMEROS.
 *
 * `criados` é quantos canvases — e portanto quantos contextos — existiram
 * desde o carregamento da página. `emprestimos` é quantas vezes uma superfície
 * foi montada. A tese da etapa é que o segundo cresce e o primeiro não.
 */
export function instantaneoDeContextos() {
  return {
    ...contagem,
    vivos: registros.size,
    superficies: [...registros.values()].map(r => ({
      nome: r.nome, perdas: r.perdas, restauracoes: r.restauracoes, emprestimos: r.emprestimos,
    })),
  };
}

/** Só para teste: apaga o registro. Em produção nada descarta contexto. */
export function esquecerContextos(): void {
  registros.clear();
  contagem.criados = 0; contagem.recusados = 0; contagem.perdas = 0;
  contagem.restauracoes = 0; contagem.emprestimos = 0;
}

// -----------------------------------------------------------------------------
// RENDERERS PERMANENTES
// -----------------------------------------------------------------------------

const renderers = new Map<Superficie, THREE.WebGLRenderer>();
const falhas = new Map<Superficie, string>();
const donos = new Map<Superficie, object>();

/**
 * Por que não deu, em português e sem pilha.
 *
 * Distingue as duas causas, porque o conserto é diferente: sem WebGL a pessoa
 * precisa de outro navegador ou de ligar a aceleração; com contextos demais
 * basta fechar abas.
 */
function diagnosticar(e: unknown): string {
  const t = (e instanceof Error ? e.message : String(e)).toLowerCase();
  if (typeof WebGLRenderingContext === 'undefined') {
    return 'este navegador não expõe WebGL.';
  }
  if (t.includes('precision') || t.includes('null')) {
    return 'o navegador recusou criar o contexto 3D — provavelmente há contextos '
         + 'demais abertos. Feche outras abas com mapas ou jogos e tente de novo.';
  }
  return e instanceof Error ? e.message : String(e);
}

export interface OpcoesDoRenderizador {
  alpha?: boolean;
  antialias?: boolean;
  corDeFundo?: number;
  /**
   * Densidade de pixels desta superfície. Aplicada A CADA EMPRÉSTIMO. (E6.3)
   *
   * Um renderer permanente carrega estado entre tomadores, e densidade é
   * estado. O bloco por tiles desenha em 1 por decisão de orçamento; o bloco
   * por grade usa a densidade da tela. Como os dois tomam o MESMO renderer,
   * quem emprestou por último deixava a sua para o próximo — e o sintoma seria
   * um bloco subitamente borrado, sem nada no código daquele bloco explicando
   * por quê.
   *
   * Declarar no empréstimo torna impossível esquecer: quem não passa recebe o
   * padrão da tela, e não a sobra de outra superfície.
   */
  pixelRatio?: number;
}

/**
 * O renderer permanente de uma superfície. Lança com mensagem legível.
 *
 * `dono` pega um erro de programação, não do usuário: se duas cenas tomarem o
 * mesmo renderer emprestado ao mesmo tempo, as duas desenham no mesmo canvas e
 * a segunda apaga a primeira a cada quadro. Melhor falhar alto aqui do que
 * investigar cintilação depois.
 */
export function tomarRenderizador(
  quem: object, nome: Superficie = 'bloco', opcoes: OpcoesDoRenderizador = {},
): THREE.WebGLRenderer {
  const dono = donos.get(nome);
  if (dono && dono !== quem) {
    throw new Error(`o renderizador de "${nome}" já está emprestado a outra cena`);
  }
  const falha = falhas.get(nome);
  if (falha) throw new Error(falha);

  let r = renderers.get(nome);
  if (!r) {
    try {
      r = new THREE.WebGLRenderer({
        canvas: telaDaSuperficie(nome),
        antialias: opcoes.antialias ?? true,
        alpha: opcoes.alpha ?? false,
      });
      // A conferência que faltava. O three não reclama de um contexto nulo no
      // construtor; ele quebra mais adiante, ao ler `capabilities.precision`, e
      // a mensagem já não menciona WebGL.
      if (!r.getContext()) throw new Error('contexto nulo');
      renderers.set(nome, r);
    } catch (e) {
      const motivo = diagnosticar(e);
      falhas.set(nome, motivo);
      contarRecusa();
      throw new Error(motivo);
    }
  }

  // Estado de empréstimo, reaplicado sempre. Ver a nota em `pixelRatio`.
  r.setPixelRatio(opcoes.pixelRatio ?? Math.min(2, window.devicePixelRatio || 1));
  if (opcoes.corDeFundo !== undefined) r.setClearColor(opcoes.corDeFundo, 1);

  donos.set(nome, quem);
  contarEmprestimo(nome);
  return r;
}

/**
 * Devolve o empréstimo. **Não descarta o renderer nem o contexto** — é
 * justamente isso que impede o teto de contextos de ser atingido.
 */
export function devolverRenderizador(quem: object, nome: Superficie = 'bloco'): void {
  if (donos.get(nome) === quem) donos.delete(nome);
  // O canvas sai do DOM, o contexto continua vivo. Deixá-lo pendurado num
  // contêiner que o React vai remover faria o canvas ser coletado junto — e com
  // ele o contexto que estamos tentando preservar.
  const el = renderers.get(nome)?.domElement;
  if (el?.parentNode) el.parentNode.removeChild(el);
}
