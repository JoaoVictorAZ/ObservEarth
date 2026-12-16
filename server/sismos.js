// server/sismos.js
// -----------------------------------------------------------------------------
// O CATÁLOGO SÍSMICO DE UMA REGIÃO, PARA O RECORTE 3D.
// -----------------------------------------------------------------------------
// A rota /api/quakes serve o globo: o dia, o mundo, só a superfície. O recorte
// precisa de outra coisa -- DÉCADAS de uma região só, e a PROFUNDIDADE, que é a
// dimensão que o bloco tem e o mapa não (docs/ROTEIRO.md, E9).
//
// Por que CSV e não GeoJSON: no norte do Chile (500 km de lado) são 6.544
// eventos M>=2,5 desde 1976. Em GeoJSON isso passa de 9 MB; em CSV, ~1 MB.
//
// Por que DUAS chamadas: a de /count diz quantos eventos existem de verdade, e
// a de /query traz os MAIORES até o teto. Sem a contagem, o painel não teria
// como dizer "mostrando 5.000 de 9.800" -- e esconder o corte é mentir sobre o
// catálogo.
//
// Por que 1976 e M>=2,5: o catálogo ComCat é global e heterogêneo. Antes dos
// anos 70 a rede era esparsa; abaixo de ~M2,5 só há registro onde a rede
// local é densa (EUA, Japão). O painel escreve os dois cortes.
// -----------------------------------------------------------------------------

export const DESDE = "1976-01-01";
export const MAGNITUDE_MINIMA = 2.5;
export const TETO_EVENTOS = 5000;
const BASE = "https://earthquake.usgs.gov/fdsnws/event/1";

/** Parâmetros da consulta, com a caixa validada. Lança em caixa inválida. */
export function consultaDaCaixa({ s, w, n, e }) {
  const v = [s, w, n, e].map(Number);
  if (v.some((x) => !Number.isFinite(x))) throw new Error("caixa inválida: s, w, n, e obrigatórios");
  const [sul, oeste, norte, leste] = v;
  if (!(sul < norte) || sul < -90 || norte > 90) throw new Error("latitudes inválidas");
  if (!(oeste < leste) || leste - oeste > 30) throw new Error("longitudes inválidas (lado máximo 30°)");
  // Arredondar faz a mesma região, pedida duas vezes, cair na mesma chave de
  // cache -- o painel recalcula a caixa em ponto flutuante a cada abertura.
  const r = (x) => x.toFixed(3);
  return `minlatitude=${r(sul)}&maxlatitude=${r(norte)}&minlongitude=${r(oeste)}&maxlongitude=${r(leste)}`
    + `&starttime=${DESDE}&minmagnitude=${MAGNITUDE_MINIMA}&eventtype=earthquake`;
}

export const urlDaContagem = (q) => `${BASE}/count?${q}`;
export const urlDosEventos = (q) => `${BASE}/query?format=csv&orderby=magnitude&limit=${TETO_EVENTOS}&${q}`;

/** Uma linha de CSV, respeitando campos entre aspas ("12 km NE of Calama, Chile"). */
function campos(linha) {
  const out = []; let cur = "", aspas = false;
  for (let i = 0; i < linha.length; i++) {
    const c = linha[i];
    if (aspas) {
      if (c === '"' && linha[i + 1] === '"') { cur += '"'; i++; }
      else if (c === '"') aspas = false;
      else cur += c;
    } else if (c === '"') aspas = true;
    else if (c === ",") { out.push(cur); cur = ""; }
    else cur += c;
  }
  out.push(cur);
  return out;
}

/**
 * CSV do FDSN do USGS para a lista compacta do recorte.
 * Colunas lidas pelo NOME do cabeçalho, não pela posição: o USGS já
 * acrescentou colunas ao formato antes.
 */
export function lerCsvDoUsgs(texto) {
  const linhas = texto.split(/\r?\n/).filter((l) => l.trim());
  if (!linhas.length) return [];
  const cab = campos(linhas[0]);
  const col = (nome) => { const k = cab.indexOf(nome); if (k < 0) throw new Error(`CSV do USGS sem a coluna ${nome}`); return k; };
  const kT = col("time"), kLa = col("latitude"), kLo = col("longitude"), kP = col("depth"), kM = col("mag"), kL = col("place"), kId = col("id");
  const out = [];
  for (let i = 1; i < linhas.length; i++) {
    const f = campos(linhas[i]);
    const lat = Number(f[kLa]), lng = Number(f[kLo]), mag = Number(f[kM]), tempo = Date.parse(f[kT]);
    // Profundidade ausente existe no catálogo (eventos antigos). Sem ela o
    // evento não tem lugar no subsolo, e não se inventa um: fica fora.
    const prof = f[kP] === "" ? NaN : Number(f[kP]);
    if (![lat, lng, mag, prof, tempo].every(Number.isFinite)) continue;
    out.push({ id: f[kId], lat, lng, profKm: prof, mag, lugar: f[kL] || null, tempo });
  }
  return out;
}
