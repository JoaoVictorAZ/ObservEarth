// src/marcadores/agrupamento.ts
// -----------------------------------------------------------------------------
// OS MARCADORES PASSAM A SABER EM QUE ZOOM ESTÃO
// -----------------------------------------------------------------------------
// Medido em 14/10/2026, lendo o código: rótulos de lugar, focos de calor,
// tiles e vento recalculam por zoom; os MARCADORES não. `definir(lista)`
// recebia a lista inteira e desenhava tudo, sempre — 6.308 sismos no globo
// afastado, empilhados num borrão de onde não sai informação nenhuma.
//
// Duas decisões, e elas são diferentes:
//
//   AGRUPAR  é sobre o DADO: dez sismos a 50 km um do outro são, naquele
//            zoom, um lugar onde tremeu dez vezes. O supercluster pré-calcula
//            a árvore por nível e devolve o conjunto do nível pedido.
//
//   DESENTULHAR é sobre a TELA: dois marcadores de tipos diferentes podem
//            cair no mesmo pixel sem serem o mesmo fenômeno, e aí não há o que
//            agrupar — há o que recusar. O rbush responde "o que já ocupa esta
//            caixa" em tempo logarítmico.
//
// Fazer só o primeiro deixa sismo em cima de foco de calor. Fazer só o segundo
// joga fora dado que tinha significado agregado. Por isso os dois.
// -----------------------------------------------------------------------------

import Supercluster from 'supercluster';
import RBush from 'rbush';
import type { Marcador, TipoMarcador } from './glifos.ts';

/**
 * O zoom equivalente a uma largura de vista, na escala do supercluster.
 *
 * Ele pensa em níveis de tile Web Mercator: no nível z o mundo tem 2^z tiles
 * de largura, ou seja 360/2^z graus cada. Invertendo, o nível que corresponde
 * a uma vista de `larguraGraus` é log2(360/largura). Não é arredondado de
 * propósito -- a árvore aceita fracionário e o conjunto muda suavemente.
 */
export function nivelDaVista(larguraGraus: number): number {
  if (!(larguraGraus > 0)) return 20;
  return Math.max(0, Math.min(20, Math.log2(360 / larguraGraus)));
}

/**
 * Raio de agrupamento em pixels de tela.
 *
 * 42 px: o marcador médio tem ~20 px e o rótulo encosta nele. Abaixo de ~40
 * dois pontos distintos ainda se tocam; acima de ~60 começa a agrupar coisa
 * que o olho vê separada, e aí o agrupamento mente.
 */
export const RAIO_DE_AGRUPAMENTO = 42;

/** Um grupo tem seu próprio tipo de glifo, com a contagem no rótulo. */
export interface Grupo extends Marcador {
  tipo: 'grupo';
  /** quantos marcadores este grupo representa */
  quantos: number;
  /** o tipo dominante dentro dele, que decide a cor */
  dominante: TipoMarcador;
}

export type MarcadorOuGrupo = Marcador | Grupo;

/**
 * OS TIPOS QUE NUNCA SÃO AGRUPADOS. (14/10/2026)
 *
 * O sismo saiu do agrupamento por pedido direto: "o pacote de sismos não é
 * legal, eu gostava da visão de cada um". E o pedido tem razão de ser, não é
 * só gosto: a bolha com "12 sismos" troca DOZE eventos, cada um com
 * magnitude, profundidade e lugar, por um número. Para foco de calor isso é
 * um bom negócio -- são dezenas de milhares de pontos equivalentes, e
 * "quantos" é a leitura. Para sismo não é: o que se quer ver é QUAL.
 *
 * O que impede o borrão não é mais o agrupamento, é o `desentulhar`: cada
 * sismo é desenhado como ele mesmo, e quando dois disputam o mesmo pixel
 * ganha o de maior magnitude (ver `prioridade`). No globo afastado sobram os
 * fortes, e aproximar revela os fracos -- que é o comportamento de um mapa, e
 * não de um resumo.
 */
export const SEM_AGRUPAMENTO: readonly TipoMarcador[] = ['sismo'];

/**
 * A FOLGA DA CAIXA DE COLISÃO, por tipo.
 *
 * O padrão (0,72) encolhe o sprite para permitir um encosto. O sismo pede
 * MENOS: o sprite dele é quase todo onda de choque translúcida, e o que
 * realmente ocupa a tela é o núcleo mais o anel de magnitude, que vão até
 * r = 0,64 em coordenada de glifo -- ou seja 64% do sprite. Duas ondas de
 * choque que se cruzam continuam legíveis como dois eventos; dois núcleos no
 * mesmo pixel, não. O número sai da geometria do glifo (ver glifoSismo em
 * src/marcadores/glsl.ts), e não de tentativa.
 */
