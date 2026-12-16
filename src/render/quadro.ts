// src/render/quadro.ts
// -----------------------------------------------------------------------------
// QUEM ESTÁ DESENHANDO, E QUEM NÃO DEVERIA. (E6.2 / E6.6)
// -----------------------------------------------------------------------------
// Quatro laços de animação correm nesta aplicação: o do globo (dentro do
// globe.gl), o do mapa 2D, o do bloco por grade e o do bloco por tiles. Eles
// nasceram independentes e nunca souberam um do outro.
//
// A consequência aparece quando duas superfícies existem ao mesmo tempo. O
// painel do bloco abre POR CIMA do mapa e o cobre inteiro — e o mapa continua
// desenhando sessenta quadros por segundo de uma imagem que ninguém vê. Não é
// desperdício teórico: é a mesma GPU, disputada com a superfície que está na
// frente, e o custo aparece como queda de quadros justamente onde o usuário
// está olhando.
//
// -----------------------------------------------------------------------------
// POR QUE ISTO É UM REGISTRO, E NÃO UM COORDENADOR
// -----------------------------------------------------------------------------
// A E6.2 pede "um coordenador de frames para essas superfícies". Um coordenador
// de verdade seria um único `requestAnimationFrame` chamando as quatro em
// ordem. Não foi feito, e o motivo é o mesmo da D1: o laço do globe.gl não é
// nosso. Ele atualiza tweens, controles, composer e renderers extras; extraí-lo
// exige bifurcar a biblioteca.
//
// Unificar TRÊS dos quatro seria pior que não unificar: passaria a haver dois
// mecanismos para a mesma função, e a pergunta "quem desenha agora?" teria duas
// respostas. Então o que existe aqui é o que dá para afirmar sem bifurcar:
//
//   1. um lugar só que sabe quais superfícies existem e quanto custam;
//   2. uma chave central de suspensão, que elas obedecem;
//   3. a regra de que superfície coberta não desenha.
//
// O coordenador continua pendente, e continua registrado como pendente.
// -----------------------------------------------------------------------------

export type NomeDeSuperficie = 'globo' | 'mapa' | 'bloco' | 'bloco-tiles';

interface Inscricao {
  nome: NomeDeSuperficie;
  /** quadros desenhados desde a inscrição */
  quadros: number;
  /** quadros que o laço pulou por estar suspenso */
  pulados: number;
  /** soma do tempo de CPU declarado, em ms */
  cpuMs: number;
  suspensa: boolean;
  motivo: string;
}

const inscritas = new Map<NomeDeSuperficie, Inscricao>();
let ocultaPelaAba = false;

/**
 * Inscreve uma superfície. Devolve a função de baixa.
 *
 * Inscrever não entrega o controle do laço: cada superfície continua com o seu.
 * O que ela ganha é `deveDesenhar()`, que é a pergunta que ninguém estava
 * fazendo.
 */
export function inscreverSuperficie(nome: NomeDeSuperficie): () => void {
  inscritas.set(nome, { nome, quadros: 0, pulados: 0, cpuMs: 0, suspensa: false, motivo: '' });
  return () => { inscritas.delete(nome); };
}

/**
 * A pergunta do início de cada quadro: eu devo desenhar agora?
 *
 * Responde não em dois casos, e os dois são o mesmo princípio — não há
 * alteração para mostrar: a aba está oculta, ou esta superfície está coberta
 * por outra.
 */
export function deveDesenhar(nome: NomeDeSuperficie): boolean {
  const i = inscritas.get(nome);
  if (!i) return !ocultaPelaAba;
  if (ocultaPelaAba || i.suspensa) { i.pulados++; return false; }
  return true;
}

/** Contabiliza um quadro desenhado. `cpuMs` é opcional e só alimenta o painel. */
export function contarQuadro(nome: NomeDeSuperficie, cpuMs = 0): void {
  const i = inscritas.get(nome);
  if (i) { i.quadros++; i.cpuMs += cpuMs; }
}

/**
 * Suspende ou libera uma superfície, com motivo.
 *
 * O motivo não é enfeite: "suspensa" sem causa é indistinguível de travada, e
 * a pergunta que aparece no diagnóstico é sempre "por que o mapa parou?".
 */
export function suspenderSuperficie(nome: NomeDeSuperficie, suspensa: boolean, motivo = ''): void {
  const i = inscritas.get(nome);
  if (!i) return;
  i.suspensa = suspensa;
  i.motivo = suspensa ? motivo : '';
}

/** A aba saiu de vista: nada do que for desenhado agora será visto. */
export function definirAbaOculta(oculta: boolean): void { ocultaPelaAba = oculta; }
export function abaOculta(): boolean { return ocultaPelaAba; }

/** Diagnóstico agregado das passagens — o que a E6.6 pede num lugar só. */
export function instantaneoDeQuadros() {
  return {
    abaOculta: ocultaPelaAba,
    superficies: [...inscritas.values()].map(i => ({
      nome: i.nome, quadros: i.quadros, pulados: i.pulados,
      cpuMs: Math.round(i.cpuMs), suspensa: i.suspensa, motivo: i.motivo,
    })),
  };
}

/** Só para teste. */
export function esquecerSuperficies(): void { inscritas.clear(); ocultaPelaAba = false; }

/**
 * Liga a chave da aba ao evento do navegador.
 *
 * Chamado uma vez na inicialização. Fora do navegador — em teste — não faz
 * nada, e é por isso que o módulo inteiro continua importável sem DOM.
 */
export function observarVisibilidadeDaAba(): void {
  if (typeof document === 'undefined') return;
  const aplicar = () => definirAbaOculta(document.visibilityState === 'hidden');
  document.addEventListener('visibilitychange', aplicar);
  aplicar();
}
