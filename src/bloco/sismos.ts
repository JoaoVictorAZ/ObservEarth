// src/bloco/sismos.ts
// -----------------------------------------------------------------------------
// OS SISMOS DO RECORTE: onde, a que profundidade, de que tamanho. (E9)
// -----------------------------------------------------------------------------
// Praticamente todo mapa sísmico descarta a profundidade. O bloco 3D já tem
// subsolo, e é isso que ele mostra que o mapa não mostra: numa zona de
// subducção, os hipocentros desenham a placa mergulhando (zona de
// Benioff-Wadati). Este arquivo é a parte PURA -- contas e cores --, testada
// sem navegador em test/bloco-sismos.mjs. O desenho está em
// terrain/adapters/camadaSismos.ts.
// -----------------------------------------------------------------------------

export interface Sismo {
  id: string;
  lat: number; lng: number;
  /** profundidade do hipocentro, km abaixo do nível do mar (convenção do USGS) */
  profKm: number;
  mag: number;
  lugar: string | null;
  /** ms desde 1970 */
  tempo: number;
}

export interface CatalogoDoRecorte {
  /** eventos que o catálogo tem na caixa -- pode ser maior que eventos.length */
  total: number;
  eventos: Sismo[];
  desde: string;
  magnitudeMinima: number;
  teto: number;
}

/**
 * As três classes de profundidade da sismologia (rasos até 70 km,
 * intermediários até 300 km, profundos até ~700 km). Não são escolha estética:
 * cada faixa corresponde a um mecanismo -- crosta e contato entre placas,
 * placa descendo no manto, e a transição de fase que cessa perto de 700 km.
 */
export const CLASSES_DE_PROFUNDIDADE = [
  { nome: 'rasos', ateKm: 70, cor: '#e8492f' },
  { nome: 'intermediários', ateKm: 300, cor: '#e8c33a' },
  { nome: 'profundos', ateKm: Infinity, cor: '#3d8fe0' },
] as const;

/**
 * Rampa contínua de profundidade para os pontos. Os três pontos de ancoragem
 * batem com as cores das classes nos seus centros, e a legenda do painel usa
 * as mesmas paradas -- uma tabela só.
 */
export const PARADAS_DA_PROFUNDIDADE: [number, string][] = [
  [0, '#f2553a'], [35, '#e8492f'], [70, '#f08a24'], [150, '#e8c33a'],
  [300, '#58c27a'], [450, '#3d8fe0'], [700, '#7a52d1'],
];

const hex = (h: string) => [1, 3, 5].map((k) => parseInt(h.slice(k, k + 2), 16) / 255);

/** Cor sRGB (0–1) da profundidade, interpolada entre as paradas. */
export function corDaProfundidade(km: number): [number, number, number] {
  const p = PARADAS_DA_PROFUNDIDADE;
  if (!(km > p[0][0])) return hex(p[0][1]) as [number, number, number];
  for (let i = 1; i < p.length; i++) if (km <= p[i][0]) {
    const t = (km - p[i - 1][0]) / (p[i][0] - p[i - 1][0]), a = hex(p[i - 1][1]), b = hex(p[i][1]);
    return [0, 1, 2].map((k) => a[k] + (b[k] - a[k]) * t) as [number, number, number];
  }
  return hex(p[p.length - 1][1]) as [number, number, number];
}

export function classeDaProfundidade(km: number): number {
  return CLASSES_DE_PROFUNDIDADE.findIndex((c) => km <= c.ateKm);
}

/**
 * Raio relativo do ponto pela magnitude, com M4 = 1.
 *
 * A energia cresce 10^1,5 por grau, e desenhar isso em área faria um M7 cobrir
 * o recorte e um M3 sumir. 1,6 por grau é a escolha dos mapas do USGS (raio
 * aproximadamente linear em M, na prática): um M7 fica ~4x o M4, e ainda se
 * lê a posição dos dois. Saturado nas pontas para o raro não roubar a escala
 * (CLAUDE.md, regra 4).
 */
