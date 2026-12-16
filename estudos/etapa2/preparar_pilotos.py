"""Prepara três recortes técnicos. Não produz interpretações acadêmicas."""
import csv
import hashlib
import json
import math
import re
import unicodedata
from collections import defaultdict
from datetime import datetime, timedelta
from pathlib import Path

BASE = Path(__file__).resolve().parents[1] / 'etapa1' / 'dados'
SAIDA = Path(__file__).resolve().parent / 'saidas'
MESES_ONI = dict(zip('DJF JFM FMA MAM AMJ MJJ JJA JAS ASO SON OND NDJ'.split(), range(1, 13)))


def gravar(nome, campos, linhas):
    with (SAIDA / nome).open('w', encoding='utf-8', newline='') as f:
        w = csv.DictWriter(f, fieldnames=campos)
        w.writeheader()
        w.writerows(linhas)


def normalizar(s):
    return ''.join(c for c in unicodedata.normalize('NFKD', s) if not unicodedata.combining(c)).upper().strip()


def numero(s):
    try:
        v = float(s.strip().replace(',', '.'))
        return None if v == -9999 or not math.isfinite(v) else v
    except (ValueError, AttributeError):
        return None


def fogo():
    oni = {}
    with (BASE / 'fontes_publicas/noaa_oni.txt').open(encoding='utf-8') as f:
        assert f.readline().split() == ['SEAS', 'YR', 'TOTAL', 'ANOM']
        for linha in f:
            if not linha.strip():
                continue
            periodo, ano, _, anom = linha.split()
            chave = (int(ano), MESES_ONI[periodo])
            if chave in oni:
                raise ValueError(f'ONI duplicado {chave}')
            oni[chave] = (periodo, numero(anom))
    linhas = []
    chaves = set()
    with (BASE / 'mapbiomas_fogo/area_queimada_biomas.csv').open(encoding='utf-8', newline='') as f:
        for r in csv.DictReader(f):
            ano, mes = int(r['ano']), int(r['mes'])
            if not 2010 <= ano <= 2024:
                continue
            chave = (r['geocodigo'], ano, mes)
            if chave in chaves:
                raise ValueError(f'Bioma duplicado {chave}')
            chaves.add(chave)
            periodo, anom = oni.get((ano, mes), (None, None))
            linhas.append({**r, 'trimestre_oni': periodo, 'oni_c': anom})
    gravar('fogo_oni_2010_2024.csv',
           ['bioma', 'geocodigo', 'mes', 'ano', 'area_queimada_ha', 'trimestre_oni', 'oni_c'], linhas)
    return {'linhas': len(linhas), 'oni_ausente': sum(r['oni_c'] is None for r in linhas),
            'chaves_duplicadas': 0}


def extremos():
    linhas = []
    for arquivo in sorted((BASE / 'inmet_2024').glob('*.CSV')):
        texto = arquivo.read_text(encoding='latin-1').splitlines()
        codigo = texto[3].split(';')[1].strip()
        leitor = csv.reader(texto[8:], delimiter=';')
        cab = [normalizar(c) for c in next(leitor)]
        idx = next(i for i, c in enumerate(cab) if c.startswith('TEMPERATURA MAXIMA NA HORA ANT'))
        dias = defaultdict(dict)
        for r in leitor:
            if not r or len(r) <= idx:
                continue
            hora = re.fullmatch(r'(\d{2})(\d{2})\s*UTC', r[1].strip())
            if not hora:
                raise ValueError(f'Hora inválida em {arquivo.name}')
            instante = datetime.strptime(r[0], '%Y/%m/%d').replace(hour=int(hora[1]), minute=int(hora[2]))
            inicio = instante - timedelta(hours=1)
            if inicio.year != 2024:
                continue
            dia = inicio.date()
            if inicio in dias[dia]:
                raise ValueError(f'Hora duplicada {codigo} {inicio}')
            dias[dia][inicio] = numero(r[idx])
        for dia, horas in sorted(dias.items()):
            validas = [v for v in horas.values() if v is not None]
            linhas.append({'estacao': codigo, 'dia_utc': dia.isoformat(), 'horas_max_validas': len(validas),
                           'tmax_horas_disponiveis_c': max(validas) if validas else None,
                           'admite_18h': int(len(validas) >= 18), 'admite_22h': int(len(validas) >= 22)})
    gravar('temperatura_diaria_2024.csv',
           ['estacao', 'dia_utc', 'horas_max_validas', 'tmax_horas_disponiveis_c', 'admite_18h', 'admite_22h'], linhas)
    return {'linhas': len(linhas), 'dias_18h': sum(r['admite_18h'] for r in linhas),
            'dias_22h': sum(r['admite_22h'] for r in linhas)}


