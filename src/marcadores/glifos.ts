// src/marcadores/glifos.ts
// -----------------------------------------------------------------------------
// OS MARCADORES DE OCORRÊNCIA: um desenho por fenômeno, e um lugar só.
// -----------------------------------------------------------------------------
// O QUE HAVIA: todo ponto era o mesmo disco. Sismo, foco de calor, estação de
// ar e hospital só se distinguiam pela cor -- e cor sozinha não sobrevive a um
// mapa de satélite colorido por baixo. Além disso a regra de cor estava
// espalhada: uma no globo, outra no mapa plano, e a legenda em lugar nenhum.
//
// AQUI FICAM AS TRÊS COISAS JUNTAS, e é essa a razão do arquivo:
//
//   1. a REGRA  (que cor, que tamanho, a partir do dado) -- pura, testável;
//   2. o DESENHO (GLSL compartilhado pelos dois motores) -- um glifo por tipo;
//   3. a LEGENDA (o que o símbolo significa) -- gerada da mesma tabela.
//
// Editar a classe de um fenômeno muda o ponto no globo, o ponto no mapa e a
// legenda ao mesmo tempo. Era exatamente isso que faltava.
//
// -----------------------------------------------------------------------------
// POR QUE GLIFO, E NÃO ÍCONE DE IMAGEM
// -----------------------------------------------------------------------------
// Um atlas de PNG precisaria de escala por densidade de tela, ficaria borrado
// ao aproximar e não animaria. O glifo é desenhado por distância no fragmento:
// nítido em qualquer tamanho, anima de graça (o ciclone gira, o sismo pulsa) e
// não custa nem uma requisição.
//
// Todo glifo é desenhado dentro do sprite do ponto, em coordenadas de -1 a 1,
// e todo um tem HALO ESCURO por fora. Sem o halo, um ponto claro sobre o
// deserto do Sentinel-2 desaparece -- foi o que motivou este trabalho.
// -----------------------------------------------------------------------------

/** Os fenômenos que ganham marcador próprio. A ordem é a do código no shader. */
// `grupo` entra NO FIM de propósito: o código do tipo é o índice, e inserir no
// meio renumeraria todos os outros -- inclusive os que já estão escritos no
// `if` encadeado do shader. Ver src/marcadores/agrupamento.ts.
export const TIPOS = ['sismo', 'ar', 'fogo', 'ciclone', 'estacao', 'hospital', 'aviso', 'extremo', 'grupo'] as const;
export type TipoMarcador = (typeof TIPOS)[number];
export const codigoDoTipo = (t: TipoMarcador): number => TIPOS.indexOf(t);

export interface Marcador {
  tipo: TipoMarcador;
  lat: number;
  lng: number;
  /** cor em sRGB 0–1 */
  cor: [number, number, number];
  /** diâmetro do sprite em pixels, antes da escala de tela */
  tamanhoPx: number;
  /** 0–1: fase própria, para os pulsos não baterem todos juntos */
  fase: number;
  /** 0–1: preenchimento do anel medidor (qualidade do ar, força do ciclone) */
  fracao: number;
  rotulo: string;
}

const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);
const hex = (h: string): [number, number, number] =>
  [1, 3, 5].map((k) => parseInt(h.slice(k, k + 2), 16) / 255) as [number, number, number];

/** Fase estável a partir da posição: o mesmo evento pulsa sempre na mesma hora. */
const faseDe = (lat: number, lng: number) => {
  const v = Math.sin(lat * 12.9898 + lng * 78.233) * 43758.5453;
  return v - Math.floor(v);
};

// -----------------------------------------------------------------------------
// SISMO
// -----------------------------------------------------------------------------
// COR POR PROFUNDIDADE e TAMANHO POR MAGNITUDE -- as mesmas regras do recorte
// 3D (`bloco/sismos.ts`), de propósito: o ponto no mapa e o hipocentro no bloco
// são o mesmo evento, e mudar de cor entre as duas telas faria o usuário
// procurar um significado que não existe.

