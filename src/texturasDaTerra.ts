// src/texturasDaTerra.ts
// -----------------------------------------------------------------------------
// AS TEXTURAS GLOBAIS DA TERRA, SERVIDAS PELO PRÓPRIO APLICATIVO. (26/09/2026)
// -----------------------------------------------------------------------------
// Vinham do unpkg.com, um CDN de terceiros, a cada carregamento. E o globo
// dependia delas para MUITO mais que o fundo: `criarMapaBase` só roda depois
// que as quatro chegam (ver applySuperficie em src/globe.ts). Uma falha do CDN
// -- lentidão, bloqueio de rede, limite de taxa -- deixava o globo sem o mapa
// de base de 10 m: aproximar não trazia detalhe nenhum, e o único sinal era um
// aviso no console. Medido na bancada: sem rede para o unpkg, `mapaBase` fica
// nulo e nenhum tile de base é pedido.
//
// Os arquivos são os mesmos de node_modules/three-globe/example/img (pacote
// MIT; imagens da NASA, domínio público), copiados para public/texturas: o
// `exports` do three-globe não deixa importá-los pelo nome do pacote.
// -----------------------------------------------------------------------------

export const TEXTURAS_DA_TERRA = {
  day: '/texturas/earth-blue-marble.jpg',
  night: '/texturas/earth-night.jpg',
  bump: '/texturas/earth-topology.png',
  stars: '/texturas/night-sky.png',
  water: '/texturas/earth-water.png',
} as const;
