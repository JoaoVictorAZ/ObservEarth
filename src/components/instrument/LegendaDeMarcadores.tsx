// src/components/instrument/LegendaDeMarcadores.tsx
// -----------------------------------------------------------------------------
// A ESCALA DAS CAMADAS DE OCORRÊNCIA, ao lado da régua.
// -----------------------------------------------------------------------------
// A régua (`legenda/ativa.ts`) cobre campos CONTÍNUOS -- vento, corrente, campo
// pintado, malha. Ela deixava de fora, de propósito, sismo, foco de calor,
// qualidade do ar e companhia: uma rampa sob um mapa de pontos sugeriria que a
// COR DO PLANETA significa magnitude.
//
// O que faltava não era a rampa: era a LEGENDA DO SÍMBOLO. Ligar "sismos" e
// ver bolinhas coloridas sem nada que diga o que a cor e o tamanho significam
// é a mesma falha, do outro lado -- a tela afirma uma grandeza e esconde a
// unidade.
//
// Cada camada ligada tem: o que a COR diz, o que o TAMANHO diz e a nota da
// fonte. Tudo sai de `legendaDe()`, a MESMA tabela que gera o marcador
// desenhado -- editar a classe muda o ponto e a legenda juntos.
//
// -----------------------------------------------------------------------------
// POR QUE BOTÕES, E NÃO OS BLOCOS SEMPRE ABERTOS
// -----------------------------------------------------------------------------
// A primeira versão empilhava um bloco por camada, todos abertos, no canto
// inferior ESQUERDO -- em cima da coluna onde se escolhem os efeitos que ela
// explica. Dois erros no mesmo lugar:
//
//   1. LUGAR ERRADO. A régua já havia resolvido isto: ela começa DEPOIS do
//      painel (`--panel-w`), porque pertence ao mapa e não à interface. A
//      legenda nasceu ignorando a regra e tapou o painel.
//
//   2. TUDO ABERTO O TEMPO TODO. Três camadas ligadas viravam três blocos de
//      texto permanentes numa tela que já tem muita informação.
//
// Agora é uma fileira de botões pequenos, no canto livre, um por camada ligada
// e com a silhueta do próprio símbolo. Clicar abre a explicação daquela
// camada; clicar de novo fecha. UMA por vez, e o padrão é tudo fechado: quem
// já conhece os símbolos não paga nada em espaço de tela.
// -----------------------------------------------------------------------------

import React, { useState } from "react";
import { useLayerStore } from "../../store/layerStore";
import { useMalhaStore } from "../../store/malhaStore";
import { legendaDe, type TipoMarcador } from "../../marcadores/glifos";

/**
 * A silhueta de cada glifo, em SVG.
 *
 * Não é o shader: é o desenho equivalente, na mesma cor. O shader não cabe num
 * elemento de interface sem uma segunda tela WebGL, e uma bolinha genérica
 * anularia o ponto da legenda -- que é dizer QUAL símbolo é aquele.
 */
function Silhueta({ tipo, cor, px }: { tipo: TipoMarcador; cor: string; px: number }) {
  const comum = { width: px, height: px, viewBox: "0 0 24 24", style: { flex: "none" as const } };
  if (tipo === "sismo") return (
    <svg {...comum} aria-hidden><circle cx="12" cy="12" r="4" fill={cor} />
      <circle cx="12" cy="12" r="8" fill="none" stroke={cor} strokeWidth="1.4" opacity="0.55" /></svg>
  );
  if (tipo === "ar") return (
    <svg {...comum} aria-hidden><circle cx="12" cy="12" r="8" fill="none" stroke={cor} strokeWidth="3"
      strokeDasharray="38 12" transform="rotate(-90 12 12)" /><circle cx="12" cy="12" r="3.2" fill={cor} /></svg>
  );
  if (tipo === "fogo") return (
    <svg {...comum} aria-hidden><path d="M12 3c3 4 6 6 6 9.5A6 6 0 0 1 6 12.5C6 9 9 7 12 3z" fill={cor} /></svg>
  );
  if (tipo === "ciclone") return (
    <svg {...comum} aria-hidden>
      <path d="M12 4c5 0 8 4 6 7-1.6 2.4-5 2.4-6.6.6" fill="none" stroke={cor} strokeWidth="2.2" strokeLinecap="round" />
      <path d="M12 20c-5 0-8-4-6-7 1.6-2.4 5-2.4 6.6-.6" fill="none" stroke={cor} strokeWidth="2.2" strokeLinecap="round" />
      <circle cx="12" cy="12" r="2" fill="none" stroke={cor} strokeWidth="1.6" />
    </svg>
  );
  if (tipo === "estacao") return (
    <svg {...comum} aria-hidden><path d="M12 4l8 8-8 8-8-8z" fill="none" stroke={cor} strokeWidth="2" />
      <circle cx="12" cy="12" r="2.4" fill={cor} /></svg>
  );
  if (tipo === "hospital") return (
    <svg {...comum} aria-hidden><rect x="3" y="3" width="18" height="18" rx="4" fill={cor} />
      <path d="M12 7v10M7 12h10" stroke="#10151c" strokeWidth="2.6" strokeLinecap="round" /></svg>
  );
  if (tipo === "extremo") return (
    // As três formas juntas, porque o bloco fala das três: máximo, mínimo e
    // sela. É o que a carta sinótica usa, e não depende de cor.
    <svg {...comum} aria-hidden>
      <path d="M6 10l3.5-6 3.5 6z" fill={cor} />
      <path d="M11 14l3.5 6 3.5-6z" fill={cor} opacity="0.75" />
      <path d="M3 17l4 4M7 17l-4 4" stroke={cor} strokeWidth="1.8" strokeLinecap="round" />
    </svg>
  );
  return (
    <svg {...comum} aria-hidden><path d="M12 3l9.5 17h-19z" fill={cor} />
      <path d="M12 9v5" stroke="#10151c" strokeWidth="2.2" strokeLinecap="round" />
      <circle cx="12" cy="17" r="1.2" fill="#10151c" /></svg>
  );
}

