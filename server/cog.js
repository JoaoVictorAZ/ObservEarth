// server/cog.js
// -----------------------------------------------------------------------------
// LER UM COG PELA FAIXA, SEM BAIXAR O ARQUIVO. (14/10/2026)
// -----------------------------------------------------------------------------
// Um Cloud Optimized GeoTIFF é um GeoTIFF comum com duas promessas: o índice
// (cabeçalho e diretório de tags) vem no COMEÇO do arquivo, e os dados vêm em
// blocos. As duas juntas permitem ler uma janela com duas ou três requisições
// `Range` em vez de baixar o arquivo inteiro.
//
// O número que motivou isto: o Copernicus DEM GLO-30 tem 42 MB por grau
// quadrado. O Brasil tem ~700 graus quadrados, ou seja ~29 GB para ter o país
// em disco — e numa sessão se olha um punhado de lugares. Com faixa, o custo
// é o bloco de 1024×1024 que a janela toca: ~1,5 MB comprimido, reaproveitado
// por todos os tiles de terreno dos 29 km seguintes.
//
// -----------------------------------------------------------------------------
// POR QUE A FONTE É SÍNCRONA E A BUSCA É SEPARADA
// -----------------------------------------------------------------------------
// O decodificador de `server/geotiff.js` é síncrono de ponta a ponta, e com
// razão: ele serve o GEBCO, que mora em disco, e transformá-lo em assíncrono
// para acomodar uma fonte nova mudaria toda a cadeia que já funciona.
//
// A saída é separar BUSCAR de LER. `garantir(faixas)` é assíncrono e traz os
// bytes; `ler(pos, n)` é síncrono e devolve o que já está à mão. Quem usa
// chama `prepararJanela` antes de `janela`, e o decodificador nem fica sabendo.
//
// O CABEÇALHO tem um problema de galinha e ovo: só dá para saber quais faixas
// pedir depois de ler o diretório de tags, que está numa faixa. Resolvido com
// tentativa e erro explícito: busca-se um pedaço generoso do começo, tenta-se
// abrir, e se o leitor pedir um byte que não veio ele lança um erro COM a
// faixa que falta — que é então buscada, e tenta-se de novo. Em COG isso
// converge na primeira ou na segunda tentativa.
// -----------------------------------------------------------------------------

import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync, mkdirSync, renameSync } from "node:fs";
import { join, dirname, resolve } from "node:path";
import { GeoTiff } from "./geotiff.js";

/** Onde os pedaços ficam. Dado de elevação não muda: não há validade. */
export const RAIZ_COG = resolve(process.env.OBS_COG_DIR || join("data", "cog"));

/** Quanto do começo se busca de uma vez para achar o diretório de tags. */
export const CABECA_BYTES = 256 * 1024;

/**
 * Faixas separadas por menos que isto viram UMA requisição.
 *
 * Blocos vizinhos de um COG costumam estar encostados no arquivo, e três
 * requisições de 1,5 MB com 8 kB de buraco entre elas custam três idas e
 * voltas de rede para economizar 16 kB. 256 kB é o ponto em que o byte jogado
 * fora passa a custar mais que a viagem.
 */
const COSTURA_BYTES = 256 * 1024;

const nomeCurto = (url) => createHash("sha1").update(url).digest("hex").slice(0, 16);

export class FonteRemota {
  constructor(url, { fetchImpl = fetch, medir = (fn) => fn(), raiz = RAIZ_COG } = {}) {
    this.nome = url;
    this.url = url;
    this.fetchImpl = fetchImpl;
    this.medir = medir;
    this.dir = join(raiz, nomeCurto(url));
    this.tamanho = Infinity;
    /** faixas já em memória, como { ini, fim, buf }, em ordem de início */
    this.faixas = [];
    this.bytesBuscados = 0;
    this.requisicoes = 0;
  }

