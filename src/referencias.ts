// src/referencias.ts
// -----------------------------------------------------------------------------
// AS REFERÊNCIAS DO MAPA, UMA A UMA. (15/10/2026)
// -----------------------------------------------------------------------------
// Pedido de 15/10: "nas divisas eu gostaria de ter opções de mostrar ou não --
// cidades, países, estradas, reservas naturais etc. Agora é tudo, em todo
// lugar, e polui a tela".
//
// Até aqui havia DOIS interruptores para tudo isso: as áreas (uma camada só,
// com conservação, terra indígena, cidade, floresta e água juntas) e nada
// para o resto -- costa, países, estados, rodovias, ruas e os nomes sempre
// na tela. Este arquivo é a tabela de decisão: cada chave diz o que ela
// esconde em cada camada, e é a MESMA tabela para o globo e o mapa plano.
//
// Não é camada de dado: é referência geográfica. Por isso não entra no "No
// ar" do painel -- ligado ou desligado, nada aqui é medida.
// -----------------------------------------------------------------------------

import { COSTA, PAIS, ESTADO } from "./fronteirasBin.ts";
import { VIA } from "./estradas.ts";
import { AREA } from "./areasBin.ts";

export type ChaveDeReferencia =
  | "costa" | "paises" | "estados" | "cidades"
  | "rodovias" | "ruas" | "ferrovias"
  | "conservacao" | "indigenas" | "urbano" | "cobertura" | "agua" | "nomesDeAreas";

export type EstadoDeReferencias = Record<ChaveDeReferencia, boolean>;

export interface ItemDeReferencia {
  chave: ChaveDeReferencia;
  rotulo: string;
  grupo: "Limites e nomes" | "Vias" | "Áreas";
  /** o que exatamente a chave esconde, para o title do controle */
  dica: string;
}

export const REFERENCIAS: readonly ItemDeReferencia[] = Object.freeze([
  { chave: "costa", rotulo: "Linha de costa", grupo: "Limites e nomes", dica: "contorno dos continentes e ilhas (Natural Earth)" },
  { chave: "paises", rotulo: "Países", grupo: "Limites e nomes", dica: "divisas e nomes de países" },
  { chave: "estados", rotulo: "Estados", grupo: "Limites e nomes", dica: "divisas e nomes de estados e províncias" },
  { chave: "cidades", rotulo: "Cidades", grupo: "Limites e nomes", dica: "nomes de cidades" },
  { chave: "rodovias", rotulo: "Rodovias e avenidas", grupo: "Vias", dica: "rodovia, via expressa, primária e secundária (OSM)" },
  { chave: "ruas", rotulo: "Ruas e caminhos", grupo: "Vias", dica: "terciária, local, serviço, trilha e caminho (OSM)" },
  { chave: "ferrovias", rotulo: "Ferrovias", grupo: "Vias", dica: "linhas férreas (OSM)" },
  { chave: "conservacao", rotulo: "Unidades de conservação", grupo: "Áreas", dica: "parques e reservas, proteção integral e uso sustentável" },
  { chave: "indigenas", rotulo: "Terras indígenas", grupo: "Áreas", dica: "terras indígenas (OSM)" },
  { chave: "urbano", rotulo: "Mancha urbana", grupo: "Áreas", dica: "residencial, indústria, comércio, militar, mineração" },
  { chave: "cobertura", rotulo: "Cobertura do solo", grupo: "Áreas", dica: "floresta, campo, agricultura, área úmida, edificação" },
  { chave: "agua", rotulo: "Água", grupo: "Áreas", dica: "rios, lagos e represas" },
  { chave: "nomesDeAreas", rotulo: "Nomes das áreas", grupo: "Áreas", dica: "o nome de parques, reservas e terras indígenas na tela" },
]);

/** Tudo ligado: é o que a tela mostrava antes deste arquivo existir. */
export const REFERENCIAS_PADRAO: EstadoDeReferencias = Object.freeze(
  Object.fromEntries(REFERENCIAS.map((r) => [r.chave, true])) as EstadoDeReferencias,
);

