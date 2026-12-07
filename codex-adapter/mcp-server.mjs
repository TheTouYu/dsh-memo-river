import { createInterface } from 'node:readline';
import { randomUUID } from 'node:crypto';
import { rpc } from './ipc.mjs';

const lines = createInterface({ input: process.stdin, crlfDelay: Infinity });
const write = (value) => process.stdout.write(JSON.stringify(value) + '\n');

async function dispatch(message) {
  const { method, params, id } = message;
  if (id === undefined) return;
  try {
    let result;
    if (method === 'initialize') result = {
      protocolVersion: ['2024-11-05', '2025-03-26', '2025-06-18', '2025-11-25'].includes(params?.protocolVersion) ? params.protocolVersion : '2025-06-18',
      capabilities: { tools: {} }, serverInfo: { name: 'memo-river', version: '0.1.0' },
      instructions: '记忆河流与 DSH 共享项目记忆。每次调用使用当前 hook 上下文中的 cwd 和 sessionId。阶段性结论按现行质量规则写入。',
    };
    else if (method === 'ping') result = {};
    else if (method === 'tools/list' || method === 'tools/call') result = await rpc(method, params, { id: randomUUID() });
    else return write({ jsonrpc: '2.0', id, error: { code: -32601, message: `Unknown method ${method}` } });
    write({ jsonrpc: '2.0', id, result });
  } catch (error) {
    if (method === 'tools/call') write({ jsonrpc: '2.0', id, result: { isError: true, content: [{ type: 'text', text: String(error.message || error) }] } });
    else write({ jsonrpc: '2.0', id, error: { code: -32603, message: String(error.message || error) } });
  }
}

let pending = Promise.resolve();
lines.on('line', (line) => {
  pending = pending.then(async () => {
    try { await dispatch(JSON.parse(line)); }
    catch { write({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Invalid JSON' } }); }
  });
});
lines.on('close', () => { pending.catch((error) => console.error(error)); });