  ler(pos, n) {
    for (const f of this.faixas) {
      if (pos >= f.ini && pos + n <= f.fim) return f.buf.subarray(pos - f.ini, pos - f.ini + n);
    }
    // Erro COM a faixa que falta: é o que permite a abertura por tentativa.
    throw Object.assign(new Error(`COG: faixa ausente ${pos}+${n}`), { faixaAusente: [pos, n] });
  }

  temFaixa(ini, n) {
    return this.faixas.some((f) => ini >= f.ini && ini + n <= f.fim);
  }

  /** @param {[number, number][]} faixas pares [início, comprimento] */
  async garantir(faixas) {
    const faltando = faixas
      .filter(([ini, n]) => n > 0 && !this.temFaixa(ini, n))
      .map(([ini, n]) => [ini, ini + n])
      .sort((a, b) => a[0] - b[0]);
    if (!faltando.length) return;

    // Costura: faixas quase encostadas viram uma requisição só.
    const juntas = [faltando[0].slice()];
    for (const [ini, fim] of faltando.slice(1)) {
      const ultima = juntas[juntas.length - 1];
      if (ini - ultima[1] <= COSTURA_BYTES) ultima[1] = Math.max(ultima[1], fim);
      else juntas.push([ini, fim]);
    }

    for (const [ini, fim] of juntas) await this.buscar(ini, fim - ini);
  }

  async buscar(ini, n) {
    const arquivo = join(this.dir, `${ini}_${n}.bin`);
    if (existsSync(arquivo)) {
      this.guardar(ini, readFileSync(arquivo));
      return;
    }
    const r = await this.medir(() => this.fetchImpl(this.url, {
      headers: { Range: `bytes=${ini}-${ini + n - 1}` },
      signal: AbortSignal.timeout(60000),
    }));
    if (r.status !== 206 && r.status !== 200) throw new Error(`COG: HTTP ${r.status} em ${this.url}`);
    // `Content-Range: bytes 0-262143/42695944` dá o tamanho do arquivo de
    // graça, e sem ele o leitor não sabe onde o raster termina.
    const cr = r.headers.get("content-range");
    if (cr) {
      const total = Number(cr.split("/")[1]);
      if (Number.isFinite(total)) this.tamanho = total;
    }
    const buf = Buffer.from(await r.arrayBuffer());
    this.requisicoes++;
    this.bytesBuscados += buf.length;
    // 200 em vez de 206: o servidor ignorou o Range e mandou o arquivo todo.
    this.guardar(r.status === 200 ? 0 : ini, buf);
    try {
      mkdirSync(dirname(arquivo), { recursive: true });
      const tmp = `${arquivo}.${process.pid}.tmp`;
      writeFileSync(tmp, buf);
      renameSync(tmp, arquivo);
    } catch { /* o cache em disco é conveniência, não requisito */ }
  }

  guardar(ini, buf) {
    this.faixas.push({ ini, fim: ini + buf.length, buf });
    this.faixas.sort((a, b) => a.ini - b.ini);
  }

  fechar() { this.faixas = []; }
}

/**
 * Abre um COG remoto e devolve o leitor pronto.
 *
 * As tentativas existem por causa do galinha-e-ovo do cabeçalho: um arquivo
 * com muitos blocos pode guardar a tabela de deslocamentos depois dos
 * CABECA_BYTES iniciais, e só o próprio leitor sabe dizer onde ela está.
 */
export async function abrirCogRemoto(url, opc = {}) {
  const fonte = new FonteRemota(url, opc);
  await fonte.garantir([[0, CABECA_BYTES]]);
  for (let tentativa = 0; tentativa < 6; tentativa++) {
    try {
      return new GeoTiff(fonte);
    } catch (e) {
      if (!e.faixaAusente) throw e;
      const [ini, n] = e.faixaAusente;
      await fonte.garantir([[ini, Math.max(n, 64 * 1024)]]);
    }
  }
  throw new Error(`COG: cabeçalho não converge em ${url}`);
}
