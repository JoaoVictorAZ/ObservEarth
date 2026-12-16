

/** como o dado é desenhado — espelha o `render` de server/fields.js */
export type Encoding = "suave" | "faixas" | "particulas" | "linhas" | "pontos" | "malha";

/**
 * Um SLOT é um recurso escasso do globo. Camadas do mesmo slot competem;
 * camadas de slots diferentes compõem.
 */
export type Slot = "raster" | "flow" | "vector" | "marks" | "relevo";

export interface Family {
  id: string;
  /** título curto — o painel não tem largura para frase */
  title: string;
  /** o que este grupo É, em uma linha, para quem nunca viu */
  nature: string;
  encoding: Encoding;
  slot: Slot;
  /** true = rádio (um por vez). false = interruptor (livre) */
  exclusive: boolean;
  /** cor de identificação do grupo, em token — nunca hex cravado */
  accent: string;
}


export const FAMILIES: Family[] = [
  {
    id: "campo",
    title: "Campo contínuo",
    nature: "Varia suavemente em todo ponto — temperatura, orvalho, umidade, pressão.",
    encoding: "suave",
    slot: "raster",
    exclusive: true,
    accent: "var(--fam-campo)",
  },
  {
    id: "classe",
    title: "Campo em classes",
    nature: "Ocorre em células com borda, ou tem limiar de decisão — chuva, nuvem, estresse térmico.",
    encoding: "faixas",
    slot: "raster",
    exclusive: true,
    accent: "var(--fam-classe)",
  },
  {
    id: "escoamento",
    title: "Escoamento",
    nature: "Tem direção e persiste no tempo — vento, correntes oceânicas.",
    encoding: "particulas",
    slot: "flow",
    exclusive: false,
    accent: "var(--fam-escoamento)",
  },
  {
    id: "estrutura",
    title: "Estrutura",
    nature: "A informação está na forma da curva — isóbaras, frentes.",
    encoding: "linhas",
    slot: "vector",
    exclusive: false,
    accent: "var(--fam-estrutura)",
  },
  {
    id: "analise",
    // Esta família não mostra dado: mostra CONTA feita sobre dado. A distinção
    // merece um grupo próprio porque a regra de leitura é outra — a altura da
    // malha é uma escolha de visualização, e não uma grandeza medida, ao
    // contrário de tudo que está nas outras famílias.
    title: "Análise",
    nature: "Não é o dado, é uma conta feita sobre ele — relevo do campo, mínimos, máximos e selas.",
    encoding: "malha",
    slot: "relevo",
    exclusive: false,
    accent: "var(--fam-analise)",
  },
  {
    id: "ocorrencia",
    title: "Ocorrências",
    nature: "Eventos e estações em pontos discretos — sismos, focos de calor, monitoramento.",
    encoding: "pontos",
    slot: "marks",
    exclusive: false,
    accent: "var(--fam-ocorrencia)",
  },
];

export const familyOf = (id: string) => FAMILIES.find((f) => f.id === id) ?? null;

/** Frase curta que explica a regra do grupo. */
export function ruleOf(f: Family): string {
  return f.exclusive
    ? "um por vez — dividem o mesmo plano de imagem"
    : "combinam livremente, inclusive com um campo";
}

/** Mapeamento de camadas existentes para a taxonomia. */
export interface LayerEntry {
  id: string;
  label: string;
  family: string;
  /** unidade física, quando houver — parte da leitura, não decoração */
  unit?: string;
  /** procedência curta */
  source?: string;
}

export const OVERLAY_LAYERS: LayerEntry[] = [
  { id: "wind", label: "Vento à superfície", family: "escoamento", unit: "m/s", source: "GFS 0,25°" },
  { id: "hycom", label: "Correntes oceânicas", family: "escoamento", unit: "m/s", source: "HYCOM" },
  { id: "isobars", label: "Isóbaras", family: "estrutura", unit: "hPa", source: "GFS · PRMSL" },
  { id: "quakes", label: "Sismos", family: "ocorrencia", unit: "M", source: "USGS" },
  { id: "fires", label: "Focos de calor", family: "ocorrencia", unit: "MW", source: "VIIRS 375 m" },
  { id: "openaq", label: "Qualidade do ar", family: "ocorrencia", unit: "µg/m³", source: "OpenAQ" },
  { id: "hospitals", label: "Hospitais", family: "ocorrencia", source: "OSM" },
  // A ÚNICA CAMADA DE MEDIÇÃO DIRETA DO APLICATIVO. Todo o resto é modelo
  // (GFS, ERA5, reanálise) ou satélite; aqui são termômetros, num lugar, com
  // número de série. Sem unidade: uma estação não é uma grandeza, é um ponto
  // onde se mede — e é por isso que ela não entra na régua.
  { id: "estacoes", label: "Estações do INMET", family: "ocorrencia", source: "INMET · rede automática" },
  { id: "relevo", label: "Relevo e batimetria", family: "estrutura", unit: "m", source: "Mapzen · SRTM/GEBCO" },
  // A ÚNICA CAMADA DE ÁREA do aplicativo, e a primeira que afirma um LIMITE
  // JURÍDICO em vez de uma medida: unidade de conservação, terra indígena, uso
  // e cobertura do solo. Sem unidade, de propósito -- "protegido" é classe,
  // não grandeza. Ver server/areas.js e src/areasBin.ts.
  { id: "areas", label: "Áreas protegidas e uso do solo", family: "estrutura", source: "OSM · OpenFreeMap" },
  { id: "malha", label: "Malha 3D do campo", family: "analise", source: "GFS · valores brutos" },
  // A única camada do app que não mostra medida, e sim risco declarado por
  // autoridade. Sem unidade de propósito: severidade é classe, não grandeza.
  { id: "avisos", label: "Avisos meteorológicos", family: "ocorrencia", source: "INMET · Alert-AS" },
  { id: "oni", label: "Fase do ENSO (ONI)", family: "analise", unit: "°C", source: "NOAA · CPC" },
];

/** campos escalares do GFS, repartidos pela codificação que o servidor usa */
export const FIELD_FAMILY: Record<string, string> = {
  temp2m: "campo",
  dew2m: "campo",
  rh2m: "campo",
  prmsl: "campo",
  cloud: "classe",
  precip: "classe",
  wbgt: "classe",
};
