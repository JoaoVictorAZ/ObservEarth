# Atribuição das fontes de dados

O código deste repositório está sob a licença MIT (ver `LICENSE`). **Os dados
não.** Cada fonte tem os seus próprios termos, e algumas **exigem** atribuição
visível de quem publica qualquer coisa feita com elas.

Se você for hospedar este app, publicar uma imagem gerada por ele ou usar os
dados num trabalho, esta página é a sua lista de obrigações.

---

## Exigem atribuição

> **OpenStreetMap entra agora também como ÁREA.** Além das estradas, o backend
> serve unidade de conservação, terra indígena, uso e cobertura do solo e
> hidrografia pela rota `/api/areas`, dos mesmos tiles do OpenFreeMap. A
> obrigação de atribuição e de *share-alike* da ODbL (abaixo) vale igual.

### EOX Sentinel-2 cloudless — mapa de base do globo e do mapa plano

Mosaico global sem nuvens montado a partir de imagens Copernicus Sentinel-2,
com ~10 m de resolução. É a imagem de fundo dos dois modos, servida em tiles
pelo backend (`/api/base/satelite`) e guardada em disco.

- Texto exigido: Sentinel-2 cloudless 2025 — <https://s2maps.eu> by EOX IT
  Services GmbH (contém dados Copernicus Sentinel modificados)
- Licença: **CC BY-NC-SA 4.0** — uso NÃO COMERCIAL, com atribuição e mesma
  licença em obras derivadas. <https://creativecommons.org/licenses/by-nc-sa/4.0/>

> A licença não comercial é a restrição mais forte de todo este arquivo, e ela
> vale para o projeto inteiro enquanto esta base for a padrão. Uso comercial
> exige trocar de mosaico (as versões de 2016 são CC BY 4.0) ou licenciar com a
> EOX. A atribuição aparece na barra de status do aplicativo.

### Copernicus DEM GLO-30 — fonte de altitude opcional (`OBS_DEM=copernicus`)

Modelo digital de superfície global a 30 m, derivado do TanDEM-X, publicado
pela ESA e espelhado na AWS Open Data (`copernicus-dem-30m`). O backend o lê
por faixa de HTTP, sem baixar o arquivo de 42 MB por grau (`server/cog.js`).

- Texto exigido: © DLR e.V. 2010–2014 e © Airbus Defence and Space GmbH
  2014–2018, fornecido sob a licença COPDEM da ESA.
- Registro AWS: <https://registry.opendata.aws/copernicus-dem/>
- Licença: uso livre, inclusive comercial, com a atribuição acima.

### FABDEM V1-2 — fonte de altitude opcional (`OBS_DEM=fabdem`)

O Copernicus GLO-30 com floresta e construção REMOVIDAS, pela Universidade de
Bristol. É a única fonte desta lista que entrega o CHÃO, e não a copa: medido
em 14/10/2026 sobre floresta fechada perto de Manaus, ela derruba a rugosidade
aparente do terreno de 7,5 m para 2,9 m.

- Citação exigida: Hawker, L., Uhe, P., Paulo, L., Sosa, J., Savage, J.,
  Sampson, C., Neal, J. (2022). *A 30 m global map of elevation with forests
  and buildings removed.* Environmental Research Letters.
- Dados: <https://data.bris.ac.uk/data/dataset/s5hqmjcdj8yo2ibzi9b4ew3sn>
- Licença: **CC BY-NC-SA 4.0** — uso NÃO COMERCIAL. É a mesma restrição do
  Sentinel-2 cloudless, então ligá-la não aperta nada que já não esteja
  apertado.

### Mapzen Terrain Tiles — relevo e batimetria

Tiles de elevação servidos pela AWS Open Data (`elevation-tiles-prod`).
Agregam vários levantamentos públicos, entre eles SRTM, GMTED e batimetria
oceânica.

- Termos e texto de atribuição: <https://github.com/tilezen/joerd/blob/master/docs/attribution.md>
- Registro AWS: <https://registry.opendata.aws/terrain-tiles/>

> A lista de créditos varia conforme a região exibida, porque cada área vem de
> um levantamento diferente. Consulte o documento acima antes de publicar: ele é
> a fonte oficial do texto exigido, e este arquivo não substitui a leitura dele.