export function raioRelativo(mag: number): number {
  return Math.min(5, Math.max(0.45, 1.6 ** (mag - 4)));
}

/** Faixas de magnitude do histograma do painel. */
export const FAIXAS_DE_MAGNITUDE = [
  { rotulo: '< 4', ate: 4 }, { rotulo: '4–5', ate: 5 }, { rotulo: '5–6', ate: 6 },
  { rotulo: '6–7', ate: 7 }, { rotulo: '≥ 7', ate: Infinity },
] as const;

export interface ResumoSismico {
  n: number;
  total: number;
  /** a lista é um corte do catálogo (os maiores até o teto) */
  cortado: boolean;
  maior: Sismo | null;
  maisRecente: Sismo | null;
  maisProfundo: Sismo | null;
  porProfundidade: number[];
  porMagnitude: number[];
  profMedianaKm: number | null;
  /** fração dos eventos abaixo de 70 km -- o indicador de subducção */
  fracaoAbaixoDe70: number;
  /** eventos por ano no período, do catálogo inteiro (total, não n) */
  porAno: number;
}

export function resumirSismos(c: CatalogoDoRecorte, agora = Date.now()): ResumoSismico {
  const e = c.eventos;
  const porProfundidade = CLASSES_DE_PROFUNDIDADE.map(() => 0);
  const porMagnitude = FAIXAS_DE_MAGNITUDE.map(() => 0);
  let maior: Sismo | null = null, maisRecente: Sismo | null = null, maisProfundo: Sismo | null = null;
  for (const s of e) {
    porProfundidade[classeDaProfundidade(s.profKm)]++;
    porMagnitude[FAIXAS_DE_MAGNITUDE.findIndex((f) => s.mag < f.ate)]++;
    if (!maior || s.mag > maior.mag) maior = s;
    if (!maisRecente || s.tempo > maisRecente.tempo) maisRecente = s;
    if (!maisProfundo || s.profKm > maisProfundo.profKm) maisProfundo = s;
  }
  const prof = e.map((s) => s.profKm).sort((a, b) => a - b);
  const anos = Math.max(1, (agora - Date.parse(`${c.desde}T00:00:00Z`)) / (365.25 * 86400e3));
  return {
    n: e.length, total: c.total, cortado: c.total > e.length, maior, maisRecente, maisProfundo,
    porProfundidade, porMagnitude,
    profMedianaKm: prof.length ? prof[prof.length >> 1] : null,
    fracaoAbaixoDe70: e.length ? (porProfundidade[1] + porProfundidade[2]) / e.length : 0,
    porAno: c.total / anos,
  };
}

/**
 * A frase de leitura do recorte. É o que a pessoa pergunta ao ver os pontos,
 * e a resposta depende de UM número: quanto da sismicidade é profunda.
 * Os limiares são descritivos, não diagnóstico -- e o texto diz isso.
 */
export function leituraDoRecorte(r: ResumoSismico): string {
  if (!r.total) return 'Nenhum sismo no catálogo para este recorte. Longe das bordas de placa isso é comum: o interior da placa quase não acumula deformação.';
  if (r.n < 10) return 'Poucos eventos para descrever um padrão.';
  if (r.fracaoAbaixoDe70 >= 0.2) return `${Math.round(100 * r.fracaoAbaixoDe70)}% dos eventos estão abaixo de 70 km. Sismos profundos assim só existem onde uma placa desce no manto: gire o bloco de lado para ver o plano inclinado que eles formam.`;
  return `A sismicidade é rasa (${Math.round(100 * (1 - r.fracaoAbaixoDe70))}% acima de 70 km): crosta e falhas próximas da superfície, sem placa mergulhando sob o recorte.`;
}

/** Web Mercator (EPSG:3857), em metros -- a mesma projeção dos tiles do terreno. */
export function mercator(lng: number, lat: number): [number, number] {
  const R = 6378137, f = Math.max(-85.0511, Math.min(85.0511, lat)) * Math.PI / 180;
  return [R * lng * Math.PI / 180, R * Math.log(Math.tan(Math.PI / 4 + f / 2))];
}
