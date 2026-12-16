// server/respostaBin.js
// -----------------------------------------------------------------------------
// OS TILES VETORIAIS SAEM COMPRIMIDOS. (14/10/2026)
// -----------------------------------------------------------------------------
// As camadas vetoriais do OpenStreetMap são, de longe, o que mais pesa na rede
// deste aplicativo -- mais que a imagem de satélite, porque o JPEG já vem
// comprimido e elas não vinham. Medido em 14/10/2026, sobre São Paulo:
//
//   /api/estradas/11/1291/1517   257.048 B  ->  109.167 B   (58% menor)
//   /api/estradas/9/322/379      111.428 B  ->   52.291 B   (53%)
//   /api/areas/7/80/94           146.668 B  ->   62.537 B   (57%)
//   /api/areas/9/322/379         122.700 B  ->   49.923 B   (59%)
//
// E comprime tão bem por uma razão estrutural: o formato é uma sequência de
// coordenadas quantizadas em inteiro, com os bytes altos quase constantes
// dentro de um tile. É o mesmo motivo pelo qual o filtro "Sub" do PNG funciona
// (ver server/png.js) -- dado numérico vizinho é dado numérico parecido.
//
// NÍVEL 4, e não 9. Medido no mesmo tile de 257 kB: o nível 9 entrega 0,4%
// menos byte e custa 17,1 ms contra 5,9 ms. Numa vista de quinze tiles isso
// seria 170 ms de CPU do servidor para economizar um kilobyte.
//
// O PISO DE 1 kB existe porque gzip TEM cabeçalho: um tile de fronteira vazio
// de 50 bytes sai com 74 depois de comprimido. Abaixo do piso, passa direto.
// -----------------------------------------------------------------------------

import { gzipSync } from "node:zlib";

/** Medido: 58% de redução a 5,9 ms; o nível 9 dá 0,4% a mais por 3x o tempo. */
export const NIVEL_GZIP = 4;
/** Abaixo disto o cabeçalho do gzip custa mais do que ele economiza. */
export const MINIMO_GZIP = 1024;

/**
 * Memória do que já foi comprimido, por chave de tile.
 *
 * O navegador guarda o tile por uma semana (`Cache-Control`), então repetição
 * vem de outra aba, de outro cliente ou de um reinício do navegador -- e nesses
 * casos recomprimir os mesmos 257 kB é trabalho jogado fora. O teto existe
 * porque isto é memória do processo, não cache de verdade: 240 tiles
 * comprimidos de ~50 kB são ~12 MB, da ordem do cache de memória que o resto
 * do servidor já usa.
 */
const memo = new Map();
export const TETO_MEMO = 240;

/**
 * E O TETO TEM QUE SER DE BYTES TAMBEM. (15/10/2026)
 *
 * 240 entradas foi um numero pensado para tile vetorial, que tem dezenas de
 * kilobytes -- cerca de 12 MB no total. Quando a grade de vento entrou aqui a
 * conta deixou de valer: UM campo comprimido tem 3,9 MB, e 240 deles seriam
 * quase um gigabyte de memoria do processo. Os dois tetos valem juntos, e o
 * que estourar primeiro manda.
 */
export const TETO_MEMO_BYTES = 16 * 1024 * 1024;
let memoBytes = 0;

/** Só para teste e diagnóstico. */
export const tamanhoDoMemo = () => memo.size;
export const bytesDoMemo = () => memoBytes;
export const limparMemo = () => { memo.clear(); memoBytes = 0; };

/** O cliente aceita gzip? */
export const aceitaGzip = (req) =>
  String(req?.headers?.["accept-encoding"] ?? "").includes("gzip");

/**
 * Comprime se valer a pena, e devolve o que deve ir no corpo.
 *
 * Puro de propósito -- a decisão (comprimir ou não) é testável sem subir o
 * express, que é a regra do projeto para tudo que decide custo.
 */
export function corpoBinario(buf, { aceita = true, chave = null } = {}) {
  if (!aceita || !Buffer.isBuffer(buf) || buf.length < MINIMO_GZIP) {
    return { corpo: buf, gzip: false };
  }
  if (chave && memo.has(chave)) return { corpo: memo.get(chave), gzip: true };
  const gz = gzipSync(buf, { level: NIVEL_GZIP });
  // Se o gzip não ajudou (dado já comprimido), manda o original: o cliente
  // não paga a descompressão por nada.
  if (gz.length >= buf.length) return { corpo: buf, gzip: false };
  if (chave && gz.length <= TETO_MEMO_BYTES) {
    // O mais antigo sai primeiro: a vista que está na tela é a mais recente.
    // Despeja por ENTRADA e por BYTE, até os dois tetos caberem.
    while (memo.size >= TETO_MEMO || memoBytes + gz.length > TETO_MEMO_BYTES) {
      const velha = memo.keys().next().value;
      if (velha === undefined) break;
      memoBytes -= memo.get(velha).length;
      memo.delete(velha);
    }
    memo.set(chave, gz);
    memoBytes += gz.length;
  }
  return { corpo: gz, gzip: true };
}

/**
 * Envia um tile binário, comprimido quando o cliente aceita.
 *
 * `chave` é a identidade do tile (rota + z/y/x). Sem ela a compressão continua
 * funcionando, só não é lembrada.
 */
export function enviarBinario(req, res, buf, { chave = null, maxAge = 604800, tipo = "application/octet-stream" } = {}) {
  const { corpo, gzip } = corpoBinario(buf, { aceita: aceitaGzip(req), chave });
  res.set("Content-Type", tipo);
  res.set("Cache-Control", `public, max-age=${maxAge}`);
  // VARY É OBRIGATÓRIO aqui: sem ele um proxy no caminho pode servir a versão
  // comprimida a um cliente que não a pediu, e o leitor binário do navegador
  // receberia bytes de gzip achando que são coordenadas.
  res.set("Vary", "Accept-Encoding");
  if (gzip) res.set("Content-Encoding", "gzip");
  return res.end(corpo);
}
