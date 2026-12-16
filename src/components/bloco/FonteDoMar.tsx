// src/components/bloco/FonteDoMar.tsx
// -----------------------------------------------------------------------------
// DE ONDE VEM O FUNDO DO MAR DESTE RECORTE. (27/09/2026)
// -----------------------------------------------------------------------------
// O servidor troca o mar dos tiles Terrarium (ETOPO1, ~1,85 km) pelo GEBCO_2026
// (~460 m) onde há GeoTIFF em data/gebco/ (server/gebco.js). A troca é
// invisível na forma -- o relevo só fica mais fino --, então a fonte precisa
// estar ESCRITA: sem isto, o mesmo cânion aparece nítido num recorte e borrado
// no vizinho, e ninguém sabe dizer por quê.
// -----------------------------------------------------------------------------
import { useEffect, useState } from 'react';
import type { Caixa } from '../../bloco/relevoCalculo';

interface Situacao { elevacao: { arquivo: string; caixa: number[]; passoGraus: number }[]; erros: string[] }

export function FonteDoMar({ caixa }: { caixa: Caixa | null }) {
  const [s, setS] = useState<Situacao | null>(null);
  useEffect(() => {
    const ctl = new AbortController();
    fetch('/api/gebco', { signal: ctl.signal }).then((r) => r.json()).then((j) => { if (j?.ok) setS(j); }).catch(() => {});
    return () => ctl.abort();
  }, []);
  if (!caixa || !s) return null;
  const cobre = s.elevacao.filter(({ caixa: [o, su, l, n] }) =>
    caixa.lngOeste < l && caixa.lngLeste > o && caixa.latSul < n && caixa.latNorte > su);
  const inteiro = s.elevacao.some(({ caixa: [o, su, l, n] }) =>
    caixa.lngOeste >= o && caixa.lngLeste <= l && caixa.latSul >= su && caixa.latNorte <= n);
  const m = cobre.length ? Math.round(cobre[0].passoGraus * 111320) : 0;
  return (
    <div className="bloco-num">
      <span className="bloco-num-r">Fundo do mar</span>
      <span className="bloco-num-v">
        {cobre.length ? `GEBCO_2026 · ~${m} m` : 'ETOPO1 · ~1,8 km'}
        <small>
          {cobre.length
            ? (inteiro ? 'batimetria do GEBCO em todo o recorte' : 'GEBCO em parte do recorte; fora dele, ETOPO1 (Terrarium)')
            : 'sem GeoTIFF do GEBCO para este recorte em data/gebco/'}
          {s.erros.length ? ` · ${s.erros.length} arquivo(s) ilegível(is)` : ''}
        </small>
      </span>
    </div>
  );
}
