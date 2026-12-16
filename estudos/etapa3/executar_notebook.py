"""Executa o notebook localmente e grava as saídas após sucesso."""
import os
import tempfile
from pathlib import Path


def main():
    pasta = Path(__file__).resolve().parent
    caminho = pasta / "ObservEarth_Fogo_Clima.ipynb"
    with tempfile.TemporaryDirectory() as temp:
        for nome in ("JUPYTER_RUNTIME_DIR", "IPYTHONDIR", "MPLCONFIGDIR"):
            local = Path(temp) / nome
            local.mkdir()
            os.environ[nome] = str(local)
        import nbformat
        from nbclient import NotebookClient

        livro = nbformat.read(caminho, as_version=4)
        cliente = NotebookClient(livro, timeout=180, kernel_name="python3",
                                 resources={"metadata": {"path": str(pasta)}})
        cliente.execute()
        nbformat.write(livro, caminho)
    print("Notebook executado:", caminho)


if __name__ == "__main__":
    main()
