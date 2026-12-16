"""Obtém somente a tabela de biomas do ZIP oficial do MapBiomas Fogo."""
import hashlib
import json
import os
import tempfile
from datetime import datetime, timezone
from pathlib import Path
from urllib.request import Request, urlopen
from zipfile import ZipFile

URL = ('https://brasil.mapbiomas.org/wp-content/uploads/sites/3/2026/12/'
       'MAPBIOMAS-BRAZIL-FIRE-MONTHLY_BURNED_AREAS-COLLECTION_5.1-MULTIPLE_TERRITORIES.zip')
MEMBRO = 'MAPBIOMAS-BRAZIL-FIRE-MONTHLY_BURNED_AREAS-COLLECTION_5.1-BIOMES.xlsm'


def main():
    destino = Path(__file__).resolve().parent / 'dados' / 'mapbiomas_fogo'
    destino.mkdir(parents=True, exist_ok=True)
    if (destino / 'manifesto.json').exists():
        raise FileExistsError('A amostra já existe. Preserve-a antes de obter outra versão.')
    os.environ.pop('SSLKEYLOGFILE', None)
    with tempfile.TemporaryFile() as temporario:
        with urlopen(Request(URL, headers={'User-Agent': 'ObservEarth-research/1.0'}), timeout=90) as resposta:
            total = 0
            while bloco := resposta.read(1024 * 1024):
                total += len(bloco)
                if total > 100 * 1024 * 1024:
                    raise ValueError('ZIP maior que o limite de 100 MiB')
                temporario.write(bloco)
        temporario.seek(0)
        hash_zip = hashlib.file_digest(temporario, 'sha256').hexdigest()
        temporario.seek(0)
        with ZipFile(temporario) as arquivo:
            conteudo = arquivo.read(MEMBRO)
    (destino / MEMBRO).write_bytes(conteudo)
    manifesto = {'fonte': 'MapBiomas Fogo, coleção 5.1', 'url': URL,
                 'pagina': 'https://brasil.mapbiomas.org/iniciativas-e-produtos/fogo/mapeamento-anual/mensal/',
                 'obtido_em_utc': datetime.now(timezone.utc).isoformat(), 'zip_sha256': hash_zip,
                 'membro': MEMBRO, 'bytes': len(conteudo), 'sha256': hashlib.sha256(conteudo).hexdigest()}
    (destino / 'manifesto.json').write_text(json.dumps(manifesto, indent=2) + '\n', encoding='utf-8')


if __name__ == '__main__':
    main()
