// src/campoTiles.ts
// -----------------------------------------------------------------------------
// O CAMPO DO GFS EM TILES, do lado do navegador. (15/10/2026)
// -----------------------------------------------------------------------------
// Ver server/campoTiles.js para o porquê. Aqui fica o que os DOIS motores
// precisam concordar: a fonte (tamanho do tile e nível máximo) e o endereço.
// O campo continua chegando como uma URL pronta (`/api/fields/<id>?date&hour`),
// que é o contrato do painel com os motores; este módulo a lê.
// -----------------------------------------------------------------------------

import type { FonteDeTiles, Tile } from "./tiles.ts";

/** Igual a NIVEL_MAX_CAMPO e PX_CAMPO em server/campoTiles.js. */
export const FONTE_CAMPO: FonteDeTiles = Object.freeze({ tilePx: 256, nivelMax: 16 });

export interface CampoEmTiles {
  campo: string;
  date: string;
  hour: string;
}

/** `/api/fields/temp2m?date=2026-10-15&hour=3` -> { campo, date, hour }; outra coisa -> null. */
export function lerUrlDeCampo(url: string): CampoEmTiles | null {
  const m = /^\/api\/fields\/([A-Za-z0-9_]+)(?:\?(.*))?$/.exec(url);
  if (!m) return null;
  const q = new URLSearchParams(m[2] ?? "");
  return { campo: m[1], date: q.get("date") ?? "", hour: q.get("hour") ?? "" };
}

/** A chave que identifica a camada: muda o campo, a data ou a hora, mudam os tiles. */
export const chaveDoCampo = (c: CampoEmTiles) => `${c.campo}|${c.date}|${c.hour}`;

export function urlDoTileDeCampo(c: CampoEmTiles, t: Pick<Tile, "z" | "y" | "x">): string {
  const q = new URLSearchParams();
  if (c.date) q.set("date", c.date);
  if (c.hour) q.set("hour", c.hour);
  const s = q.toString();
  return `/api/fields/${c.campo}/tile/${t.z}/${t.y}/${t.x}${s ? `?${s}` : ""}`;
}
