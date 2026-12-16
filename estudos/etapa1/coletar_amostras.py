"""Baixa pequenas fontes públicas fixadas para o inventário exploratório."""
import hashlib
import json
import os
from datetime import datetime, timezone
from pathlib import Path
from urllib.request import Request, urlopen

FONTES = {
    'usgs_m5_jan2024.csv': 'https://earthquake.usgs.gov/fdsnws/event/1/query?format=csv&starttime=2024-01-01&endtime=2024-02-01&minmagnitude=5&orderby=time-asc',
    'noaa_oni.txt': 'https://www.cpc.ncep.noaa.gov/data/indices/oni.ascii.txt',
    'ibtracs_sa_v04r01.csv': 'https://www.ncei.noaa.gov/data/international-best-track-archive-for-climate-stewardship-ibtracs/v04r01/access/csv/ibtracs.SA.list.v04r01.csv',
}


def main():
    # Alguns ambientes Windows configuram um arquivo de log TLS sem permissão.
    os.environ.pop('SSLKEYLOGFILE', None)
    destino = Path(__file__).resolve().parent / 'dados' / 'fontes_publicas'
    destino.mkdir(parents=True, exist_ok=True)
    manifesto = destino / 'manifesto.json'
    anteriores = {r['arquivo']: r for r in json.loads(manifesto.read_text(encoding='utf-8'))} if manifesto.exists() else {}
    registros = []
    for nome, url in FONTES.items():
        arquivo = destino / nome
        if nome in anteriores and arquivo.exists():
            registro = anteriores[nome]
            if registro['url'] != url or hashlib.sha256(arquivo.read_bytes()).hexdigest() != registro['sha256']:
                raise ValueError(f'Arquivo existente diverge do manifesto: {nome}')
            registros.append(registro)
            continue
        with urlopen(Request(url, headers={'User-Agent': 'ObservEarth-research/1.0'}), timeout=60) as resposta:
            conteudo = resposta.read(10_000_001)
            if len(conteudo) > 10_000_000:
                raise ValueError(f'Resposta grande demais para a amostra: {nome}')
        if nome.startswith('usgs_') and not conteudo.startswith(b'time,latitude,longitude,'):
            raise ValueError('Resposta USGS sem o cabeçalho esperado')
        if nome.startswith('ibtracs_') and not conteudo.startswith(b'SID,'):
            raise ValueError('Resposta IBTrACS sem o cabeçalho esperado')
        if nome.endswith('.txt') and not conteudo.lstrip().startswith(b'SEAS'):
            raise ValueError('Resposta NOAA sem o cabeçalho esperado')
        (destino / nome).write_bytes(conteudo)
        registros.append({'arquivo': nome, 'url': url, 'bytes': len(conteudo),
                          'sha256': hashlib.sha256(conteudo).hexdigest(),
                          'obtido_em_utc': datetime.now(timezone.utc).isoformat()})
    (destino / 'manifesto.json').write_text(json.dumps(registros, indent=2) + '\n', encoding='utf-8')


if __name__ == '__main__':
    main()
