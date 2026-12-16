// tools/cdp.mjs
// -----------------------------------------------------------------------------
// Chrome headless pelo protocolo DevTools, com o WebSocket nativo do Node 22.
//
// Compartilhado pelas sondas de navegador da E7. Sem puppeteer: seria uma
// dependência de ~100 MB para mandar meia dúzia de mensagens. WebGL por
// SwiftShader -- mais lento, mas não depende da placa, e o que as sondas
// verificam é CORREÇÃO, não desempenho.
// -----------------------------------------------------------------------------

import fs from 'node:fs';
import path from 'node:path';
import { spawn, execSync } from 'node:child_process';
import { setTimeout as esperar } from 'node:timers/promises';

export { esperar };

/**
 * A PORTA SAI DO NOME DO PERFIL, e isso e uma correcao, nao um enfeite.
 * (15/10/2026)
 *
 * Com a porta fixa em 9333, duas sondas nunca podiam conviver e uma instancia
 * pendurada bloqueava a proxima. A saida que eu vinha usando era
 * `taskkill /F /IM chrome.exe` -- que mata TODO Chrome da maquina, inclusive o
 * navegador do usuario, com as abas dele. Foi relatado como "os testes estao
 * derrubando meu navegador", e estava certo.
 *
 * Porta por perfil: cada sonda tem a sua, ninguem colide, e limpar uma nunca
 * toca na outra nem no Chrome de ninguem.
 */
export function portaDoPerfil(perfil) {
  let h = 0;
  for (let i = 0; i < perfil.length; i++) h = (h * 31 + perfil.charCodeAt(i)) >>> 0;
  return 9300 + (h % 300);
}

/**
 * Encerra SOMENTE as instancias desta sonda -- as que foram abertas com o
 * diretorio de perfil dela.
 *
 * Nunca por nome de imagem: `chrome.exe` e o navegador do usuario tambem.
 */
export function fecharSondas(perfil = 'obs-chrome') {
  const dir = path.resolve('node_modules/.cache', perfil);
  if (process.platform !== 'win32') {
    try { execSync(`pkill -f ${JSON.stringify('--user-data-dir=' + dir)}`, { stdio: 'ignore' }); } catch {}
    return;
  }
  // O caminho vai como literal para dentro de um -like: as barras invertidas
  // e os colchetes precisam sobreviver, entao ele e passado por variavel.
  const ps = [
    `$alvo = ${JSON.stringify(dir)};`,
    `Get-CimInstance Win32_Process -Filter "Name='chrome.exe' or Name='msedge.exe'"`,
    `| Where-Object { $_.CommandLine -and $_.CommandLine.Contains($alvo) }`,
    `| ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }`,
  ].join(' ');
  try { execSync(`powershell -NoProfile -NonInteractive -Command ${JSON.stringify(ps)}`, { stdio: 'ignore' }); } catch {}
}