export const FOLGA_POR_TIPO: Partial<Record<TipoMarcador, number>> = { sismo: 0.64 };

/** Um grupo é marcador com contagem; esta é a pergunta que o desenho faz. */
export const ehGrupo = (m: MarcadorOuGrupo): m is Grupo => m.tipo === 'grupo';

const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);

/**
 * O tamanho do glifo de um grupo, em pixels.
 *
 * Em RAIZ da contagem, e não linear nem logarítmico: a área do disco é que o
 * olho lê como quantidade, e área cresce com o quadrado do raio. Raiz da
 * contagem no raio = área proporcional à contagem, que é a única regra que não
 * engana. Preso entre 22 e 58 px para o grupo não virar mancha.
 */
export function tamanhoDoGrupo(quantos: number): number {
  return Math.max(22, Math.min(58, 16 + 9 * Math.sqrt(Math.max(1, quantos))));
}

/**
 * Agrupa os marcadores para a largura de vista dada.
 *
 * Um índice por TIPO, e não um só para tudo: juntar um sismo com um foco de
 * calor porque estão perto produziria um grupo que não quer dizer nada. Dentro
 * de um tipo, "dez eventos aqui" é uma frase verdadeira.
 */
export function agrupar(
  marcadores: readonly Marcador[], larguraGraus: number,
  raioPx = RAIO_DE_AGRUPAMENTO,
): MarcadorOuGrupo[] {
  if (marcadores.length === 0) return [];
  const nivel = nivelDaVista(larguraGraus);
  const porTipo = new Map<TipoMarcador, Marcador[]>();
  for (const m of marcadores) {
    const l = porTipo.get(m.tipo);
    if (l) l.push(m); else porTipo.set(m.tipo, [m]);
  }

  const saida: MarcadorOuGrupo[] = [];
  for (const [tipo, lista] of porTipo) {
    // Quem não agrupa passa inteiro: ver SEM_AGRUPAMENTO.
    if (SEM_AGRUPAMENTO.includes(tipo)) { saida.push(...lista); continue; }
    // Abaixo de um punhado não há o que agrupar, e montar a árvore custaria
    // mais que desenhar.
    if (lista.length < 8) { saida.push(...lista); continue; }
    const indice = new Supercluster<{ i: number }>({
      radius: raioPx, maxZoom: 20, minPoints: 3,
    });
    indice.load(lista.map((m, i) => ({
      type: 'Feature' as const,
      properties: { i },
      geometry: { type: 'Point' as const, coordinates: [m.lng, m.lat] },
    })));
    // O mundo inteiro: o recorte de vista já foi feito por quem chamou, e
    // cortar de novo aqui perderia o grupo que começa fora da borda.
    for (const f of indice.getClusters([-180, -85, 180, 85], Math.round(nivel))) {
      const p = f.properties as unknown as { cluster?: boolean; point_count?: number; i?: number };
      const [lng, lat] = f.geometry.coordinates as [number, number];
      if (!p.cluster) { saida.push(lista[p.i as number]); continue; }
      const quantos = p.point_count ?? 2;
      // A cor do grupo é a do elemento mais forte dele -- o sismo maior, o
      // foco mais quente. Média de cor dá cinza e esconde o extremo, que é
      // justamente o que se quer ver de longe.
      const id = (p as unknown as { cluster_id: number }).cluster_id;
      const dentro = indice.getLeaves(id, Infinity)
        .map((g) => lista[(g.properties as { i: number }).i]);
      const forte = dentro.reduce((a, b) => (b.tamanhoPx > a.tamanhoPx ? b : a), dentro[0]);
      saida.push({
        tipo: 'grupo', dominante: tipo, quantos,
        lat, lng, cor: forte.cor,
        tamanhoPx: tamanhoDoGrupo(quantos),
        fase: forte.fase,
        fracao: clamp01(Math.log10(1 + quantos) / 3),
        rotulo: `${quantos} ${rotuloDoTipo(tipo, quantos)}`,
      });
    }
  }
  return saida;
}

