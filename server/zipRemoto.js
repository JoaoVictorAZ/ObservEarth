// server/zipRemoto.js
// -----------------------------------------------------------------------------
// UM ARQUIVO DE DENTRO DE UM ZIP REMOTO, SEM BAIXAR O ZIP. (14/10/2026)
// -----------------------------------------------------------------------------
// O FABDEM — o Copernicus DEM com floresta e construção removidas, que é a
// fonte que mais se aproxima do CHÃO em floresta tropical — é publicado pela
// Universidade de Bristol em zips de 10° por 10°. Cada zip tem 2,1 GB e dentro
// dele estão 100 GeoTIFFs de 1°.
//
// Parecia inacessível, e não é: o servidor responde 206 a `Range`, e o formato
// ZIP guarda o índice (o diretório central) NO FIM do arquivo. Então dá para
// ler o membro que interessa em cinco requisições — o fim para achar o
// diretório, o diretório, o cabeçalho local e os dados — em vez de 2,1 GB.
// Medido em 14/10/2026: 18,3 MB e ~31 s para o grau S04W061 da Amazônia.
//
// NÃO é um leitor de ZIP de propósito geral. Ele faz exatamente o que esta
// fonte pede e recusa o resto com a razão, pela mesma política de
// server/geotiff.js: nunca ler errado em silêncio.
//
// Limite conhecido: ZIP64. Um zip acima de 4 GB guarda os deslocamentos num
// registro estendido que este leitor não procura, e ele recusa em vez de ler o
// campo truncado. Os zips do FABDEM têm 2,1 GB, abaixo do limite.
// -----------------------------------------------------------------------------

import { inflateRawSync } from "node:zlib";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, writeFileSync, renameSync } from "node:fs";
import { join, dirname, resolve } from "node:path";

export const RAIZ_ZIP = resolve(process.env.OBS_COG_DIR || join("data", "cog"));

/** Assinatura do fim do diretório central (EOCD). */
const EOCD = Buffer.from([0x50, 0x4b, 0x05, 0x06]);
/** O comentário do zip cabe em 65.535 bytes; a EOCD tem 22. */
const CAUDA = 66000;

const curto = (s) => createHash("sha1").update(s).digest("hex").slice(0, 16);

async function faixa(fetchImpl, medir, url, ini, n) {
  const r = await medir(() => fetchImpl(url, {
    headers: { Range: `bytes=${ini}-${ini + n - 1}` },
    signal: AbortSignal.timeout(180000),
  }));
  if (r.status !== 206) throw new Error(`ZIP: HTTP ${r.status} (sem suporte a Range?) em ${url}`);
  const buf = Buffer.from(await r.arrayBuffer());
  const cr = r.headers.get("content-range");
  const total = cr ? Number(cr.split("/")[1]) : NaN;
  return { buf, total };
}

/**
 * Acha a entrada de `nome` no diretório central de um zip remoto.
 *
 * `nome` é casado por conter, e não por igualdade: os zips do FABDEM guardam
 * os membros na raiz, mas um zip reempacotado pode pô-los numa pasta, e exigir
 * o caminho exato quebraria por um prefixo.
 */
export async function acharNoZipRemoto(url, nome, { fetchImpl = fetch, medir = (fn) => fn() } = {}) {
  const { total } = await faixa(fetchImpl, medir, url, 0, 1);
  if (!Number.isFinite(total)) throw new Error(`ZIP: servidor não informou o tamanho de ${url}`);
  const ini = Math.max(0, total - CAUDA);
  const { buf } = await faixa(fetchImpl, medir, url, ini, Math.min(CAUDA, total));
  const i = buf.lastIndexOf(EOCD);
  if (i < 0) throw new Error("ZIP: fim do diretório central não encontrado");

  const entradas = buf.readUInt16LE(i + 10);
  const cdTam = buf.readUInt32LE(i + 12);
  const cdOff = buf.readUInt32LE(i + 16);
  if (cdOff === 0xffffffff || cdTam === 0xffffffff || entradas === 0xffff) {
    throw new Error("ZIP: formato ZIP64 não suportado");
  }

  const cd = (await faixa(fetchImpl, medir, url, cdOff, cdTam)).buf;
  let p = 0;
  while (p + 46 <= cd.length && cd.readUInt32LE(p) === 0x02014b50) {
    const nLen = cd.readUInt16LE(p + 28), eLen = cd.readUInt16LE(p + 30), cLen = cd.readUInt16LE(p + 32);
    const membro = cd.toString("latin1", p + 46, p + 46 + nLen);
    if (membro.includes(nome)) {
      return {
        nome: membro,
        metodo: cd.readUInt16LE(p + 10),
        comprimido: cd.readUInt32LE(p + 20),
        cru: cd.readUInt32LE(p + 24),
        local: cd.readUInt32LE(p + 42),
      };
    }
    p += 46 + nLen + eLen + cLen;
  }
  return null;
}

/**
 * Baixa UM membro e devolve o caminho dele em disco.
 *
 * Em disco, e não em memória: o membro é um GeoTIFF de ~18 MB que o leitor de
 * `server/geotiff.js` abre por janela, e guardá-lo em arquivo faz a segunda
 * sessão não tocar a rede. Dado de elevação não muda — não há validade.
 */
export async function membroDeZipRemoto(url, nome, { fetchImpl = fetch, medir = (fn) => fn(), raiz = RAIZ_ZIP } = {}) {
  const caminho = join(raiz, "zip", curto(url), nome.replace(/[^A-Za-z0-9_.-]/g, "_"));
  if (existsSync(caminho)) return caminho;

  const e = await acharNoZipRemoto(url, nome, { fetchImpl, medir });
  if (!e) throw new Error(`ZIP: membro ${nome} não está em ${url}`);
  if (e.metodo !== 0 && e.metodo !== 8) throw new Error(`ZIP: compressão ${e.metodo} não suportada`);

  // O cabeçalho LOCAL repete nome e extra com tamanhos PRÓPRIOS, que podem
  // diferir dos do diretório central — ler o dado pelo tamanho do diretório
  // central é um erro clássico, e dá um arquivo deslocado por alguns bytes.
  const cab = (await faixa(fetchImpl, medir, url, e.local, 30)).buf;
  if (cab.readUInt32LE(0) !== 0x04034b50) throw new Error("ZIP: cabeçalho local inválido");
  const salto = 30 + cab.readUInt16LE(26) + cab.readUInt16LE(28);

  const dados = (await faixa(fetchImpl, medir, url, e.local + salto, e.comprimido)).buf;
  const bytes = e.metodo === 8 ? inflateRawSync(dados) : dados;
  if (e.cru && bytes.length !== e.cru) {
    throw new Error(`ZIP: ${nome} saiu com ${bytes.length} bytes, o índice diz ${e.cru}`);
  }

  mkdirSync(dirname(caminho), { recursive: true });
  const tmp = `${caminho}.${process.pid}.tmp`;
  writeFileSync(tmp, bytes);
  renameSync(tmp, caminho);
  return caminho;
}