### Open-Meteo — previsão, reanálise, sondagem e correntes

Usado na sonda do clique, nas séries históricas, no perfil vertical, na
comparação entre modelos e nas correntes oceânicas.

- Licença: CC BY 4.0
- Site: <https://open-meteo.com/>

Os dados subjacentes são de terceiros e têm créditos próprios: **ERA5** do
ECMWF/Copernicus, **ICON** do DWD, **GFS** do NOAA, e as correntes do
**Copernicus Marine Service (SMOC)**.

---

## Pedem reconhecimento

### Texturas globais da Terra (public/texturas)

Blue Marble, luzes noturnas, topografia e máscara de água, na versão
distribuída com o pacote `three-globe` (licença MIT, Vasco Asturiano). As
imagens de origem são da NASA (Visible Earth / Earth Observatory), de domínio
público. Servidas localmente desde 26/09/2026: ver `src/texturasDaTerra.ts`.

### OpenStreetMap, via OpenFreeMap (estradas)

As estradas do mapa 2D e do globo vêm dos tiles vetoriais do OpenFreeMap
(esquema OpenMapTiles), com dados do OpenStreetMap. Atribuição exigida:
"OpenFreeMap © OpenMapTiles. Dados © colaboradores do OpenStreetMap" (ODbL).
Ver `server/estradas.js`.

### GEBCO_2026 Grid (batimetria)

GEBCO Bathymetric Compilation Group 2026 (2026). The GEBCO_2026 Grid - a
continuous terrain model for oceans and land at 15 arc-second intervals.
doi:10.5285/4f68d5c7-45eb-f999-e063-7086abc036fa. Domínio público. Os GeoTIFFs
são baixados à mão para `data/gebco/`; o servidor troca o mar dos tiles
Terrarium (ETOPO1) pelo GEBCO onde há cobertura. Ver `server/gebco.js`.

### USGS Slab2 (placa em subducção)

Hayes, G., 2018, Slab2 - A Comprehensive Subduction Zone Geometry Model:
U.S. Geological Survey data release, https://doi.org/10.5066/F7PV6JNV.
Dado do governo dos EUA, de domínio público. Os arquivos `.xyz` de cada região
são baixados manualmente do ScienceBase para `data/slab2/` (o site fica atrás de
uma verificação contra robôs). Ver `server/slab2.js`.

### NASA GIBS — imagens de satélite e reanálise

Global Imagery Browse Services, parte do ESDIS da NASA. É a origem de todas as
camadas de satélite e de reanálise MERRA-2 e GEOS.

- Documentação: <https://nasa-gibs.github.io/gibs-api-docs/>
- Site: <https://worldview.earthdata.nasa.gov/>

A NASA pede reconhecimento do uso das imagens e dos serviços do GIBS/ESDIS.
Confira o texto vigente na documentação antes de publicar.

### NASA FIRMS — focos de calor

Fire Information for Resource Management System, sensor VIIRS a 375 m.

- <https://firms.modaps.eosdis.nasa.gov/>

---

## Domínio público

Sem obrigação formal, mas creditar é o mínimo de honestidade.

- **USGS Earthquake Hazards Program** — sismos ao vivo. <https://earthquake.usgs.gov/>
- **NOAA / NCEP** — modelo GFS, obtido em GRIB2 pelo NOMADS. <https://nomads.ncep.noaa.gov/>
- **Natural Earth** — fronteiras e rótulos. <https://www.naturalearthdata.com/>
- **OpenAQ** — qualidade do ar. <https://openaq.org/>

---

## Bibliotecas

three.js, globe.gl, React, Vite, Zustand, Radix UI, lucide-react, cmdk e
`@mlc-ai/web-llm`, cada uma sob a sua própria licença — ver `package.json` e
`node_modules/<pacote>/LICENSE`.

---

## Uma observação sobre o que este arquivo NÃO é

Isto é um mapa das obrigações, não parecer jurídico. Os termos de cada serviço
mudam, e quem publica é responsável por conferir a versão vigente nos links
acima. Em caso de dúvida entre o que está escrito aqui e o que está na fonte,
**a fonte vence**.
