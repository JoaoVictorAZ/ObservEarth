import { runTask, transferBuffers, type TaskKind, type TaskInputs } from './tasks.ts';
const port = self as unknown as { onmessage: ((event: MessageEvent) => void) | null; postMessage(value: unknown, transfer?: ArrayBuffer[]): void };
port.onmessage = async event => {
  const { id, kind, input } = event.data as { id: number; kind: TaskKind; input: TaskInputs[TaskKind] };
  try { const result = await runTask(kind, input); port.postMessage({ id, ok: true, result }, transferBuffers(result)); }
  catch (error) { port.postMessage({ id, ok: false, message: error instanceof Error ? error.message : String(error) }); }
};