def ciclones():
    linhas = []
    chaves = set()
    with (BASE / 'fontes_publicas/ibtracs_sa_v04r01.csv').open(encoding='utf-8-sig', newline='') as f:
        leitor = csv.DictReader(f)
        next(leitor)  # linha de unidades do IBTrACS
        for r in leitor:
            if r['TRACK_TYPE'].strip() != 'main':
                continue
            chave = (r['SID'].strip(), r['ISO_TIME'].strip())
            if chave in chaves:
                raise ValueError(f'Posição duplicada {chave}')
            chaves.add(chave)
            linhas.append({'sid': chave[0], 'tempo_utc': chave[1], 'latitude': numero(r['LAT']),
                           'longitude': numero(r['LON']), 'natureza': r['NATURE'].strip(),
                           'vento_usa_kt': numero(r['USA_WIND'])})
    gravar('trajetorias_sa.csv', ['sid', 'tempo_utc', 'latitude', 'longitude', 'natureza', 'vento_usa_kt'], linhas)
    return {'posicoes': len(linhas), 'sistemas_unicos': len({r['sid'] for r in linhas}),
            'posicoes_sem_vento_usa': sum(r['vento_usa_kt'] is None for r in linhas)}


def ciclones_norte():
    linhas = []
    chaves = set()
    entrada = Path(__file__).resolve().parent / 'dados' / 'ibtracs_na_2015_2024.csv'
    with entrada.open(encoding='utf-8', newline='') as f:
        for r in csv.DictReader(f):
            chave = (r['SID'], r['ISO_TIME'])
            if chave in chaves:
                raise ValueError(f'Posição duplicada no Atlântico Norte {chave}')
            chaves.add(chave)
            linhas.append({'sid': chave[0], 'tempo_utc': chave[1], 'nome': r['NAME'],
                           'latitude': numero(r['LAT']), 'longitude': numero(r['LON']),
                           'natureza': r['NATURE'], 'vento_usa_kt': numero(r['USA_WIND']),
                           'vento_omm_kt': numero(r['WMO_WIND']), 'agencia_omm': r['WMO_AGENCY']})
    gravar('trajetorias_na.csv', ['sid', 'tempo_utc', 'nome', 'latitude', 'longitude',
                                  'natureza', 'vento_usa_kt', 'vento_omm_kt', 'agencia_omm'], linhas)
    return {'posicoes': len(linhas), 'sistemas_unicos': len({r['sid'] for r in linhas}),
            'posicoes_sem_vento_usa': sum(r['vento_usa_kt'] is None for r in linhas)}


def main():
    SAIDA.mkdir(parents=True, exist_ok=True)
    relatorio = {'fogo_oni': fogo(), 'temperatura': extremos(), 'ciclones_sa': ciclones(),
                 'ciclones_na': ciclones_norte()}
    relatorio['sha256_saidas'] = {p.name: hashlib.sha256(p.read_bytes()).hexdigest()
                                 for p in sorted(SAIDA.glob('*.csv'))}
    (SAIDA / 'diagnostico.json').write_text(json.dumps(relatorio, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
    print(json.dumps(relatorio, ensure_ascii=False, indent=2))


if __name__ == '__main__':
    main()
