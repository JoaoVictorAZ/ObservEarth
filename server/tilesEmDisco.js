// server/tilesEmDisco.js
// -----------------------------------------------------------------------------
// TILES DE IMAGEM EM DISCO: baixar uma vez, servir sempre.
// -----------------------------------------------------------------------------
// O cache do servidor (`cached` + SQLite) não guarda Buffer, e o de memória
// tem 120 entradas -- uma tela de mapa de base passa disso sozinha. Sem disco,
// cada reinício do servidor voltaria a baixar os mesmos tiles do provedor, o
// que fere a regra do projeto de ficar dentro de 1/4 da cota (CLAUDE.md).
//
// Um arquivo por tile, no caminho do próprio tile. Mosaico anual não muda:
// não há validade, e trocar o ano muda o diretório.
// -----------------------------------------------------------------------------

import { mkdirSync, existsSync, readFileSync, writeFileSync, renameSync } from "node:fs";
import { join, dirname, resolve, sep } from "node:path";

export const RAIZ_TILES = resolve(process.env.OBS_TILES_DIR || join("data", "tiles"));

/** Pedidos em andamento: dois clientes pedindo o mesmo tile baixam uma vez só. */
const emVoo = new Map();

/**
 * O tile em `relativo` (ex.: "s2-2025/13/5167/6069.jpg"), do disco ou baixado.
 * `baixar` só é chamado quando o arquivo não existe, e deve devolver um Buffer.
 */
export async function tileEmDisco(relativo, baixar, raiz = RAIZ_TILES) {
  const caminho = resolve(raiz, relativo);
  // Nada fora da raiz: o caminho vem de parâmetros de URL.
  if (!caminho.startsWith(resolve(raiz) + sep)) throw new Error("caminho de tile inválido");
  if (existsSync(caminho)) return readFileSync(caminho);
  if (emVoo.has(caminho)) return emVoo.get(caminho);
  const p = (async () => {
    const buf = await baixar();
    if (!Buffer.isBuffer(buf) || !buf.length) throw new Error("tile vazio");
    mkdirSync(dirname(caminho), { recursive: true });
    // Grava num temporário e renomeia: um servidor derrubado no meio da escrita
    // não deixa um JPEG pela metade que seria servido para sempre.
    const tmp = `${caminho}.${process.pid}.tmp`;
    writeFileSync(tmp, buf);
    renameSync(tmp, caminho);
    return buf;
  })();
  emVoo.set(caminho, p);
  try { return await p; } finally { emVoo.delete(caminho); }
}
