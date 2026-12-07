import { createRequire } from 'node:module';
import { join } from 'node:path';
import { rpc } from './ipc.mjs';
import { settings, packageRoot, stateRoot, readJson } from './config.mjs';
import { withCodexClient } from './codex-client.mjs';

const installed = readJson(join(stateRoot, 'installation.json'));
if (installed?.installed && installed.pluginRoot !== packageRoot) {
  const { spawnSync } = await import('node:child_process');
  const result = spawnSync(join(installed.pluginRoot, 'bin', 'node.exe'),
    [join(installed.pluginRoot, 'codex-adapter', 'doctor.mjs'), ...process.argv.slice(2)],
    { stdio: 'inherit', windowsHide: true });
  if (result.error) throw result.error;
  process.exit(result.status ?? 1);
}

const config = settings();
const status = await rpc('status');
const kernel = createRequire(import.meta.url)(join(packageRoot, 'kernel', 'index.js'));
const response = await fetch(`${config.config.embed.apiUrl.replace(/\/+$/, '')}/v1/embeddings`, {
  method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${config.config.embed.apiKey}` },
  body: JSON.stringify({ model: config.config.embed.model, input: ['记忆河流 Codex 接线自检'] }), signal: AbortSignal.timeout(15_000),
});
if (!response.ok) throw new Error(`Embedding endpoint returned HTTP ${response.status}`);
const embedding = (await response.json()).data?.[0]?.embedding;
const checks = {
  tools: status.tools.length === 15,
  dimensions: embedding?.length === config.config.embed.dimension,
  geometry: typeof kernel.runMemoGeometry === 'function',
  kernel: status.kernel === 'reimpl',
};
let installation;
if (!process.argv.includes('--runtime-only')) {
  const saved = readJson(join(stateRoot, 'installation.json'));
  installation = await withCodexClient(async (request) => {
    const listed = await request('hooks/list', { cwds: [process.cwd()] });
    const config = await request('config/read', { includeLayers: false });
    const hooks = listed.data[0].hooks.filter((hook) => hook.pluginId === 'memo-river@memo-river-local');
    return { installed: saved?.installed === true, pluginRoot: saved?.pluginRoot,
      hooks: hooks.length, trusted: hooks.every((hook) => hook.enabled && hook.trustStatus === 'trusted'),
      hooksFeature: config.config.features?.hooks === true };
  });
  checks.installation = installation.installed;
  checks.hooks = installation.hooks === 8 && installation.trusted && installation.hooksFeature;
}
console.log(JSON.stringify({ checks, installation, status, node: process.version, embeddingDimensions: embedding?.length }, null, 2));
if (Object.values(checks).some((value) => !value)) process.exitCode = 1;
