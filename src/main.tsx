import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
import "./index.css";
import { observarVisibilidadeDaAba } from "./render/quadro.ts";

// A aba oculta não mostra nada, e desenhar nela é trabalho puro. (E6.6)
//
// Fica aqui, antes de qualquer superfície existir: é uma chave do documento, e
// não de uma vista. Cada superfície pergunta por conta própria em
// `deveDesenhar`, então ligar o ouvinte cedo não exige ordem nenhuma.
observarVisibilidadeDaAba();

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>
);