export { corDaProfundidade, raioRelativo } from '../bloco/sismos.ts';
import { corDaProfundidade, raioRelativo } from '../bloco/sismos.ts';

export function marcadorDeSismo(q: { lat: number; lng: number; mag: number; depth: number; place?: string | null }): Marcador {
  const mag = Number.isFinite(q.mag) ? q.mag : 4;
  const prof = Number.isFinite(q.depth) ? q.depth : 10;
  return {
    tipo: 'sismo', lat: q.lat, lng: q.lng,
    cor: corDaProfundidade(prof),
    // 16 px num M4, 64 px num M7,5: a mesma progressão do bloco, em pixels.
    tamanhoPx: Math.min(64, Math.max(12, 16 * raioRelativo(mag))),
    fase: faseDe(q.lat, q.lng),
    // O pulso fica mais forte com a magnitude, e satura: um M8 não pode
    // ocupar a tela inteira só por ser raro (CLAUDE.md, regra 4).
    fracao: clamp01((mag - 2.5) / 5),
    rotulo: `M ${mag.toFixed(1)} · ${prof.toFixed(0)} km${q.place ? ` · ${q.place}` : ''}`,
  };
}

// -----------------------------------------------------------------------------
// QUALIDADE DO AR
// -----------------------------------------------------------------------------
// As faixas são os cortes do AQI da EPA, que é o índice que o dado traz
// (OpenAQ, campo `aqi`). O anel do glifo é um MEDIDOR: a fração preenchida é a
// posição dentro da escala, e por isso o símbolo informa a gravidade mesmo
// para quem não distingue as cores.

export const CLASSES_DE_AR = [
  { ate: 50, nome: 'boa', cor: '#3fb96b' },
  { ate: 100, nome: 'moderada', cor: '#e8c33a' },
  { ate: 150, nome: 'ruim para sensíveis', cor: '#ef8a3c' },
  { ate: 200, nome: 'ruim', cor: '#e8492f' },
  { ate: 300, nome: 'muito ruim', cor: '#8e44ad' },
  { ate: Infinity, nome: 'péssima', cor: '#7d1128' },
] as const;

export function classeDoAr(aqi: number): number {
  const i = CLASSES_DE_AR.findIndex((c) => aqi <= c.ate);
  return i < 0 ? CLASSES_DE_AR.length - 1 : i;
}

export function marcadorDeAr(a: { lat: number; lng: number; aqi: number; nome?: string | null }): Marcador {
  const aqi = Math.max(0, Number.isFinite(a.aqi) ? a.aqi : 0);
  const k = classeDoAr(aqi);
  return {
    tipo: 'ar', lat: a.lat, lng: a.lng,
    cor: hex(CLASSES_DE_AR[k].cor),
    // Cresce um pouco com a gravidade: o ar ruim tem que puxar o olho antes
    // de o usuário ler a cor. Saturado em 300, onde a escala satura.
    tamanhoPx: 20 + 12 * clamp01(aqi / 300),
    fase: faseDe(a.lat, a.lng),
    // Fração DENTRO da escala inteira (0 a 300+), e não da classe: o anel
    // cheio é a pior faixa, e a leitura é comparável entre estações.
    fracao: clamp01(aqi / 300),
    rotulo: `AQI ${aqi.toFixed(0)} · ${CLASSES_DE_AR[k].nome}${a.nome ? ` · ${a.nome}` : ''}`,
  };
}

// -----------------------------------------------------------------------------
// FOCO DE CALOR
// -----------------------------------------------------------------------------
// A potência radiativa (FRP, em MW) varre quatro ordens de grandeza: de 1 MW
// numa queimada de pasto a 5.000 MW num incêndio florestal. Em escala linear,
// tudo abaixo de 100 MW vira o mesmo ponto -- o padrão que a regra 4 do
// CLAUDE.md descreve. Por isso a escala é LOGARÍTMICA.

