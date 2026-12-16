// src/terrain/core/urlTerreno.ts
// O endereço do tile de elevação, num lugar só. (27/09/2026)
//
// O `?b=2` é a VERSÃO DO CONTEÚDO: desde o GEBCO (server/gebco.js) a mesma
// rota passa a devolver o mar misturado, e os tiles antigos estavam no cache
// do navegador com validade de 7 dias. Trocar a URL uma vez os aposenta; dali
// em diante a rota revalida (Cache-Control: no-cache + ETag).
export const VERSAO_DO_TERRENO = 2;
export const urlDoTerreno = (z: number, y: number, x: number) => `/api/terrain/${z}/${y}/${x}?b=${VERSAO_DO_TERRENO}`;
