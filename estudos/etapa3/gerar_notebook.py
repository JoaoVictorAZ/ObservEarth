"""Gera o notebook técnico do MVP a partir dos snapshots da etapa 1."""
import base64
import gzip
import hashlib
from pathlib import Path

import nbformat as nb

PASTA = Path(__file__).resolve().parent
DADOS = PASTA.parent / "etapa1" / "dados"
FOGO = (DADOS / "mapbiomas_fogo" / "area_queimada_biomas.csv").read_bytes()
ONI = (DADOS / "fontes_publicas" / "noaa_oni.txt").read_bytes()


def codificar(dados):
    return base64.b64encode(gzip.compress(dados, mtime=0)).decode("ascii")


def main():
    livro = nb.v4.new_notebook()
    celulas = []

    def md(texto):
        celulas.append(nb.v4.new_markdown_cell(texto.strip()))

    def codigo(texto):
        celulas.append(nb.v4.new_code_cell(texto.strip()))

    md("""
# MVP — Análise de Dados e Boas Práticas

## ObservEarth — Fogo e variabilidade climática nos biomas brasileiros

**Versão de trabalho** · 16/12/2026

Autoria e matrícula devem ser preenchidas pelo estudante antes da entrega.
As interpretações e conclusões são de responsabilidade do estudante.
""")
    md("""
## 1. Problema e perguntas

### 1.1 Contexto e objetivo

O estudo organiza dados de área queimada e um índice de variabilidade oceânica
para explorar a distribuição temporal do fogo nos biomas brasileiros.
O objetivo é descritivo. A unidade de observação é a combinação de bioma,
ano e mês, entre 2010 e 2024.

### 1.2 Perguntas

**H1** — Como varia a área queimada mensal entre biomas e ao longo do ano?

**H2** — No Cerrado, como varia a associação entre ONI e área queimada após
considerar as diferenças médias entre meses?

O Cerrado foi escolhido como recorte fixo para H2. A análise não estabelece
causalidade nem avalia a capacidade de previsão. O ONI representa uma medida
do ENSO e não resume todas as condições meteorológicas locais.
""")
    md("""
## 2. Fonte e significado dos dados

### 2.1 Proveniência e acesso

- **MapBiomas Fogo, coleção 5.1**, tabela de área queimada mensal por biomas,
  em hectares. [Produto e método](https://brasil.mapbiomas.org/iniciativas-e-produtos/fogo/mapeamento-anual/mensal/).
  A fonte informa uso aberto com atribuição CC BY 4.0. O CSV foi reorganizado
  da aba MONTHLY_BURNED_AREAS da planilha oficial.
- **NOAA CPC, Oceanic Niño Index**, arquivo
  [ONI ASCII](https://www.cpc.ncep.noaa.gov/data/indices/oni.ascii.txt).
  O arquivo não identifica sua versão metodológica no cabeçalho. A NOAA pode
  revisar valores. Consulte a [documentação](https://www.cpc.ncep.noaa.gov/products/analysis_monitoring/enso/).
- Os snapshots foram obtidos em 16/12/2026 UTC. As cópias necessárias estão
  incorporadas ao código de carregamento para execução sem credenciais.
  Os hashes SHA-256 são verificados antes da leitura.
- O recorte é 2010–2024. O ONI é associado ao mês central do trimestre móvel.
  DJF do ano de referência corresponde a janeiro desse ano.
""")
    md("""
### 2.2 Dicionário das variáveis

| Variável | Tipo | Unidade e significado |
|---|---|---|
| bioma | texto | Nome do bioma |
| geocodigo | identificador | Código territorial do bioma |
| mes | inteiro | Mês civil, de 1 a 12 |
| ano | inteiro | Ano civil de referência |
| area_queimada_ha | numérico | Área queimada mapeada, em hectares |
| trimestre | texto | Trimestre móvel do ONI, por exemplo DJF |
| ano_oni | inteiro | Ano de referência do trimestre NOAA |
| total_oni_c | numérico | Temperatura média da região Niño 3.4, em °C |
| oni_c | numérico | Anomalia de temperatura da superfície do mar, em °C |
| mes_central | inteiro | Mês central do trimestre móvel |
| area_centrada_ha | numérico | Área menos a média do mesmo mês no Cerrado, em ha |
| oni_centrado | numérico | ONI menos a média do mesmo mês no Cerrado, em °C |

Valores vazios são tratados como ausentes. Códigos e meses não são medidas
contínuas. As duas últimas variáveis são calculadas apenas para H2.
""")
    md("""
## 3. Ambiente e carregamento

O bloco seguinte contém os snapshots comprimidos em base64. A descompressão
e a conferência dos hashes preservam os dados de entrada no Colab.
""")
    codigo("""
import base64
import gzip
import hashlib
import io
import sys
from importlib.metadata import version
from pathlib import Path

import matplotlib.pyplot as plt
import numpy as np
import pandas as pd
from IPython.display import display

print("Python:", sys.version.split()[0])
for pacote in ("pandas", "numpy", "matplotlib"):
    print(pacote, version(pacote))
""")
    codigo(f'''
SNAPSHOTS = {{
    "fogo": ("{hashlib.sha256(FOGO).hexdigest()}", "{codificar(FOGO)}"),
    "oni": ("{hashlib.sha256(ONI).hexdigest()}", "{codificar(ONI)}"),
}}

def ler_snapshot(nome):
    hash_esperado, conteudo = SNAPSHOTS[nome]
    dados = gzip.decompress(base64.b64decode(conteudo))
    if hashlib.sha256(dados).hexdigest() != hash_esperado:
        raise ValueError(f"Snapshot {{nome}} com hash divergente")
    return dados.decode("utf-8-sig")

fogo_origem = pd.read_csv(io.StringIO(ler_snapshot("fogo")))
oni_origem = pd.read_csv(io.StringIO(ler_snapshot("oni")), sep=r"\\s+")
print("Fogo:", fogo_origem.shape, "| ONI:", oni_origem.shape)
display(fogo_origem.head())
display(oni_origem.head())
''')
    md("""
## 4. Análise exploratória

### 4.1 Dimensões, tipos e qualidade

O diagnóstico verifica tipos, ausências, duplicidades, valores negativos de
área e a validade de meses. Valores extremos precisam ser examinados no
contexto do bioma e do período antes de qualquer exclusão.
""")
    codigo("""
for nome, tabela in (("Fogo original", fogo_origem), ("ONI original", oni_origem)):
    print(nome, "dimensões", tabela.shape, "linhas duplicadas", tabela.duplicated().sum())
    display(pd.DataFrame({"tipo": tabela.dtypes.astype(str),
                          "ausentes": tabela.isna().sum()}))

chave_fogo = ["geocodigo", "ano", "mes"]
print("Chaves repetidas no fogo:", fogo_origem.duplicated(chave_fogo).sum())
print("Áreas negativas:", fogo_origem["area_queimada_ha"].lt(0).sum())
print("Meses fora de 1–12:", (~fogo_origem["mes"].between(1, 12)).sum())
assert not fogo_origem.duplicated(chave_fogo).any()
assert fogo_origem["mes"].between(1, 12).all()
assert fogo_origem["area_queimada_ha"].dropna().ge(0).all()
""")
    md("""
### 4.2 Estatísticas descritivas

As medidas abaixo descrevem a área no recorte. Para moda numérica, é exibido o
primeiro valor em caso de empate. Identificadores ficam fora das medidas de
tendência central.
""")
    codigo("""
fogo = fogo_origem.loc[fogo_origem["ano"].between(2010, 2024)].copy()

def resumo_numerico(serie):
    modas = serie.mode(dropna=True)
    return pd.Series({"mínimo": serie.min(), "máximo": serie.max(),
                      "mediana": serie.median(), "moda": modas.iloc[0] if len(modas) else np.nan,
                      "média": serie.mean(), "desvio padrão": serie.std(),
                      "ausentes": serie.isna().sum()})

display(resumo_numerico(fogo["area_queimada_ha"]).to_frame("área (ha)"))
display(fogo["bioma"].value_counts(dropna=False).rename("registros").to_frame())
display(oni_origem["SEAS"].value_counts(dropna=False).rename("registros").to_frame())
""")
    md("""
### 4.3 Distribuições e relações entre variáveis

#### Figura 1 — Área queimada mensal por bioma

O mapa de calor apresenta a mediana em hectares de cada mês no período
2010–2024. A escala é absoluta e depende do tamanho dos biomas.
""")
    codigo("""
mensal = fogo.pivot_table(index="bioma", columns="mes",
                          values="area_queimada_ha", aggfunc="median").reindex(columns=range(1, 13))
fig, ax = plt.subplots(figsize=(10, 4))
im = ax.imshow(mensal.to_numpy(), aspect="auto", cmap="YlOrBr")
ax.set_yticks(range(len(mensal)), mensal.index)
ax.set_xticks(range(12), range(1, 13))
ax.set(xlabel="Mês", ylabel="Bioma", title="Mediana da área queimada mensal · 2010–2024")
fig.colorbar(im, ax=ax, label="Área queimada (ha)")
plt.tight_layout()
plt.show()
""")
    md("""
**Interpretação do aluno — Figura 1**

Descrever um padrão observado, citar uma evidência da saída e relacioná-la
a H1, incluindo o cuidado com a escala territorial.
""")
    md("""
#### Figura 2 — Distribuição das áreas mensais

Os diagramas de caixa mostram a distribuição dos registros mensais de cada
bioma. Pontos além dos bigodes são candidatos à inspeção.
""")
    codigo("""
fig, ax = plt.subplots(figsize=(10, 4))
grupos = [g["area_queimada_ha"].dropna().to_numpy() for _, g in fogo.groupby("bioma", sort=True)]
rotulos = list(fogo.groupby("bioma", sort=True).groups)
ax.boxplot(grupos, showfliers=True)
ax.set_xticks(range(1, len(rotulos) + 1), rotulos)
ax.set(ylabel="Área queimada (ha)", title="Distribuição mensal por bioma · 2010–2024")
ax.tick_params(axis="x", rotation=25)
plt.tight_layout()
plt.show()
""")
    md("""
**Interpretação do aluno — Figura 2**

Registrar uma comparação verificável entre biomas e discutir o limite de
reunir meses com sazonalidades diferentes.

**Interpretação da tabela de estatísticas — aluno**

Registrar uma medida específica, o recorte correspondente e sua relação
com H1. Examinar também as ausências e a unidade de observação.
""")
    md("""
## 5. Pré-processamento e decisões

### 5.1 Plano e prevenção de vazamento

A preparação preserva a origem, restringe os anos, associa as chaves e
produz uma visão para H2. O objetivo é descritivo. As médias de centralização
são calculadas no recorte completo. Uma avaliação preditiva futura exigiria
separar os períodos antes de estimar essas médias.

### 5.2 D1 — Associação temporal

A escolha associa o mês central do trimestre móvel ao mês civil da área
queimada. Associar ao mês final deslocaria a interpretação temporal. O
trimestre permanece registrado para auditoria.
""")
    codigo("""
meses = dict(zip("DJF JFM FMA MAM AMJ MJJ JJA JAS ASO SON OND NDJ".split(), range(1, 13)))
oni = oni_origem.rename(columns={"SEAS": "trimestre", "YR": "ano_oni",
                                 "TOTAL": "total_oni_c", "ANOM": "oni_c"}).copy()
oni["mes_central"] = oni["trimestre"].map(meses)
assert oni["mes_central"].notna().all()
oni = oni.loc[oni["ano_oni"].between(2010, 2024)].copy()
assert not oni.duplicated(["ano_oni", "mes_central"]).any()

preparada = fogo.merge(oni[["ano_oni", "mes_central", "trimestre", "oni_c"]],
                       left_on=["ano", "mes"], right_on=["ano_oni", "mes_central"],
                       how="left", validate="many_to_one", indicator=True)
print("Linhas antes e depois:", len(fogo), len(preparada))
display(preparada["_merge"].value_counts().rename("linhas").to_frame())
assert len(preparada) == len(fogo)
preparada = preparada.drop(columns="_merge")
""")
    md("""
**Validação e limite de D1 — aluno**

Conferir a cardinalidade e a correspondência na saída. Registrar a evidência
e o limite decorrente da sobreposição dos trimestres.
""")
    md("""
### 5.3 D2 — Comparação com e sem centralização mensal

Para H2, a alternativa inicial usa os valores originais do Cerrado.
A segunda subtrai de cada variável sua média do mesmo mês no período.
A comparação numérica permite examinar o efeito da sazonalidade mensal
sobre a associação descritiva.
""")
    codigo("""
cerrado = preparada.loc[preparada["bioma"].eq("Cerrado"),
                        ["ano", "mes", "area_queimada_ha", "oni_c"]].dropna().copy()
assert len(cerrado) > 0
display(resumo_numerico(preparada["oni_c"]).to_frame("ONI (°C)"))
for origem, destino in (("area_queimada_ha", "area_centrada_ha"), ("oni_c", "oni_centrado")):
    cerrado[destino] = cerrado[origem] - cerrado.groupby("mes")[origem].transform("mean")

comparacao = pd.DataFrame({
    "alternativa": ["Valores originais", "Centralização por mês"],
    "correlação de Pearson": [
        cerrado["oni_c"].corr(cerrado["area_queimada_ha"]),
        cerrado["oni_centrado"].corr(cerrado["area_centrada_ha"])],
    "registros": [len(cerrado), len(cerrado)]
})
display(comparacao)
display(cerrado.groupby("mes")[["area_centrada_ha", "oni_centrado"]].mean().round(8))
""")
    md("""
#### Figura 3 — ONI e área queimada no Cerrado

Os painéis usam os mesmos registros, antes e depois da centralização por mês.
Os pontos não são independentes no tempo.
""")
    codigo("""
fig, axes = plt.subplots(1, 2, figsize=(11, 4))
axes[0].scatter(cerrado["oni_c"], cerrado["area_queimada_ha"], alpha=.55)
axes[0].set(xlabel="ONI (°C)", ylabel="Área queimada (ha)", title="Valores originais")
axes[1].scatter(cerrado["oni_centrado"], cerrado["area_centrada_ha"], alpha=.55)
axes[1].axhline(0, color="gray", linewidth=.8)
axes[1].axvline(0, color="gray", linewidth=.8)
axes[1].set(xlabel="ONI centrado (°C)", ylabel="Área centrada (ha)", title="Centralização por mês")
plt.tight_layout()
plt.show()
""")
    md("""
**Interpretação e decisão D2 — aluno**

Comparar os dois coeficientes e os painéis, explicar a escolha para H2 e
registrar os limites da correlação, incluindo dependência temporal e valores extremos.
""")
    md("""
### 5.4 D3 — Tratamento de ausências e valores extremos

Foram consideradas a imputação e a preservação das ausências. A visão
preparada mantém os registros originais. Para a correlação, apenas pares
com ambas as medidas disponíveis são utilizados. Valores extremos não são
removidos automaticamente.
""")
    codigo("""
display(pd.DataFrame({
    "ausentes na visão preparada": preparada[["area_queimada_ha", "oni_c"]].isna().sum(),
    "tipo": preparada[["area_queimada_ha", "oni_c"]].dtypes.astype(str)
}))
q1, q3 = preparada["area_queimada_ha"].quantile([.25, .75])
limite = q3 + 1.5 * (q3 - q1)
print("Limite superior global de inspeção (ha):", limite)
print("Registros acima do limite:", preparada["area_queimada_ha"].gt(limite).sum())
print("Pares usados em H2:", len(cerrado))
""")
    md("""
**Validação e limite de D3 — aluno**

Registrar as ausências e os resultados da inspeção. Avaliar se o limite
global é apropriado diante das diferenças entre biomas e meses.
""")
    md("""
### 5.5 Estado final dos dados

As tabelas de origem permanecem disponíveis em memória. A visão preparada
contém o recorte com as colunas temporais do ONI. A visão Cerrado contém os
pares completos e as variáveis centradas.
""")
    codigo("""
display(pd.DataFrame({"linhas": [len(fogo_origem), len(fogo), len(preparada), len(cerrado)],
                      "visão": ["fogo original", "recorte", "junção", "Cerrado H2"]}))
assert not preparada.duplicated(["geocodigo", "ano", "mes"]).any()
assert np.isfinite(cerrado[["oni_centrado", "area_centrada_ha"]].to_numpy()).all()
saida = Path("dados_preparados")
saida.mkdir(exist_ok=True)
preparada.to_csv(saida / "fogo_oni_2010_2024.csv", index=False, encoding="utf-8")
cerrado.to_csv(saida / "cerrado_h2.csv", index=False, encoding="utf-8")
print("CSV preparados em", saida.resolve())
""")
    md("""
## 6. Respostas e conclusão

**H1 — resposta do aluno:** registrar a resposta, a evidência da Figura 1 ou 2
e a limitação pertinente.

**H2 — resposta do aluno:** registrar a resposta, a evidência da comparação
e a limitação pertinente.

**Síntese do aluno:** elaborar a conclusão com base nas saídas, apontar limites
e propor próximos passos.
""")
    md("""
## 7. Checklist de entrega

| Item | Localização | Revisão final |
|---|---|---|
| Problema e perguntas | 1 | Conferir recorte |
| Fonte e dicionário | 2 | Conferir atribuições |
| Ambiente e carga | 3 | Executar no Colab |
| Diagnóstico e estatísticas | 4.1–4.2 | Conferir saídas |
| Distribuições e relações | 4.3 | Interpretar figuras |
| Decisões e alternativas | 5.2–5.4 | Registrar evidências |
| Pré-processamento | 5.1–5.5 | Conferir integridade |
| Vazamento | 5.1 | Análise descritiva |
| Conclusões | 6 | Preencher pelo aluno |
| Referências e IA | 2 e 8 | Revisar declaração |
| Link e repositório | Entrega | Publicar versão autorizada e testar permissões |
""")
    md("""
## 8. Referências e declaração de uso de IA

- Projeto MapBiomas. Fogo, coleção 5.1. Dados de área queimada mensal.
  [Produto e metodologia](https://brasil.mapbiomas.org/iniciativas-e-produtos/fogo/mapeamento-anual/mensal/).
- NOAA Climate Prediction Center. Oceanic Niño Index.
  [Série ASCII](https://www.cpc.ncep.noaa.gov/data/indices/oni.ascii.txt).

Foi utilizada IA como apoio técnico à programação, preparação dos dados e
geração dos gráficos. As interpretações e conclusões devem ser elaboradas
pelo estudante. O estudante deve revisar e complementar esta declaração
conforme o uso efetivo.
""")
    livro["cells"] = celulas
    livro["metadata"]["kernelspec"] = {"display_name": "Python 3", "language": "python", "name": "python3"}
    destino = PASTA / "ObservEarth_Fogo_Clima.ipynb"
    nb.write(livro, destino)
    print(destino)


if __name__ == "__main__":
    main()

