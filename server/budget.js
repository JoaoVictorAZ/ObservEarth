
export const PROVIDERS = {
  "open-meteo": {
    label: "Open-Meteo",
    free: 10000,          // limite documentado para uso nao comercial
    share: 0.25,          // -> 2.500 chamadas/dia
    freeHour: 5000,
    freeMinute: 600,
    note: "Sem chave. Limites por dia, hora e minuto. CC BY 4.0 exige atribuição.",
  },
  "nasa-gibs": {
    label: "NASA GIBS",
    free: 40000,          // sem teto rigido publicado; adotamos um teto proprio
    share: 0.25,          // -> 10.000 requisicoes/dia
    note: "Sem chave. Servico de imagem; cache de 6 h reduz a quase nada.",
  },
  usgs: {
    label: "USGS Earthquakes",
    free: 20000,          // sem teto publicado; teto conservador proprio
    share: 0.25,          // -> 5.000
    note: "Sem chave. Feed GeoJSON.",
  },
  "nasa-firms": {
    label: "NASA FIRMS",
    free: 4320,           // 5.000 transacoes por 10 min -> teto pratico diario
    share: 0.25,          // -> 1.080
    freeMinute: 500,
    note: "Exige MAP_KEY gratuita. Limite por janela de 10 minutos.",
  },
  "noaa-nhc": {
    label: "NOAA / National Hurricane Center",
    free: 4000,           // sem teto publicado; teto conservador proprio
    share: 0.25,          // -> 1.000
    note: "Sem chave. Tempestades ativas do Atlantico e Pacifico Leste. Cache de 15 min: os avisos saem de 3 em 3 horas.",
  },
  "eox-s2cloudless": {
    label: "EOX Sentinel-2 cloudless",
    free: 40000,          // sem teto publicado; uso justo, nao comercial
    share: 0.25,          // -> 10.000 tiles/dia
    note: "Sem chave. Mosaico Sentinel-2 sem nuvens, 10 m. CC BY-NC-SA 4.0: uso nao comercial, atribuicao exigida. Cache de 30 dias: o mosaico anual nao muda.",
  },
  "mapzen-terrain": {
    label: "Mapzen Terrain Tiles (AWS Open Data)",
    free: 40000,          // sem teto publicado; teto conservador proprio
    share: 0.25,          // -> 10.000 tiles/dia
    note: "Sem chave. Elevacao e batimetria em PNG terrarium. Cache de 7 dias: o relevo nao muda. Atribuicao exigida.",
  },
  "nasa-power": {
    label: "NASA POWER",
    free: 5000,
    share: 0.25,          // -> 1.250
    note: "Sem chave. Usado para radiacao e series climatologicas.",
  },
  inmet: {
    label: "INMET Alert-AS",
    free: 8640,           // sem teto publicado; teto proprio de 1 chamada/10s
    share: 0.25,          // -> 2.160/dia
    note:
      "Sem chave. Feed RSS de avisos meteorologicos. O canal declara dominio " +
      "publico com reproducao permitida mediante citacao da fonte. Cache de " +
      "10 min: aviso e a unica camada em que estar velho e problema de seguranca.",
  },
  openfreemap: {
    label: "OpenFreeMap (tiles vetoriais do OpenStreetMap)",
    free: 40000,          // sem teto publicado ("sem limite"); teto conservador proprio
    share: 0.25,          // -> 10.000 tiles/dia
    note:
      "Sem chave. Estradas do OpenStreetMap (camada transportation do " +
      "OpenMapTiles). ODbL: atribuicao exigida. Em disco para sempre por " +
      "versao do planeta: cada tile e baixado uma vez.",
  },
  "noaa-cpc": {
    label: "NOAA Climate Prediction Center",
    free: 2000,           // sem teto publicado; teto conservador proprio
    share: 0.25,          // -> 500/dia
    note:
      "Sem chave. Arquivo de texto do indice ONI, atualizado uma vez por mes. " +
      "Cache de 6 h reduz o consumo real a algumas chamadas por dia.",
  },
};

import { loadUsage, saveUsage } from "./store.js";

const state = new Map();   // provider -> { day, used, denied, lastAt, hour, minute }

function utcDay() {
  return new Date().toISOString().slice(0, 10);
}

function slot(provider) {
  const now = Date.now();
  const day = utcDay();
  const hourKey = Math.floor(now / 3600e3);
  const minKey = Math.floor(now / 60e3);

  let s = state.get(provider);
  if (!s || s.day !== day) {

    let restored = null;
    try { restored = loadUsage(provider, day); } catch { /* disco indisponivel */ }
    s = {
      day,
      used: restored?.used ?? 0,
      denied: restored?.denied ?? 0,
      lastAt: restored?.lastAt ?? null,
      hourKey, hourUsed: 0,     // janelas curtas nao precisam sobreviver ao boot:
      minKey, minUsed: 0,       // reiniciar leva mais tempo que a janela inteira
    };
    state.set(provider, s);
  }
  // janelas deslizantes: zeram sozinhas quando viram
  if (s.hourKey !== hourKey) { s.hourKey = hourKey; s.hourUsed = 0; }
  if (s.minKey !== minKey) { s.minKey = minKey; s.minUsed = 0; }
  return s;
}