export async function abrirChrome({ porta = null, largura = 1280, altura = 800, perfil = 'obs-chrome', extras = [], gpu = 'software' } = {}) {
  porta = porta ?? portaDoPerfil(perfil);
  // Uma instancia pendurada DESTA sonda ainda segura a porta dela. Limpa-se a
  // dela, e so a dela, antes de subir.
  fecharSondas(perfil);
  const exe = [
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  ].find(p => fs.existsSync(p));
  if (!exe) throw new Error('Nem Chrome nem Edge encontrados.');
  const dirPerfil = path.resolve('node_modules/.cache', perfil);
  fs.rmSync(dirPerfil, { recursive: true, force: true });
  const proc = spawn(exe, [
    '--headless=new', `--remote-debugging-port=${porta}`, `--user-data-dir=${dirPerfil}`,
    `--window-size=${largura},${altura}`, ...(gpu === 'software' ? ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] : ['--use-angle=d3d11', '--enable-gpu']),
    '--ignore-gpu-blocklist', '--no-first-run', '--no-default-browser-check', ...extras, 'about:blank',
  ], { stdio: 'ignore' });

  let alvo;
  for (let i = 0; i < 50 && !alvo; i++) {
    try { alvo = await (await fetch(`http://127.0.0.1:${porta}/json/new?about:blank`, { method: 'PUT' })).json(); }
    catch { await esperar(200); }
  }
  if (!alvo) { proc.kill(); throw new Error('Chrome não abriu a porta de depuração.'); }

  const ws = new WebSocket(alvo.webSocketDebuggerUrl);
  await new Promise((ok, erro) => { ws.onopen = ok; ws.onerror = erro; });
  let seq = 0;
  const pendentes = new Map(), console = [];
  ws.onmessage = ev => {
    const m = JSON.parse(ev.data);
    if (m.id && pendentes.has(m.id)) {
      const p = pendentes.get(m.id); pendentes.delete(m.id);
      m.error ? p.erro(new Error(`${p.method}: ${m.error.message}`)) : p.ok(m.result);
    } else if (m.method === 'Runtime.consoleAPICalled' && ['error', 'warning'].includes(m.params.type)) {
      console.push(`${m.params.type}: ${m.params.args.map(a => a.value ?? a.description ?? '').join(' ')}`.slice(0, 2000));
    } else if (m.method === 'Runtime.exceptionThrown') {
      // EXCEÇÃO NÃO TRATADA -- o que mais importa, e o que faltava.
      //
      // Só `consoleAPICalled` era capturado, então uma exceção que derruba um
      // efeito do React (e com ele um pedaço da tela) passava em silêncio: a
      // varredura de casos-limite dizia "0 problemas" sem poder ver o pior
      // deles. Achado em 23/09/2026, testando a própria ferramenta.
      const d = m.params.exceptionDetails ?? {};
      const texto = d.exception?.description ?? d.text ?? 'exceção sem descrição';
      console.push(`exceção: ${texto}`.slice(0, 2000));
    } else if (m.method === 'Log.entryAdded' && ['error', 'warning'].includes(m.params.entry.level)) {
      // Erros que o navegador reporta fora do console da página: recurso que
      // não carregou, violação de CSP, WebGL perdido.
      const e = m.params.entry;
      // A URL vai junto: "falhou um recurso" sem dizer qual manda quem lê
      // procurar no escuro -- foi o que aconteceu na primeira varredura.
      console.push(`${e.level} (${e.source}): ${e.text}${e.url ? ` :: ${e.url}` : ''}`.slice(0, 2000));
    }
  };
  const cdp = (method, params = {}) => {
    const id = ++seq;
    ws.send(JSON.stringify({ id, method, params }));
    return new Promise((ok, erro) => pendentes.set(id, { ok, erro, method }));
  };
  await cdp('Runtime.enable'); await cdp('Page.enable'); await cdp('Log.enable');

  return {
    cdp, console, exe: path.basename(exe),
    async avaliar(expr, ms = 180000) {
      const r = await Promise.race([
        cdp('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true }),
        esperar(ms).then(() => { throw new Error(`tempo esgotado: ${expr.slice(0, 120)}`); }),
      ]);
      if (r.exceptionDetails) throw new Error(`${expr.slice(0, 120)}: ${r.exceptionDetails.exception?.description ?? r.exceptionDetails.text}`);
      return r.result.value;
    },
    async ir(url) { await cdp('Page.navigate', { url }); },
    async captura(arquivo, clip) {
      const r = await cdp('Page.captureScreenshot', { format: 'png', ...(clip ? { clip: { ...clip, scale: 1 } } : {}) });
      fs.writeFileSync(arquivo, Buffer.from(r.data, 'base64'));
      return path.relative(process.cwd(), arquivo).replaceAll('\\', '/');
    },
    fechar() { try { ws.close(); } catch {} proc.kill(); },
  };
}