export const BRASA: [number, string][] = [
  [1, '#b02a10'], [10, '#e0552a'], [50, '#f2933a'], [200, '#ffce5c'], [1000, '#fff3c4'],
];

export function corDoFoco(frp: number): [number, number, number] {
  const f = Math.max(1, frp);
  for (let i = 1; i < BRASA.length; i++) {
    if (f <= BRASA[i][0]) {
      const t = (Math.log10(f) - Math.log10(BRASA[i - 1][0])) / (Math.log10(BRASA[i][0]) - Math.log10(BRASA[i - 1][0]));
      const a = hex(BRASA[i - 1][1]), b = hex(BRASA[i][1]);
      return [0, 1, 2].map((k) => a[k] + (b[k] - a[k]) * t) as [number, number, number];
    }
  }
  return hex(BRASA[BRASA.length - 1][1]);
}

export function marcadorDeFoco(f: { lat: number; lng: number; frp: number }): Marcador {
  const frp = Math.max(0, Number.isFinite(f.frp) ? f.frp : 0);
  return {
    tipo: 'fogo', lat: f.lat, lng: f.lng,
    cor: corDoFoco(frp),
    tamanhoPx: Math.min(34, 12 + 6 * Math.log10(1 + frp)),
    fase: faseDe(f.lat, f.lng),
    fracao: clamp01(Math.log10(1 + frp) / 3),
    rotulo: `${frp.toFixed(0)} MW`,
  };
}

// -----------------------------------------------------------------------------
// CICLONE TROPICAL
// -----------------------------------------------------------------------------
// A escala Saffir-Simpson, pelo vento máximo sustentado em nós. Abaixo de 64 nós
// não é furacão: são depressão e tempestade tropical, e elas têm nome próprio
// porque a diferença importa para quem está embaixo.

export const CLASSES_DE_CICLONE = [
  { ate: 33, nome: 'depressão tropical', cor: '#8fb3c9' },
  { ate: 63, nome: 'tempestade tropical', cor: '#4fd0c0' },
  { ate: 82, nome: 'categoria 1', cor: '#ffe06a' },
  { ate: 95, nome: 'categoria 2', cor: '#ffb03a' },
  { ate: 112, nome: 'categoria 3', cor: '#ff6f3c' },
  { ate: 136, nome: 'categoria 4', cor: '#e8382f' },
  { ate: Infinity, nome: 'categoria 5', cor: '#b3179c' },
] as const;

export function classeDoCiclone(ventoNos: number): number {
  const i = CLASSES_DE_CICLONE.findIndex((c) => ventoNos <= c.ate);
  return i < 0 ? CLASSES_DE_CICLONE.length - 1 : i;
}

export function marcadorDeCiclone(c: { lat: number; lng: number; ventoNos: number; nome?: string | null }): Marcador {
  const v = Math.max(0, Number.isFinite(c.ventoNos) ? c.ventoNos : 0);
  const k = classeDoCiclone(v);
  return {
    tipo: 'ciclone', lat: c.lat, lng: c.lng,
    cor: hex(CLASSES_DE_CICLONE[k].cor),
    // Grande de propósito: um ciclone tem centenas de quilômetros, e o símbolo
    // é a única coisa na tela que representa um objeto desse tamanho.
    tamanhoPx: Math.min(72, 34 + v * 0.28),
    fase: faseDe(c.lat, c.lng),
    fracao: clamp01(v / 140),
    rotulo: `${c.nome ? `${c.nome} · ` : ''}${v.toFixed(0)} nós · ${CLASSES_DE_CICLONE[k].nome}`,
  };
}

/** Sentido de rotação: anti-horário no hemisfério norte (Coriolis). */
export const giroDoCiclone = (lat: number) => (lat >= 0 ? 1 : -1);

// -----------------------------------------------------------------------------
// ESTAÇÃO, HOSPITAL E AVISO
// -----------------------------------------------------------------------------
// Não têm grandeza contínua: são LUGARES. O glifo diz o que são, e o tamanho
// é fixo -- variar tamanho aqui inventaria uma escala que o dado não tem.

