/** Coordenadas públicas de referência. Não usam localização do usuário. */
export const TERRAIN_SCENARIOS = [
  { id: 'planicie', label: 'Planície — Amazônia', lat: -3, lng: -60, ladoKm: 60 },
  { id: 'montanha', label: 'Montanha — Himalaia', lat: 27.98, lng: 86.92, ladoKm: 60 },
  { id: 'costa', label: 'Costa — Rio de Janeiro', lat: -22.95, lng: -43.18, ladoKm: 60 },
  { id: 'oceano', label: 'Oceano — Pacífico', lat: -20, lng: -130, ladoKm: 60 },
  { id: 'antimeridiano', label: 'Antimeridiano — Pacífico equatorial', lat: 0, lng: 179.9, ladoKm: 60 },
  { id: 'mercator', label: 'Limite Mercator — Ártico', lat: 85, lng: 20, ladoKm: 60 },
] as const;
export const TERRAIN_PROTOCOL = {
  version: 1, viewport: { width: 960, height: 600 }, dpr: 1, quality: 'medio' as const, exaggeration: 14,
  seconds: 60, repetitions: 3,
  path: '0–10 s parado; 10–20 zoom; 20–30 rotação; 30–40 pan; 40–50 movimento rápido; 50–60 parado',
  cache: 'Primeira passagem observada, sem limpeza de cache; passagens seguintes são revisitas. Cache servidor não controlado.',
};
