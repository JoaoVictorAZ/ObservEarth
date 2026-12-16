// test/natural-earth.mjs
// -----------------------------------------------------------------------------
// O NATURAL EARTH NÃO PODE MAIS CAIR POR UM "429" COM STATUS 200. (15/10/2026)
// -----------------------------------------------------------------------------
// Captura de 15/10: "fronteiras indisponíveis (Unexpected non-whitespace
// character after JSON at position 3)". O jsDelivr devolveu 200 com o corpo
// "429: Too Many Requests". Ver server/naturalEarth.js.
// -----------------------------------------------------------------------------

import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, existsSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { lerNaturalEarth, validarGeoJSON, esquecerNaturalEarth, ESPELHOS } from "../server/naturalEarth.js";

let n = 0, mal = 0;
const ok = async (nome, fn) => {
  try { await fn(); n++; console.log("  ok  " + nome); }
  catch (e) { mal++; console.log("  X   " + nome + " :: " + e.message); }
};

const GJ = JSON.stringify({ type: "FeatureCollection", features: [{ type: "Feature", properties: {}, geometry: { type: "LineString", coordinates: [[0, 0], [1, 1]] } }] });
const resposta = (corpo, status = 200) => ({ ok: status >= 200 && status < 300, status, text: async () => corpo });
const dir = mkdtempSync(join(tmpdir(), "ne-"));

console.log("\no corpo é conferido, não só o status");

await ok("o corpo '429: Too Many Requests' com status 200 é recusado, e a mensagem diz o que veio", () => {
  assert.throws(() => validarGeoJSON("429: Too Many Requests", "cdn"), /não é JSON.*429: Too Many Requests/);
});

await ok("HTML de erro e JSON que não é FeatureCollection também", () => {
  assert.throws(() => validarGeoJSON("<html>rate limited</html>", "cdn"), /não é JSON/);
  assert.throws(() => validarGeoJSON('{"message":"Not Found"}', "cdn"), /FeatureCollection/);
});

console.log("\nespelho e disco");

await ok("o primeiro espelho devolve o 429 disfarçado: o segundo serve, e o arquivo vai para o disco", async () => {
  esquecerNaturalEarth();
  const pedidos = [];
  const f = async (url) => { pedidos.push(url); return url.startsWith(ESPELHOS[0]) ? resposta("429: Too Many Requests") : resposta(GJ); };
  const gj = await lerNaturalEarth(f, "ne_10m_coastline.geojson", dir);
  assert.equal(gj.features.length, 1);
  assert.equal(pedidos.length, 2, `pedidos: ${pedidos.join(", ")}`);
  assert.ok(existsSync(join(dir, "ne_10m_coastline.geojson")), "não gravou em disco");
});

await ok("com o arquivo em disco, o servidor reiniciado não toca a rede", async () => {
  esquecerNaturalEarth();
  let pedidos = 0;
  const gj = await lerNaturalEarth(async () => { pedidos++; return resposta(GJ); }, "ne_10m_coastline.geojson", dir);
  assert.equal(pedidos, 0);
  assert.equal(gj.type, "FeatureCollection");
});

await ok("arquivo corrompido em disco é refeito da rede", async () => {
  esquecerNaturalEarth();
  writeFileSync(join(dir, "ne_50m_coastline.geojson"), "429: Too Many Requests");
  let pedidos = 0;
  const gj = await lerNaturalEarth(async () => { pedidos++; return resposta(GJ); }, "ne_50m_coastline.geojson", dir);
  assert.equal(pedidos, 1);
  assert.equal(gj.features.length, 1);
  assert.ok(readFileSync(join(dir, "ne_50m_coastline.geojson"), "utf8").startsWith("{"));
});

await ok("todos os espelhos falhando: o erro diz o que cada um respondeu, e nada vai para o disco", async () => {
  esquecerNaturalEarth();
  const f = async (url) => (url.startsWith(ESPELHOS[0]) ? resposta("429: Too Many Requests") : resposta("", 503));
  await assert.rejects(lerNaturalEarth(f, "ne_110m_coastline.geojson", dir), /429: Too Many Requests.*HTTP 503/s);
  assert.ok(!existsSync(join(dir, "ne_110m_coastline.geojson")));
});

await ok("pedidos simultâneos do mesmo arquivo fazem UMA ida à rede", async () => {
  esquecerNaturalEarth();
  let pedidos = 0;
  const f = async () => { pedidos++; await new Promise((r) => setTimeout(r, 20)); return resposta(GJ); };
  await Promise.all([1, 2, 3].map(() => lerNaturalEarth(f, "ne_50m_admin_1_states_provinces_lines.geojson", dir)));
  assert.equal(pedidos, 1);
});

rmSync(dir, { recursive: true, force: true });
console.log(mal ? `\n  ${mal} FALHA(S)\n` : `\n  ${n} verificacoes\n`);
process.exit(mal ? 1 : 0);
