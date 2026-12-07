import { createServer } from 'node:net';
import { endpoint } from './ipc.mjs';
import { stateRoot, atomicJson, adapterRoot } from './config.mjs';
import { join } from 'node:path';

let runtime;
let ready;
let closing = false;
const server = createServer((socket) => {
  socket.setEncoding('utf8');
  let buffer = '';
  socket.on('error', () => {});
  socket.on('data', async (chunk) => {
    buffer += chunk;
    if (buffer.length > 8 * 1024 * 1024) return socket.destroy();
    const end = buffer.indexOf('\n');
    if (end < 0) return;
    socket.pause();
    let request;
    try {
      request = JSON.parse(buffer.slice(0, end));
      await ready;
      let result;
      if (request.method === 'ping') result = { pid: process.pid, ready: !closing, adapterRoot, protocol: 1 };
      else if (request.method === 'shutdown') { result = { stopping: true }; setTimeout(shutdown, 100); }
      else {
        if (closing) throw new Error('memo-river service is shutting down');
        result = await runtime.dispatch(request.method, request.params, request.id, request.deadlineAt);
        if (request.deadlineAt < Date.now()) console.error(`[memo-river] late completion method=${request.method} id=${request.id}`);
      }
      socket.end(JSON.stringify({ result }) + '\n');
    } catch (error) {
      socket.end(JSON.stringify({ error: String(error.message || error) }) + '\n');
    }
  });
});

async function shutdown() {
  if (closing) return;
  closing = true;
  server.close();
  await runtime?.queue;
  await runtime?.close();
  process.exit(0);
}

server.on('error', (error) => {
  if (error.code !== 'EADDRINUSE') console.error(error);
  process.exit(error.code === 'EADDRINUSE' ? 0 : 1);
});
server.listen(endpoint, () => {
  // Bind first. Only the elected process opens databases or native libraries.
  ready = import('./runtime.mjs').then(({ CodexRuntime }) => {
    runtime = new CodexRuntime();
    atomicJson(join(stateRoot, 'service.json'), { pid: process.pid, endpoint, startedAt: new Date().toISOString() });
  }).catch((error) => { console.error(error); process.exit(1); });
});
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
