import { createHash, randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { closeSync, mkdirSync, openSync } from 'node:fs';
import { createConnection } from 'node:net';
import { join } from 'node:path';
import { adapterRoot, dshRoot, stateRoot } from './config.mjs';

const namespace = `${stateRoot}\0${dshRoot}`;
const identity = createHash('sha256').update(process.platform === 'win32' ? namespace.toLowerCase() : namespace).digest('hex').slice(0, 24);
export const endpoint = process.platform === 'win32' ? `\\\\.\\pipe\\memo-river-codex-${identity}` : join(stateRoot, `${identity}.sock`);

function exchange(request, timeout) {
  return new Promise((resolve, reject) => {
    const socket = createConnection(endpoint);
    let buffer = '';
    const timer = setTimeout(() => socket.destroy(new Error('memo-river request timed out')), timeout);
    socket.setEncoding('utf8');
    socket.on('connect', () => socket.write(JSON.stringify(request) + '\n'));
    socket.on('data', (chunk) => {
      buffer += chunk;
      if (buffer.length > 16 * 1024 * 1024) return socket.destroy(new Error('Oversized IPC response'));
      const line = buffer.indexOf('\n');
      if (line < 0) return;
      try {
        const reply = JSON.parse(buffer.slice(0, line));
        clearTimeout(timer);
        socket.end();
        if (reply.error) reject(new Error(reply.error));
        else resolve(reply.result);
      } catch (error) { socket.destroy(error); }
    });
    socket.on('error', (error) => { clearTimeout(timer); reject(error); });
    socket.on('close', () => { clearTimeout(timer); if (!buffer.includes('\n')) reject(new Error('memo-river disconnected')); });
  });
}

let starting = null;
async function startService() {
  let existing;
  try { existing = await exchange({ method: 'ping' }, 500); } catch { /* Start on demand. */ }
  if (existing) {
    if (existing.adapterRoot !== adapterRoot || existing.protocol !== 1) throw new Error('memo-river service belongs to another installation. Run the installer to finish upgrading.');
    return;
  }
  mkdirSync(stateRoot, { recursive: true });
  const fd = openSync(join(stateRoot, 'service.log'), 'a');
  const child = spawn(process.execPath, [join(adapterRoot, 'service.mjs')], {
    detached: true, windowsHide: true, stdio: ['ignore', fd, fd],
    env: { ...process.env, MEMO_NATIVE_KERNEL: 'reimpl' },
  });
  closeSync(fd);
  let spawnError;
  child.on('error', (error) => { spawnError = error; });
  child.unref();
  for (let attempt = 0; attempt < 100; attempt++) {
    if (spawnError) throw spawnError;
    try { await exchange({ method: 'ping' }, 300); return; } catch { /* Wait for the elected server. */ }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`memo-river service failed to start; see ${join(stateRoot, 'service.log')}`);
}

export async function rpc(method, params = {}, { timeout = 120_000, start = true, id = randomUUID() } = {}) {
  const deadlineAt = Date.now() + timeout;
  if (start) {
    starting ||= startService().finally(() => { starting = null; });
    await starting;
  }
  const remaining = deadlineAt - Date.now();
  if (remaining <= 0) throw new Error('memo-river request timed out during service startup');
  return exchange({ id, method, params, deadlineAt }, remaining);
}