export function marcadorDeEstacao(e: { lat: number; lng: number; nome?: string | null }): Marcador {
  return { tipo: 'estacao', lat: e.lat, lng: e.lng, cor: hex('#6fd3ff'), tamanhoPx: 18,
    fase: faseDe(e.lat, e.lng), fracao: 0, rotulo: e.nome ?? 'estação' };
}
export function marcadorDeHospital(h: { lat: number; lng: number; nome?: string | null }): Marcador {
  return { tipo: 'hospital', lat: h.lat, lng: h.lng, cor: hex('#ff8fa8'), tamanhoPx: 18,
    fase: faseDe(h.lat, h.lng), fracao: 0, rotulo: h.nome ?? 'hospital' };
}
export function marcadorDeAviso(a: { lat: number; lng: number; severidade?: number; texto?: string | null }): Marcador {
  const s = clamp01((a.severidade ?? 1) / 3);
  return { tipo: 'aviso', lat: a.lat, lng: a.lng, cor: [1, 0.72 - 0.3 * s, 0.25 - 0.2 * s],
    tamanhoPx: 20 + 8 * s, fase: faseDe(a.lat, a.lng), fracao: s, rotulo: a.texto ?? 'aviso' };
}

// -----------------------------------------------------------------------------
// EXTREMOS DO CAMPO (máximo, mínimo, sela)
// -----------------------------------------------------------------------------
// São os pontos críticos do campo escalar -- o "A" e o "B" de uma carta
// sinótica, e as selas entre eles. No globo eles são pinos espetados na malha
// 3D levantada; no mapa plano não há relevo onde espetar, então viram
// marcador. AS CORES SÃO AS MESMAS, e por isso moram aqui: duas tabelas para o
// mesmo conceito divergem no primeiro dia em que alguém mexer numa só.

export const CORES_DO_EXTREMO = {
  maximo: '#ff5a3c',      // a família quente da rampa de calor
  minimo: '#4aa8ff',
  sela: '#d8c26a',
  degenerado: '#9aa3ad',
} as const;

export type TipoDeExtremo = keyof typeof CORES_DO_EXTREMO;

/**
 * A FORMA vem pelo campo `fracao`, e isto é deliberado: 0 = máximo, 0,5 =
 * sela, 1 = mínimo. O shader lê um número por marcador, e gastar um atributo
 * novo só para o subtipo custaria memória em toda camada que não o usa.
 * Triângulo para cima é máximo, para baixo é mínimo, e o X é a sela -- a
 * convenção de carta sinótica, que não depende de cor.
 */
const FORMA_DO_EXTREMO: Record<TipoDeExtremo, number> = {
  maximo: 0, sela: 0.5, minimo: 1, degenerado: 0.5,
};

export function marcadorDeExtremo(e: {
  lat: number; lng: number; tipo: string; valor?: number; unidade?: string | null;
}): Marcador {
  const tipo = (e.tipo in CORES_DO_EXTREMO ? e.tipo : 'degenerado') as TipoDeExtremo;
  const v = Number.isFinite(e.valor) ? (e.valor as number) : null;
  return {
    tipo: 'extremo', lat: e.lat, lng: e.lng,
    cor: hex(CORES_DO_EXTREMO[tipo]),
    // Fixo: o valor do extremo não é uma escala de tamanho -- quem diz quanto
    // é a rampa do campo, e o marcador só diz ONDE e DE QUE TIPO.
    tamanhoPx: 22,
    fase: faseDe(e.lat, e.lng),
    fracao: FORMA_DO_EXTREMO[tipo],
    rotulo: `${tipo}${v != null ? ` · ${v.toLocaleString('pt-BR', { maximumFractionDigits: 1 })}${e.unidade ? ` ${e.unidade}` : ''}` : ''}`,
  };
}

// -----------------------------------------------------------------------------
// A LEGENDA, da mesma tabela
// -----------------------------------------------------------------------------

