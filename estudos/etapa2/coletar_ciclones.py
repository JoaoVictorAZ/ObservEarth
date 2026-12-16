"""Extrai posições principais de 2015–2024 do IBTrACS Atlântico Norte."""
import csv
import hashlib
import io
import json
import os
import tempfile
from datetime import datetime, timezone
from pathlib import Path
from urllib.request import Request, urlopen

URL = ('https://www.ncei.noaa.gov/data/international-best-track-archive-for-climate-stewardship-ibtracs/'
       'v04r01/access/csv/ibtracs.NA.list.v04r01.csv')
CAMPOS = ['SID', 'SEASON', 'NAME', 'ISO_TIME', 'LAT', 'LON', 'NATURE', 'TRACK_TYPE',
          'WMO_WIND', 'WMO_AGENCY', 'USA_WIND']


def main():
    destino = Path(__file__).resolve().parent / 'dados'
    destino.mkdir(exist_ok=True)
    saida = destino / 'ibtracs_na_2015_2024.csv'
    if saida.exists():
        raise FileExistsError('Preserve a amostra existente antes de coletar outra versão')
    os.environ.pop('SSLKEYLOGFILE', None)
    with tempfile.TemporaryFile() as temporario:
        with urlopen(Request(URL, headers={'User-Agent': 'ObservEarth-research/1.0'}), timeout=90) as resposta:
            total = 0
            while bloco := resposta.read(1024 * 1024):
                total += len(bloco)
                if total > 150 * 1024 * 1024:
                    raise ValueError('Arquivo acima de 150 MiB')
                temporario.write(bloco)
        temporario.seek(0)
        origem_hash = hashlib.file_digest(temporario, 'sha256').hexdigest()
        temporario.seek(0)
        leitor = csv.DictReader(io.TextIOWrapper(temporario, encoding='utf-8-sig', newline=''))
        next(leitor)  # unidades
        with saida.open('w', encoding='utf-8', newline='') as f:
            escritor = csv.DictWriter(f, fieldnames=CAMPOS)
            escritor.writeheader()
            n = 0
            for r in leitor:
                if r['SEASON'].strip().isdigit() and 2015 <= int(r['SEASON']) <= 2024 and r['TRACK_TYPE'].strip() == 'main':
                    escritor.writerow({c: r[c].strip() for c in CAMPOS})
                    n += 1
    manifesto = {'url': URL, 'doi': '10.25921/82ty-9e16', 'obtido_em_utc': datetime.now(timezone.utc).isoformat(),
                 'origem_sha256': origem_hash, 'arquivo': saida.name, 'linhas': n,
                 'sha256': hashlib.sha256(saida.read_bytes()).hexdigest(), 'campos': CAMPOS,
                 'filtro': 'SEASON 2015–2024; TRACK_TYPE main; bacia NA'}
    (destino / 'manifesto_ciclones.json').write_text(json.dumps(manifesto, indent=2) + '\n', encoding='utf-8')
    print(f'{n} posições em {saida}')


if __name__ == '__main__':
    main()
