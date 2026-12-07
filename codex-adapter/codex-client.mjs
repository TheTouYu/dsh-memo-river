import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';

/** Use the installed host's schema and configuration writer. */
export async function withCodexClient(fn) {
  const child = spawn(process.env.CODEX_CLI_PATH || 'codex', ['app-server'], {
    stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true,
  });
  const pending = new Map();
  const listeners = new Set();
  let sequence = 0;
  let diagnostic = '';
  child.stderr.on('data', (chunk) => { diagnostic = (diagnostic + chunk).slice(-4000); });
  const rejectAll = (error) => {
    for (const request of pending.values()) request.reject(error);
    pending.clear();
  };
  child.on('error', rejectAll);
  child.on('exit', () => rejectAll(new Error(`Codex app-server exited. ${diagnostic}`)));
  const lines = createInterface({ input: child.stdout });
  lines.on('line', (line) => {
    let message;
    try { message = JSON.parse(line); } catch { return; }
    if (message.method) for (const listener of listeners) listener(message);
    const request = pending.get(message.id);
    if (!request) return;
    pending.delete(message.id);
    if (message.error) request.reject(new Error(JSON.stringify(message.error)));
    else request.resolve(message.result);
  });
  const request = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++sequence;
    const timer = setTimeout(() => { pending.delete(id); reject(new Error(`Codex ${method} timed out`)); }, 30_000);
    pending.set(id, {
      resolve: (value) => { clearTimeout(timer); resolve(value); },
      reject: (error) => { clearTimeout(timer); reject(error); },
    });
    child.stdin.write(JSON.stringify({ id, method, params }) + '\n');
  });
  try {
    await request('initialize', { clientInfo: { name: 'memo-river-install', version: '0.1.0' }, capabilities: { experimentalApi: true } });
    child.stdin.write(JSON.stringify({ method: 'initialized' }) + '\n');
    return await fn(request, (listener) => { listeners.add(listener); return () => listeners.delete(listener); });
  } finally {
    lines.close();
    child.stdin.end();
    child.kill();
    rejectAll(new Error('Codex client closed'));
  }
}

export async function configureHooks({ enable = true, cwd = process.cwd() } = {}) {
  return withCodexClient(async (request) => {
    const listed = await request('hooks/list', { cwds: [cwd] });
    const entry = listed.data[0];
    if (entry.errors.length) throw new Error(JSON.stringify(entry.errors));
    const hooks = entry.hooks.filter((hook) => hook.pluginId === 'memo-river@memo-river-local');
    if (enable && hooks.length !== 8) throw new Error(`Expected 8 memo-river hooks, discovered ${hooks.length}`);
    const edits = hooks.map((hook) => {
      const [declaration, content] = hook.currentHash.split('/');
      return {
        keyPath: `hooks.state.${JSON.stringify(hook.key)}`,
        value: { enabled: enable, trusted_hash: declaration, ...(content ? { trusted_content_hash: content } : {}) },
        mergeStrategy: 'replace',
      };
    });
    if (enable) edits.unshift({ keyPath: 'features.hooks', value: true, mergeStrategy: 'replace' });
    if (edits.length) await request('config/batchWrite', { edits });
    const verified = await request('hooks/list', { cwds: [cwd] });
    const result = verified.data[0].hooks.filter((hook) => hook.pluginId === 'memo-river@memo-river-local');
    if (enable && result.some((hook) => !hook.enabled || hook.trustStatus !== 'trusted')) throw new Error('Hook enablement verification failed');
    return result;
  });
}