function rotuloDoTipo(t: TipoMarcador, n: number): string {
  const um = n === 1;
  switch (t) {
    case 'sismo': return um ? 'sismo' : 'sismos';
    case 'fogo': return um ? 'foco de calor' : 'focos de calor';
    case 'ar': return um ? 'estação de ar' : 'estações de ar';
    case 'ciclone': return um ? 'ciclone' : 'ciclones';
    case 'estacao': return um ? 'estação' : 'estações';
    case 'hospital': return um ? 'hospital' : 'hospitais';
    case 'aviso': return um ? 'aviso' : 'avisos';
    default: return um ? 'ocorrência' : 'ocorrências';
  }
}

// -----------------------------------------------------------------------------
// DESENTULHAR
// -----------------------------------------------------------------------------

/** Uma caixa de tela, no formato que o rbush entende. */
interface Caixa { minX: number; minY: number; maxX: number; maxY: number }

/**
 * Projeção aproximada de lat/lng para pixel, só para medir COLISÃO.
 *
 * Equirretangular escalada pela largura da vista: não é a projeção do globo,
 * e não precisa ser. O que se pergunta é "estes dois caem no mesmo lugar da
 * tela", e perto do centro da vista -- que é onde a sobreposição incomoda --
 * o erro da aproximação é bem menor que o tamanho de um marcador.
 */
function paraTela(m: MarcadorOuGrupo, centro: { lat: number; lng: number }, pxPorGrau: number) {
  let dl = m.lng - centro.lng;
  if (dl > 180) dl -= 360; else if (dl < -180) dl += 360;
  const cos = Math.cos((centro.lat * Math.PI) / 180);
  return { x: dl * cos * pxPorGrau, y: (centro.lat - m.lat) * pxPorGrau };
}

/**
 * A prioridade de quem fica quando dois marcadores se atropelam.
 *
 * Grupo ganha de solto (ele já representa vários), e dentro da mesma condição
 * ganha o maior -- que é o mais forte, porque o tamanho sai da magnitude, da
 * potência do foco ou do índice do ar.
 */
export function prioridade(m: MarcadorOuGrupo): number {
  return (ehGrupo(m) ? 1000 : 0) + m.tamanhoPx;
}

/**
 * Recusa quem cai em cima de quem já está desenhado.
 *
 * Esta é a regra que impede a "poluição visual a troco de nada": o dado
 * continua existindo (a sonda e o painel leem a lista inteira), mas a TELA só
 * recebe o que cabe nela. `folga` encolhe a caixa para permitir um encosto --
 * marcadores que se tocam de leve ainda leem como dois.
 */
export function desentulhar(
  marcadores: readonly MarcadorOuGrupo[],
  centro: { lat: number; lng: number }, larguraGraus: number, larguraPx: number,
  folga = 0.72,
  folgaPorTipo: Partial<Record<TipoMarcador, number>> = FOLGA_POR_TIPO,
): MarcadorOuGrupo[] {
  if (marcadores.length <= 1) return [...marcadores];
  const pxPorGrau = larguraPx / Math.max(1e-6, larguraGraus);
  const arvore = new RBush<Caixa>();
  const saida: MarcadorOuGrupo[] = [];
  // Do mais forte para o mais fraco: quem chega primeiro fica com o lugar.
  for (const m of [...marcadores].sort((a, b) => prioridade(b) - prioridade(a))) {
    const { x, y } = paraTela(m, centro, pxPorGrau);
    // O grupo usa a folga padrão: ele não tem glifo próprio por tipo.
    const fg = ehGrupo(m) ? folga : (folgaPorTipo[m.tipo] ?? folga);
    const meio = (m.tamanhoPx * fg) / 2;
    const caixa: Caixa = { minX: x - meio, minY: y - meio, maxX: x + meio, maxY: y + meio };
    if (arvore.collides(caixa)) continue;
    arvore.insert(caixa);
    saida.push(m);
  }
  return saida;
}

/**
 * O caminho inteiro: agrupa e depois desentulha.
 *
 * A ordem importa. Desentulhar antes jogaria fora eventos que o agrupamento
 * teria somado num grupo legível -- perderíamos a contagem, que é a
 * informação que sobrevive ao zoom afastado.
 */
export function marcadoresDaVista(
  marcadores: readonly Marcador[],
  centro: { lat: number; lng: number }, larguraGraus: number, larguraPx: number,
): MarcadorOuGrupo[] {
  return desentulhar(agrupar(marcadores, larguraGraus), centro, larguraGraus, larguraPx);
}