export interface ItemDeLegenda { rotulo: string; cor: string; tamanho?: number }
export interface LegendaDeSimbolos {
  tipo: TipoMarcador;
  titulo: string;
  /** o que a COR significa */
  classes: ItemDeLegenda[];
  /** o que o TAMANHO significa, quando significa algo */
  tamanhos: ItemDeLegenda[];
  nota: string;
}

const css = (c: [number, number, number]) =>
  `rgb(${c.map((v) => Math.round(v * 255)).join(',')})`;

export function legendaDe(tipo: TipoMarcador): LegendaDeSimbolos {
  if (tipo === 'sismo') return {
    tipo, titulo: 'Sismos',
    classes: [[10, '0–35 km'], [70, '70 km'], [150, '150 km'], [300, '300 km'], [600, '> 450 km']]
      .map(([km, r]) => ({ rotulo: r as string, cor: css(corDaProfundidade(km as number)) })),
    tamanhos: [4, 5, 6, 7].map((m) => ({ rotulo: `M ${m}`, cor: css(corDaProfundidade(10)),
      tamanho: Math.min(64, Math.max(12, 16 * raioRelativo(m))) })),
    nota: 'Cor = profundidade do hipocentro; tamanho = magnitude. As mesmas regras do recorte 3D.',
  };
  if (tipo === 'ar') return {
    tipo, titulo: 'Qualidade do ar',
    classes: CLASSES_DE_AR.map((c) => ({ rotulo: `${c.nome}${Number.isFinite(c.ate) ? ` · até ${c.ate}` : ' · acima de 300'}`, cor: c.cor })),
    tamanhos: [],
    nota: 'Índice AQI (cortes da EPA). O anel do símbolo mede a posição na escala; o tamanho cresce com a gravidade.',
  };
  if (tipo === 'fogo') return {
    tipo, titulo: 'Focos de calor',
    classes: BRASA.map(([mw, cor]) => ({ rotulo: `${mw} MW`, cor })),
    tamanhos: [10, 100, 1000].map((f) => ({ rotulo: `${f} MW`, cor: css(corDoFoco(f)), tamanho: Math.min(34, 12 + 6 * Math.log10(1 + f)) })),
    nota: 'Potência radiativa do fogo, em escala logarítmica: de 1 MW a 5.000 MW.',
  };
  if (tipo === 'ciclone') return {
    tipo, titulo: 'Ciclones tropicais',
    classes: CLASSES_DE_CICLONE.map((c) => ({ rotulo: c.nome, cor: c.cor })),
    tamanhos: [],
    nota: 'Vento máximo sustentado (escala Saffir-Simpson). O giro do símbolo acompanha o hemisfério.',
  };
  if (tipo === 'extremo') return {
    tipo, titulo: 'Extremos do campo',
    classes: [
      { rotulo: 'máximo', cor: CORES_DO_EXTREMO.maximo },
      { rotulo: 'mínimo', cor: CORES_DO_EXTREMO.minimo },
      { rotulo: 'sela', cor: CORES_DO_EXTREMO.sela },
    ],
    tamanhos: [],
    nota: 'Pontos críticos do campo: triângulo para cima é máximo, para baixo é mínimo, X é sela. As mesmas cores dos pinos na malha 3D.',
  };
  if (tipo === 'estacao') return { tipo, titulo: 'Estações', classes: [{ rotulo: 'estação meteorológica', cor: '#6fd3ff' }], tamanhos: [], nota: 'Medição de superfície, não modelo.' };
  if (tipo === 'hospital') return { tipo, titulo: 'Hospitais', classes: [{ rotulo: 'unidade de saúde', cor: '#ff8fa8' }], tamanhos: [], nota: 'Referência para leitura de risco.' };
  return { tipo, titulo: 'Avisos', classes: [{ rotulo: 'aviso vigente', cor: 'rgb(255,184,64)' }], tamanhos: [], nota: 'Alertas oficiais do INMET.' };
}
