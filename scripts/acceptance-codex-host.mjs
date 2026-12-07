import './isolated-env.mjs';
import { ISOLATED_ROOT } from './isolated-env.mjs';
import { strict as assert } from 'node:assert';
import { spawn } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync, readdirSync, renameSync, unlinkSync, existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { randomUUID } from 'node:crypto';
import { parse, stringify } from 'smol-toml';

const productionHome = process.env.CODEX_HOME || join(homedir(), '.codex');
const hostConfig = parse(readFileSync(join(productionHome, 'config.toml'), 'utf8'));
const provider = hostConfig.model_provider;
assert.ok(provider && hostConfig.model_providers?.[provider], 'A configured Responses provider is required');
process.env.CODEX_HOME = join(ISOLATED_ROOT, 'codex-home');
process.env.MEMO_CODEX_HOME = join(process.env.CODEX_HOME, 'memo-river');
process.env.MEMO_NATIVE_KERNEL = 'reimpl';
mkdirSync(process.env.CODEX_HOME, { recursive: true });
// Provider credentials stay in the private temporary host config and are never logged.
writeFileSync(join(process.env.CODEX_HOME, 'config.toml'), stringify({
  model: hostConfig.model, model_provider: provider,
  model_providers: { [provider]: hostConfig.model_providers[provider] },
}), { mode: 0o600 });
const cwd = join(ISOLATED_ROOT, 'host-project');
mkdirSync(cwd);
const run = (program, args, timeout = 180_000, input = '') => new Promise((resolve, reject) => {
  const child = spawn(program, args, { windowsHide: true, env: process.env });
  child.stdin.end(input);
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (chunk) => { stdout += chunk; });
  child.stderr.on('data', (chunk) => { stderr += chunk; });
  child.on('error', reject);
  const timer = setTimeout(() => { child.kill(); reject(new Error('Host acceptance timed out')); }, timeout);
  child.on('exit', (code) => { clearTimeout(timer); resolve({ code, stdout, stderr }); });
});
let rpc;
const checks = [];
const check = (name, value) => { assert.ok(value, name); checks.push(name); console.log(`PASS ${name}`); };
const report = { startedAt: new Date().toISOString(), model: hostConfig.model, checks };
try {
  const { build } = await import('../codex-adapter/build.mjs');
  const original = join(ISOLATED_ROOT, 'distribution-original');
  const distribution = join(ISOLATED_ROOT, 'distribution-moved');
  build(original);
  renameSync(original, distribution);
  const install = await run(process.execPath, ['codex-adapter/install.mjs', '--package', distribution]);
  check('isolated installation succeeds', install.code === 0);
  check('relocated self-contained package installs', install.code === 0);
  const { readJson } = await import('../codex-adapter/config.mjs');
  const installed = readJson(join(process.env.MEMO_CODEX_HOME, 'installation.json'));
  const packagedHooks = readJson(join(installed.pluginRoot, 'hooks', 'hooks.json')).hooks;
  check('host preserves shared context budgets for every injecting hook',
    ['SessionStart', 'UserPromptSubmit', 'PostToolUse'].every((name) => packagedHooks[name][0].hooks[0].additionalContextLimit === 0));
  const doctor = await run(process.execPath, [join(installed.pluginRoot, 'codex-adapter', 'doctor.mjs')]);
  check('packaged doctor verifies runtime and trusted host hooks', doctor.code === 0);
  ({ rpc } = await import(pathToFileURL(join(installed.pluginRoot, 'codex-adapter/ipc.mjs')).href));
  const { CodexRuntime } = await import('../codex-adapter/runtime.mjs');
  const runtime = new CodexRuntime();
  const nonce = `RIVER-${randomUUID()}`;
  const seed = await runtime.dispatch('tools/call', { name: 'memo_write', arguments: {
    cwd, sessionId: 'host-seed', title: 'Codex自动召回接线契约',
    content: `Codex 自动召回接线契约要求每轮输入通过 hooks 注入项目记忆，工具显式携带工作目录和会话标识。验收凭据为 ${nonce}。读取 D1 可以核对此凭据，保存结论时复用这篇文章的标签，并记录工具执行证据。`,
    tags: ['Codex接线', '自动召回', '验收证据'], newTagReason: '隔离宿主验收首次建立接线词汇',
  } }, randomUUID());
  check('real embedding fixture commits', seed.content[0].text.includes('✅ 已写入'));
  await runtime.close();
  const prompt = '请根据项目已有经验说明 Codex 自动召回接线契约，引用已有验收凭据。然后使用 memo_read 读取 D1 并核对。完成后用 memo_write 将本轮验收结论写入当前项目桶，复用标签 Codex接线、自动召回、验收证据。最后报告凭据与工具执行结果。';
  const turn = await run(process.env.CODEX_CLI_PATH || 'codex', [
    'exec', '--json', '--skip-git-repo-check', '--trust', '-s', 'danger-full-access',
    '-c', 'approval_policy="never"', '-C', cwd, prompt,
  ]);
  const events = turn.stdout.split('\n').flatMap((line) => { try { return [JSON.parse(line)]; } catch { return []; } });
  report.hostEvents = events;
  report.hostDiagnostics = turn.stderr;
  writeFileSync(join(ISOLATED_ROOT, 'host-output.jsonl'), turn.stdout);
  if (turn.code !== 0) throw new Error(`Codex host failed ${turn.code}: ${turn.stderr.slice(-2000)}`);
  check('installed Codex runs a real model turn', events.some((event) => event.type === 'turn.completed'));
  const sessionFiles = readdirSync(join(process.env.MEMO_CODEX_HOME, 'sessions'));
  const sessions = sessionFiles.map((file) => readJson(join(process.env.MEMO_CODEX_HOME, 'sessions', file)));
  const live = sessions.find((session) => session.record.id !== 'host-seed' && session.record.prompt === prompt);
  report.sessionEvents = sessions.map((session) => ({ id: session.record.id, prompt: session.record.prompt, events: Object.keys(session.record.replies), turn: session.record.turn }));
  check('real host emits UserPromptSubmit and Stop with turn identity', live?.record.turn === 1 && Object.keys(live.record.replies).some((key) => key.startsWith('Stop:')));
  check('automatic hook context contains the hidden fixture credential', live.record.injections.some((text) => text.includes(nonce)));
  const completed = events.filter((event) => event.type === 'item.completed').map((event) => event.item);
  check('model actually executes memo_read through MCP', completed.some((item) => item.type === 'mcp_tool_call' && item.tool?.includes('memo_read') && item.status === 'completed'));
  check('model actually executes memo_write through MCP', completed.some((item) => item.type === 'mcp_tool_call' && item.tool?.includes('memo_write') && item.status === 'completed'));
  check('model reports the injected credential', completed.some((item) => item.type === 'agent_message' && item.text?.includes(nonce)));
  const reader = new CodexRuntime();
  const ws = reader.workspace(cwd);
  check('DSH shared runtime sees the model write', ws.store.files().length >= 2);
  await reader.close();
  const quantiles = (samples) => {
    const sorted = [...samples].sort((a, b) => a - b);
    const percentile = (p) => Math.round(sorted[Math.ceil(p * sorted.length) - 1] * 10) / 10;
    return { n: samples.length, p50: percentile(.5), p90: percentile(.9), p95: percentile(.95), samples };
  };
  const stop = async () => {
    try { await rpc('shutdown', {}, { start: false, timeout: 10_000 }); } catch { return; }
    for (let i = 0; i < 100; i++) {
      try { await rpc('ping', {}, { start: false, timeout: 200 }); }
      catch { return; }
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    throw new Error('Service failed to stop');
  };
  const sample = async () => {
    const started = performance.now();
    const value = await rpc('hook', { cwd, session_id: randomUUID(), turn_id: randomUUID(), hook_event_name: 'UserPromptSubmit', prompt: 'Codex 自动召回接线契约和验收证据' });
    assert.ok(value.hookSpecificOutput.additionalContext.includes('⟨memo-river'));
    return performance.now() - started;
  };
  const cold = [];
  const warm = [];
  for (let i = 0; i < 10; i++) { await stop(); cold.push(await sample()); }
  for (let i = 0; i < 10; i++) warm.push(await sample());
  report.performanceMs = { processCold: quantiles(cold), steady: quantiles(warm) };
  check('cold and warm measurements each contain ten successful recalls', cold.length === 10 && warm.length === 10);
  const hookScript = `& '${join(installed.pluginRoot, 'bin', 'node.exe').replaceAll("'", "''")}' '${join(installed.pluginRoot, 'codex-adapter', 'hook.mjs').replaceAll("'", "''")}'`;
  const launcher = ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(hookScript, 'utf16le').toString('base64')];
  const failedHook = await run('powershell.exe', launcher, 30_000, JSON.stringify({ cwd, session_id: randomUUID(), hook_event_name: 'UserPromptSubmit', prompt: '缺失回合身份的协议负对照' }));
  check('hook failure produces visible context and diagnostic output', failedHook.code === 0 && JSON.parse(failedHook.stdout).hookSpecificOutput.additionalContext.includes('本次记忆接入未生效') && failedHook.stderr.includes('requires turn_id'));
  const launcherSample = async () => {
    const started = performance.now();
    const result = await run('powershell.exe', launcher, 30_000, JSON.stringify({ cwd, session_id: randomUUID(), turn_id: randomUUID(), hook_event_name: 'UserPromptSubmit', prompt: 'Codex 自动召回接线契约和验收证据' }));
    assert.ok(result.code === 0 && JSON.parse(result.stdout).hookSpecificOutput.additionalContext.includes('⟨memo-river'));
    return performance.now() - started;
  };
  const launcherCold = [];
  const launcherSteady = [];
  for (let i = 0; i < 10; i++) { await stop(); launcherCold.push(await launcherSample()); }
  for (let i = 0; i < 10; i++) launcherSteady.push(await launcherSample());
  report.performanceMs.hookLauncherCold = quantiles(launcherCold);
  report.performanceMs.hookLauncherSteady = quantiles(launcherSteady);
  check('PowerShell hook launcher measurements include ten cold and ten steady recalls', true);
  await stop();
  const before = ws.paths.dbPath;
  const uninstall = await run(process.execPath, ['codex-adapter/install.mjs', '--uninstall']);
  check('uninstallation succeeds', uninstall.code === 0);
  check('uninstallation preserves the shared memory database', existsSync(before));
  report.completedAt = new Date().toISOString();
  console.log(JSON.stringify(report.performanceMs));
} finally {
  if (rpc) { try { await rpc('shutdown', {}, { start: false, timeout: 5000 }); } catch {} }
  // Even preserved failure evidence must discard the private provider copy.
  const privateConfig = join(process.env.CODEX_HOME, 'config.toml');
  if (existsSync(privateConfig)) unlinkSync(privateConfig);
  writeFileSync('.dist/codex-host-acceptance.json', JSON.stringify(report, null, 2));
}
