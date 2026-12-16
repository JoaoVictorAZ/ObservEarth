// Testa a PRÓPRIA ferramenta: ela vê uma exceção não tratada?
import { abrirChrome, esperar } from './cdp.mjs';
const ch = await abrirChrome({ perfil: 'obs-chrome-erro', largura: 800, altura: 600 });
try {
  await ch.ir('http://127.0.0.1:5173/'); await esperar(7000);
  const antes = ch.console.length;
  await ch.avaliar(`setTimeout(() => { throw new Error('ERRO DE PROPOSITO'); }, 50); 1`);
  await ch.avaliar(`Promise.reject(new Error('PROMESSA REJEITADA DE PROPOSITO')); 1`);
  await ch.avaliar(`fetch('/api/nao-existe-mesmo').catch(() => {}); 1`);
  await esperar(2500);
  const novos = ch.console.slice(antes);
  console.log('capturados:', JSON.stringify(novos.slice(0, 6), null, 1));
} finally { ch.fechar(); }