/** Nome curto do botão; o título completo aparece no cartão aberto. */
const CURTO: Record<TipoMarcador, string> = {
  sismo: "Sismos", ar: "Ar", fogo: "Fogo", ciclone: "Ciclones",
  estacao: "Estações", hospital: "Hospitais", aviso: "Avisos", extremo: "Extremos",
  // `grupo` não tem botão próprio: ele é a forma agregada dos outros, e um
  // botão para "grupos" ligaria e desligaria um desenho, não um fenômeno.
  grupo: "Grupos",
};

function Cartao({ tipo }: { tipo: TipoMarcador }) {
  const l = legendaDe(tipo);
  return (
    <div className="legmarca-cartao" role="note">
      <div className="legmarca-cab">
        <Silhueta tipo={tipo} cor={l.classes[0]?.cor ?? "#fff"} px={14} />
        <strong>{l.titulo}</strong>
      </div>
      <div className="legmarca-classes">
        {l.classes.map((c) => (
          <span key={c.rotulo} className="legmarca-item">
            <i className="legmarca-cor" style={{ background: c.cor }} />{c.rotulo}
          </span>
        ))}
      </div>
      {l.tamanhos.length > 0 && (
        <div className="legmarca-tamanhos">
          {l.tamanhos.map((t) => (
            <span key={t.rotulo} className="legmarca-item">
              {/* O DIÂMETRO É O DO MARCADOR, dividido por 2 para caber na
                  linha: a progressão é a mesma que se vê no mapa. */}
              <i className="legmarca-bola" style={{ background: t.cor, width: (t.tamanho ?? 12) / 2, height: (t.tamanho ?? 12) / 2 }} />
              {t.rotulo}
            </span>
          ))}
        </div>
      )}
      <p className="legmarca-nota">{l.nota}</p>
    </div>
  );
}

export const LegendaDeMarcadores: React.FC = () => {
  const { quakesOn, firesOn, openaqOn, estacoesOn, hospitalsOn, ciclonesOn } = useLayerStore();
  // OS EXTREMOS NÃO SÃO CAMADA DE OCORRÊNCIA: eles vêm do campo da malha, e
  // por isso o interruptor deles mora em outro store. Sem este bloco, o mapa
  // plano mostrava os triângulos sem nada dizendo o que eram.
  const extremos = useMalhaStore((m) => m.ativa && m.mostrarExtremos && m.criticos.length > 0);
  const [aberto, setAberto] = useState<TipoMarcador | null>(null);
  const tipos: TipoMarcador[] = [];
  if (extremos) tipos.push("extremo");
  if (quakesOn) tipos.push("sismo");
  if (ciclonesOn) tipos.push("ciclone");
  if (firesOn) tipos.push("fogo");
  if (openaqOn) tipos.push("ar");
  if (estacoesOn) tipos.push("estacao");
  if (hospitalsOn) tipos.push("hospital");
  if (!tipos.length) return null;

  // A camada que se desliga leva o cartão dela junto: explicação aberta sobre
  // o que não está mais na tela é pior que explicação nenhuma.
  const atual = aberto && tipos.includes(aberto) ? aberto : null;

  return (
    <div className="legmarca" role="group" aria-label="Legenda dos marcadores">
      {atual && <Cartao tipo={atual} />}
      <div className="legmarca-chips">
        {tipos.map((t) => {
          const l = legendaDe(t);
          const ligado = atual === t;
          return (
            <button
              key={t}
              type="button"
              className={`legmarca-chip ${ligado ? "legmarca-chip-on" : ""}`}
              aria-pressed={ligado}
              aria-label={`Legenda: ${l.titulo}`}
              title={ligado ? "Fechar a legenda" : l.titulo}
              onClick={() => setAberto(ligado ? null : t)}
            >
              <Silhueta tipo={t} cor={l.classes[0]?.cor ?? "#fff"} px={13} />
              <span>{CURTO[t]}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
};