/** teto efetivo do provedor numa janela: limite x fracao permitida */
export function capOf(provider, window = "day") {
  const p = PROVIDERS[provider];
  if (!p) return Infinity;
  const base =
    window === "hour" ? p.freeHour :
    window === "minute" ? p.freeMinute : p.free;
  if (!base) return Infinity;
  return Math.floor(base * p.share);
}

/** primeira janela estourada, ou null se ha orcamento em todas */
function blocked(provider, n) {
  const s = slot(provider);
  if (s.used + n > capOf(provider, "day")) return "dia";
  if (s.hourUsed + n > capOf(provider, "hour")) return "hora";
  if (s.minUsed + n > capOf(provider, "minute")) return "minuto";
  return null;
}

/** ha orcamento para mais `n` chamadas em TODAS as janelas? */
export function canSpend(provider, n = 1) {
  if (!PROVIDERS[provider]) return true;
  return blocked(provider, n) === null;
}

/** registra consumo; devolve false se estourou (e nao consome) */
export function spend(provider, n = 1) {
  if (!PROVIDERS[provider]) return true;
  const s = slot(provider);
  const hit = blocked(provider, n);
  if (hit) {
    s.denied += n;
    persist(provider, s);
    return false;
  }
  s.used += n;
  s.hourUsed += n;
  s.minUsed += n;
  s.lastAt = new Date().toISOString();
  persist(provider, s);
  return true;
}

/** grava o total do dia; falha de disco nunca derruba a chamada */
function persist(provider, s) {
  try { saveUsage(provider, s.day, s.used, s.denied, s.lastAt); } catch { /* segue */ }
}

/** qual janela bloqueou — usado na mensagem de erro */
export function blockedWindow(provider, n = 1) {
  return PROVIDERS[provider] ? blocked(provider, n) : null;
}


export async function metered(provider, n, fn) {
  const win = blockedWindow(provider, n);
  if (!spend(provider, n)) {
    const p = PROVIDERS[provider];
    const err = new Error(
      `orçamento por ${win} de ${p?.label ?? provider} atingido ` +
      `(${capOf(provider, win === "dia" ? "day" : win === "hora" ? "hour" : "minute")} chamadas = ` +
      `${Math.round((p?.share ?? 0) * 100)}% do limite gratuito nessa janela)`
    );
    err.code = "BUDGET_EXCEEDED";
    err.window = win;
    err.status = 429;
    throw err;
  }
  return fn();
}

/** relatorio para a interface e para diagnostico */
export function report() {
  const out = [];
  for (const [id, p] of Object.entries(PROVIDERS)) {
    const s = slot(id);
    const cap = capOf(id);
    out.push({
      id,
      label: p.label,
      freeLimit: p.free,
      sharePct: Math.round(p.share * 100),
      cap,
      used: s.used,
      hour: p.freeHour ? { cap: capOf(id, "hour"), used: s.hourUsed } : null,
      minute: p.freeMinute ? { cap: capOf(id, "minute"), used: s.minUsed } : null,
      remaining: Math.max(0, cap - s.used),
      usedPctOfCap: cap ? +((s.used / cap) * 100).toFixed(1) : 0,
      usedPctOfFree: p.free ? +((s.used / p.free) * 100).toFixed(2) : 0,
      denied: s.denied,
      lastAt: s.lastAt,
      note: p.note,
    });
  }
  return { day: utcDay(), providers: out };
}


export function resetUsage(provider) {
  const day = utcDay();
  const ids = provider ? [provider] : Object.keys(PROVIDERS);
  for (const id of ids) {
    state.delete(id);
    try { saveUsage(id, day, 0, 0, null); } catch { /* sem disco, so memoria */ }
  }
  return ids;
}

export function registerBudgetRoutes(app) {
  app.get("/api/budget", (_req, res) => res.json({ ok: true, ...report() }));

  app.post("/api/budget/reset", (req, res) => {
    const p = req.query.provider ? String(req.query.provider) : null;
    if (p && !PROVIDERS[p]) {
      return res.status(404).json({ ok: false, error: `provedor desconhecido: ${p}` });
    }
    const cleared = resetUsage(p);
    console.log(`[budget] consumo zerado: ${cleared.join(", ")}`);
    res.json({ ok: true, cleared, ...report() });
  });
}
