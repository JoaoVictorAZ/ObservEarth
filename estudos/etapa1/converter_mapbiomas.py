"""Converte a planilha oficial de biomas para CSV longo, sem executar macros."""
import csv
import hashlib
import json
from pathlib import Path

import openpyxl


def main():
    pasta = Path(__file__).resolve().parent / 'dados' / 'mapbiomas_fogo'
    origem = json.loads((pasta / 'manifesto.json').read_text(encoding='utf-8'))
    entrada = pasta / origem['membro']
    if hashlib.sha256(entrada.read_bytes()).hexdigest() != origem['sha256']:
        raise ValueError('Planilha diferente da registrada no manifesto')
    destino = pasta / 'area_queimada_biomas.csv'
    livro = openpyxl.load_workbook(entrada, read_only=True, data_only=True)
    try:
        linhas = livro['MONTHLY_BURNED_AREAS'].iter_rows(values_only=True)
        cabecalho = next(linhas)
        if tuple(cabecalho[:5]) != ('CATEGORY_NAME', 'TERRITORY_NAME', 'GEOCODE', 'CLASS_ID', 'CLASS_NAME'):
            raise ValueError('Cabeçalho inesperado')
        anos = [(i, int(v[1:])) for i, v in enumerate(cabecalho) if isinstance(v, str) and v.startswith('y') and v[1:].isdigit()]
        if not anos:
            raise ValueError('Nenhum ano encontrado')
        contagem = 0
        with destino.open('w', encoding='utf-8', newline='') as saida:
            escritor = csv.writer(saida)
            escritor.writerow(['bioma', 'geocodigo', 'mes', 'ano', 'area_queimada_ha'])
            for linha in linhas:
                if linha[1] is None:
                    continue
                for i, ano in anos:
                    escritor.writerow([linha[1], linha[2], linha[3], ano, linha[i]])
                    contagem += 1
    finally:
        livro.close()
    dados = {'origem_sha256': origem['sha256'], 'arquivo': destino.name, 'linhas': contagem,
             'sha256': hashlib.sha256(destino.read_bytes()).hexdigest(),
             'openpyxl': openpyxl.__version__, 'aba': 'MONTHLY_BURNED_AREAS',
             'regra': 'Uma linha por bioma, mês e ano; células vazias mantidas vazias.'}
    (pasta / 'manifesto_csv.json').write_text(json.dumps(dados, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
    print(f'{contagem} linhas em {destino}')


if __name__ == '__main__':
    main()