// ---- o que cada chave esconde em cada camada --------------------------------

/** Classes de LINHA da camada de fronteiras que ficam ocultas. */
export function fronteirasOcultas(e: EstadoDeReferencias): Set<number> {
  const s = new Set<number>();
  if (!e.costa) s.add(COSTA);
  if (!e.paises) s.add(PAIS);
  if (!e.estados) s.add(ESTADO);
  return s;
}

const RODOVIAS = [VIA.rodovia, VIA.expressa, VIA.primaria, VIA.secundaria];
const RUAS = [VIA.terciaria, VIA.local, VIA.servico, VIA.trilha, VIA.caminho];

/** Classes de VIA que ficam ocultas. */
export function viasOcultas(e: EstadoDeReferencias): Set<number> {
  const s = new Set<number>();
  if (!e.rodovias) for (const v of RODOVIAS) s.add(v);
  if (!e.ruas) for (const v of RUAS) s.add(v);
  if (!e.ferrovias) s.add(VIA.ferrovia);
  return s;
}

const POR_GRUPO_DE_AREA: [ChaveDeReferencia, number[]][] = [
  ["conservacao", [AREA.PARQUE_NACIONAL, AREA.PROTECAO_INTEGRAL, AREA.USO_SUSTENTAVEL, AREA.PARQUE_URBANO]],
  ["indigenas", [AREA.TERRA_INDIGENA]],
  ["urbano", [AREA.MANCHA_URBANA, AREA.INDUSTRIA, AREA.COMERCIO, AREA.MILITAR, AREA.MINERACAO, AREA.INSTITUCIONAL]],
  ["cobertura", [AREA.FLORESTA, AREA.CAMPO, AREA.AGRICULTURA, AREA.AREA_UMIDA]],
];

/**
 * Classes de ÁREA que ficam ocultas. Água e edificação são resolvidas pelo
 * código: toda classe de 50 a 59 é água, e de 60 em diante é construção, que
 * vai com a cobertura do solo (é o que se vê de cima, e não um limite).
 */
export function areasOcultas(e: EstadoDeReferencias): (classe: number) => boolean {
  const s = new Set<number>();
  for (const [chave, classes] of POR_GRUPO_DE_AREA) if (!e[chave]) for (const c of classes) s.add(c);
  return (classe) => {
    if (s.has(classe)) return true;
    if (classe >= 50 && classe < 60) return !e.agua;
    if (classe >= 60) return !e.cobertura;
    return false;
  };
}

/** O nível de rótulo do globo ("country", "state-dim", "city", "area"...) está oculto? */
export function rotuloOculto(e: EstadoDeReferencias, tier: string): boolean {
  if (tier.startsWith("country")) return !e.paises;
  if (tier.startsWith("state")) return !e.estados;
  if (tier === "city") return !e.cidades;
  if (tier === "area") return !e.nomesDeAreas;
  return false;
}

// ---- persistência -------------------------------------------------------------

const CHAVE_LOCAL = "obs:referencias";

/** Lê o que a pessoa deixou da última vez; o que faltar ou vier estranho volta ao padrão. */
export function lerReferencias(texto: string | null): EstadoDeReferencias {
  const e: EstadoDeReferencias = { ...REFERENCIAS_PADRAO };
  if (!texto) return e;
  try {
    const o = JSON.parse(texto);
    for (const r of REFERENCIAS) if (typeof o?.[r.chave] === "boolean") e[r.chave] = o[r.chave];
  } catch { /* texto corrompido: padrão */ }
  return e;
}

export function carregarReferencias(): EstadoDeReferencias {
  try { return lerReferencias(localStorage.getItem(CHAVE_LOCAL)); }
  catch { return { ...REFERENCIAS_PADRAO }; }
}

export function guardarReferencias(e: EstadoDeReferencias) {
  try { localStorage.setItem(CHAVE_LOCAL, JSON.stringify(e)); } catch { /* sem armazenamento: só nesta sessão */ }
}
