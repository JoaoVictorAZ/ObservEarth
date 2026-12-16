import http from "node:http";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

const terrainBuildId = new Date().toISOString();

/**
 * O proxy de /api para o backend, compartilhado por `server` e `preview`.
 *
 * O AGENTE COM KEEP-ALIVE NAO E OTIMIZACAO, E CORRECAO -- a razao inteira esta
 * no comentario de `server.proxy` abaixo.
 */
const PROXY_API = {
  "/api": {
    target: "http://localhost:3001", changeOrigin: true,
    agent: new http.Agent({ keepAlive: true, keepAliveMsecs: 1_000, timeout: 30_000, maxSockets: 64 }),
  },
};
export default defineConfig({
  plugins: [react(), tailwindcss(), {
    name: "terrain-baseline-build-id",
    generateBundle() {
      this.emitFile({ type: "asset", fileName: "terrain-build.json", source: JSON.stringify({ id: terrainBuildId }) });
    },
  }],
  define: { __TERRAIN_BUILD_ID__: JSON.stringify(terrainBuildId) },
  // Uma unica instancia de three no bundle. Sem isto, o globe.gl traz a copia
  // dele e os objetos criados aqui sao renderizados por outro renderer, o que
  // quebra com erros do tipo "determinantAffine is not a function".
  resolve: { dedupe: ["three"] },
  optimizeDeps: { include: ["three"] },
  // O @mlc-ai/web-llm JA FICA FORA DA PRIMEIRA CARGA, e isto foi medido.
  // (14/10/2026)
  //
  // O build emite um pedaco de 5,9 MB e o nome dele -- index-*.js -- faz
  // parecer que e a aplicacao. Nao e: e a biblioteca de inferencia, e o
  // `import()` dinamico de src/llm/engine.ts ja a mantem fora do caminho.
  // Medido no dist: o index.html puxa 2,57 MB em 9 arquivos, com ou sem um
  // `manualChunks` separando o @mlc-ai. A separacao foi tentada e removida
  // por nao mudar nenhum byte da primeira pintura.
  build: {
    rollupOptions: {
      input: { app: "index.html", terrainBaseline: "terrain-baseline.html", terrainContracts: "terrain-contract-probe.html", terrainPipeline: "terrain-pipeline-probe.html", terrainResources: "terrain-resources-probe.html", terrainStreaming: "terrain-streaming-probe.html", terrainAnalise: "terrain-analise-probe.html", terrainEscala: "terrain-escala-probe.html" },
    },
  },
  server: {
    port: 5173,
    // O AGENTE COM KEEP-ALIVE NAO E OTIMIZACAO, E CORRECAO. Sem agente, o
    // proxy do Vite (http-proxy) manda "connection: close" ao backend em toda
    // requisicao -- e o Node 22 no Windows, fechando o socket depois de uma
    // resposta grande, perde o fim dela: a transferencia para a poucos KB do
    // fim e fica pendurada. Medido em 22/09/2026: /api/wind (41 MB) parava a
    // 4 KB do fim em 120 s; /api/sismos (690 KB) em 1 de 4 tentativas, e o
    // painel ficava em "Consultando o catalogo" para sempre. Reproduzido com
    // um servidor Node minimo, sem Express. Ver test/proxy-keepalive.mjs.
    //
    // E O AGENTE PRECISA DESISTIR ANTES DO SERVIDOR. Com o keep-alive ligado
    // apareceu a corrida inversa: o Express fechava o socket ocioso aos 5 s, o
    // agente reusava o socket morto e o Vite devolvia ECONNRESET como 500 ao
    // navegador -- 2 a 5 tiles perdidos por vista nas capturas de 23/09/2026,
    // sempre em rajada. `timeout` aqui destroi o socket ocioso aos 30 s, e o
    // servidor passou a segurar 72 s (server/index.js): quem fecha e sempre
    // este lado, e nunca ha socket morto na piscina.
    proxy: PROXY_API,
  },
  // O MESMO PROXY NO `preview`, e isso nao e conveniencia. (14/10/2026)
  //
  // `vite preview` serve o `dist` -- o codigo minificado, do jeito que o
  // usuario recebe. Sem o proxy, toda chamada a /api falha ali, e qualquer
  // medicao de carga feita no preview mede um aplicativo sem dado nenhum.
  // Foi o que motivou isto: um relatorio de Lighthouse pedindo 6.382 KiB de
  // minificacao so pode ter sido tirado do servidor de DESENVOLVIMENTO, onde
  // nada e minificado -- e sem um preview que funcione nao havia como medir o
  // outro lado para comparar.
  preview: { port: 4173, proxy: PROXY_API },
});
