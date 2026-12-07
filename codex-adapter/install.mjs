import { execFileSync } from 'node:child_process';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from './build.mjs';
import { stateRoot, atomicJson, readJson } from './config.mjs';
import { configureHooks } from './codex-client.mjs';

const codex = process.env.CODEX_CLI_PATH || 'codex';
const run = (args) => execFileSync(codex, args, { encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
const installationPath = join(stateRoot, 'installation.json');
const previous = readJson(installationPath);

async function stopPrevious() {
  if (!previous?.pluginRoot) return;
  const { rpc } = await import(pathToFileURL(join(previous.pluginRoot, 'codex-adapter', 'ipc.mjs')).href);
  try { await rpc('shutdown', {}, { start: false, timeout: 10_000 }); } catch { return; }
  for (let attempt = 0; attempt < 300; attempt++) {
    try { await rpc('ping', {}, { start: false, timeout: 500 }); } catch { return; }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error('The previous memory service is still finishing an operation. Retry installation after it completes.');
}

function remove(args) {
  try { console.log(run(args)); }
  catch (error) {
    const detail = String(error.stderr || error.message);
    if (!/not found|not installed|unknown marketplace|no marketplace|not configured/i.test(detail)) throw error;
  }
}

if (process.argv.includes('--uninstall')) {
  await configureHooks({ enable: false });
  await stopPrevious();
  remove(['plugin', 'remove', 'memo-river@memo-river-local']);
  remove(['plugin', 'marketplace', 'remove', 'memo-river-local']);
  atomicJson(installationPath, { ...previous, installed: false });
  console.log(JSON.stringify({ removed: true, preservedMemoryRoot: join(process.env.DSH_HOME || join((await import('node:os')).homedir(), '.dsh'), 'memo-river'), preservedSettings: stateRoot }));
} else {
  const packageArg = process.argv.indexOf('--package');
  const destination = join(stateRoot, 'packages', `build-${Date.now()}`);
  let report;
  if (packageArg >= 0) {
    if (!process.argv[packageArg + 1]) throw new Error('--package requires a marketplace directory');
    const source = resolve(process.argv[packageArg + 1]);
    if (!readJson(join(source, 'build.json'))) throw new Error('Missing package build.json');
    const packaged = await import(pathToFileURL(join(source, 'memo-river', 'codex-adapter', 'build.mjs')).href);
    report = packaged.build(destination);
  } else report = build(destination);
  if (!report?.pluginRoot) throw new Error('Missing package build.json');
  if (previous) {
    // Existing processes retain their package and native library until shutdown.
    await stopPrevious();
    remove(['plugin', 'remove', 'memo-river@memo-river-local']);
    remove(['plugin', 'marketplace', 'remove', 'memo-river-local']);
  }
  console.log(run(['plugin', 'marketplace', 'add', report.marketRoot, '--json']));
  console.log(run(['plugin', 'add', 'memo-river@memo-river-local', '--json']));
  atomicJson(installationPath, { ...report, installed: true });
  const hooks = await configureHooks();
  atomicJson(installationPath, { ...report, installed: true, hooksEnabled: true });
  console.log(JSON.stringify({ installed: true, pluginRoot: report.pluginRoot, bytes: report.bytes, hooks: hooks.length }));
}
