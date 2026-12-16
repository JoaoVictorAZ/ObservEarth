// server/naturalEarth.js
// -----------------------------------------------------------------------------
// O NATURAL EARTH, LIDO UMA VEZ E GUARDADO EM DISCO. (15/10/2026)
// -----------------------------------------------------------------------------
// Captura de 15/10, no painel: "fronteiras indisponíveis (Unexpected
// non-whitespace character after JSON at position 3)". O jsDelivr respondeu
// 200 com o CORPO "429: Too Many Requests" do GitHub -- o JSON.parse leu o
// número 429 e tropeçou nos dois-pontos, na posição 3. O status era 200, e o
// código só conferia o status.
//
// Havia dois leitores (fronteiras.js e geo.js), os dois só em memória: cada
// reinício do servidor baixava de novo todos os arquivos, e um limite de taxa
// na CDN derrubava costa, países e estados de uma vez.
//
// Agora há um só, com três defesas:
//
//   1. DISCO. data/natural-earth/<arquivo>. O dado é versionado pelo projeto
//      Natural Earth e muda uma vez por ano; baixar a cada reinício era só
//      gastar a cota da CDN (CLAUDE.md: "scripts que baixam devem guardar em
//      disco e pular o que já existe").
//   2. VALIDAÇÃO DO CORPO, e não só do status: começa com "{", é JSON, é uma
//      FeatureCollection com lista de feições. Um corpo de erro nunca vai para
//      o disco nem para a memória.
//   3. ESPELHOS. O jsDelivr é o primeiro; se ele falhar, o arquivo vem do
//      raw.githubusercontent.com, que é a origem que a CDN espelha.
// -----------------------------------------------------------------------------

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

export const DIR_NE = () => resolve(process.env.OBS_NE_DIR || join("data", "natural-earth"));

/** Origens do mesmo arquivo, na ordem em que são tentadas. */
export const ESPELHOS = Object.freeze([
  "https://cdn.jsdelivr.net/gh/nvkelso/natural-earth-vector@master/geojson",
  "https://raw.githubusercontent.com/nvkelso/natural-earth-vector/master/geojson",
]);

const mem = new Map();        // arquivo -> GeoJSON
const emCurso = new Map();    // arquivo -> Promise

/**
 * O corpo é um GeoJSON de verdade? Devolve o objeto, ou lança dizendo o que
 * veio no lugar -- os primeiros caracteres, que é onde um "429: Too Many
 * Requests" ou uma página HTML se denunciam.
 */
export function validarGeoJSON(texto, origem = "") {
  const ini = String(texto ?? "").trimStart();
  if (!ini.startsWith("{")) {
    throw new Error(`Natural Earth: resposta não é JSON em ${origem} (começa com ${JSON.stringify(ini.slice(0, 40))})`);
  }
  let gj;
  try { gj = JSON.parse(ini); }
  catch (e) { throw new Error(`Natural Earth: JSON inválido em ${origem} (${e.message})`); }
  if (gj?.type !== "FeatureCollection" || !Array.isArray(gj.features)) {
    throw new Error(`Natural Earth: ${origem} não é uma FeatureCollection`);
  }
  return gj;
}

/** Só para o teste e a sonda: esquece a memória. */
export function esquecerNaturalEarth() { mem.clear(); emCurso.clear(); }

/**
 * O GeoJSON de `arquivo` (ex.: "ne_10m_coastline.geojson"): memória, disco,
 * e por fim a rede, espelho por espelho. `fetchImpl` é injetável para teste.
 */
export function lerNaturalEarth(fetchImpl, arquivo, dir = DIR_NE()) {
  if (mem.has(arquivo)) return Promise.resolve(mem.get(arquivo));
  if (emCurso.has(arquivo)) return emCurso.get(arquivo);
  const p = (async () => {
    const caminho = join(dir, arquivo);
    if (existsSync(caminho)) {
      try {
        const gj = validarGeoJSON(readFileSync(caminho, "utf8"), caminho);
        mem.set(arquivo, gj);
        return gj;
      } catch {
        // Arquivo corrompido em disco: cai para a rede e é reescrito.
      }
    }
    const erros = [];
    for (const base of ESPELHOS) {
      const url = `${base}/${arquivo}`;
      try {
        const r = await fetchImpl(url, { signal: AbortSignal.timeout(60000) });
        if (!r.ok) throw new Error(`HTTP ${r.status} em ${url}`);
        const texto = await r.text();
        const gj = validarGeoJSON(texto, url);
        mkdirSync(dir, { recursive: true });
        // Gravação atômica: um processo interrompido no meio não deixa meio
        // arquivo que a próxima leitura tomaria por inteiro.
        const tmp = `${caminho}.${process.pid}.tmp`;
        writeFileSync(tmp, texto);
        renameSync(tmp, caminho);
        mem.set(arquivo, gj);
        return gj;
      } catch (e) {
        // O endereço vai junto: "fetch failed | fetch failed" não diz qual
        // espelho caiu, nem que foram dois.
        const msg = e instanceof Error ? e.message : String(e);
        erros.push(msg.includes(url) ? msg : `${new URL(base).host}: ${msg}`);
      }
    }
    throw new Error(erros.join(" | "));
  })().finally(() => emCurso.delete(arquivo));
  emCurso.set(arquivo, p);
  return p;
}

/** O nome do arquivo a partir de uma URL antiga (…/geojson/<arquivo>). */
export const arquivoDe = (url) => String(url).split("/").pop();
