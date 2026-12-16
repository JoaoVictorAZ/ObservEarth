// src/store/referenciaStore.ts
// O estado do painel de referências (src/referencias.ts), lembrado entre
// visitas: quem desligou as ruas não quer desligá-las de novo a cada abertura.
import { create } from "zustand";
import {
  carregarReferencias, guardarReferencias,
  type ChaveDeReferencia, type EstadoDeReferencias,
} from "../referencias";

interface EstadoDoPainel {
  estado: EstadoDeReferencias;
  definir: (chave: ChaveDeReferencia, on: boolean) => void;
}

export const useReferenciaStore = create<EstadoDoPainel>((set, get) => ({
  estado: carregarReferencias(),
  definir: (chave, on) => {
    const estado = { ...get().estado, [chave]: on };
    guardarReferencias(estado);
    set({ estado });
  },
}));
