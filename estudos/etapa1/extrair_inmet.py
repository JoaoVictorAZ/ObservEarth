"""Copia CSVs originais selecionados do ZIP anual do INMET, sem alterar bytes."""
import argparse
import hashlib
import json
from datetime import datetime, timezone
from pathlib import Path
from zipfile import ZipFile


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--zip', type=Path, default=Path('data/bronze/2024.zip'))
    args = parser.parse_args()
    destino = Path(__file__).resolve().parent / 'dados' / 'inmet_2024'
    destino.mkdir(parents=True, exist_ok=True)
    codigos = ('A001', 'A101', 'A807')
    arquivos = []
    with ZipFile(args.zip) as origem:
        for codigo in codigos:
            candidatos = [n for n in origem.namelist() if f'_{codigo}_' in n and n.upper().endswith('.CSV')]
            if len(candidatos) != 1:
                raise ValueError(f'Esperado um CSV para {codigo}, encontrados {len(candidatos)}')
            nome = candidatos[0]
            conteudo = origem.read(nome)
            arquivo = destino / Path(nome).name
            arquivo.write_bytes(conteudo)
            arquivos.append({'estacao': codigo, 'membro_zip': nome, 'arquivo': arquivo.name,
                             'bytes': len(conteudo), 'sha256': hashlib.sha256(conteudo).hexdigest()})
    manifesto = {'fonte': 'INMET', 'pagina': 'https://portal.inmet.gov.br/dadoshistoricos',
                 'url_arquivo': 'https://portal.inmet.gov.br/uploads/dadoshistoricos/2024.zip',
                 'ano': 2024, 'extraido_em_utc': datetime.now(timezone.utc).isoformat(),
                 'origem_local': str(args.zip), 'arquivos': arquivos}
    (destino / 'manifesto.json').write_text(json.dumps(manifesto, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
    print(f'{len(arquivos)} arquivos em {destino}')


if __name__ == '__main__':
    main()
