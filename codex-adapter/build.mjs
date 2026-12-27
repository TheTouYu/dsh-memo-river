import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { adapterRoot, packageRoot, dshDefaults, atomicJson, dshRoot, stateRoot } from './config.mjs';

export function build(destination = join(packageRoot, '.dist', 'codex-marketplace')) {
  const marketRoot = resolve(destination);
  const output = join(marketRoot, 'memo-river');
  // Build into a fresh versioned directory so loaded native binaries are never overwritten.
  if (existsSync(output)) throw new Error(`Build destination already exists: ${output}. Use a fresh directory.`);
  mkdirSync(output, { recursive: true });
  const copy = (source, target) => cpSync(source, target, { recursive: true, dereference: true,
    filter: (path) => !relative(source, path).split(/[\\/]/).includes('node_modules') });
  copy(adapterRoot, join(output, 'codex-adapter'));
  copy(join(packageRoot, 'lib'), join(output, 'lib'));
  // Keep the operator CLI separate from the MCP and hook entry points.
  for (const file of ['scripts/riverfix.mjs', 'docs/RIVERMEMO-V6-2026-12-23.md']) {
    if (existsSync(join(packageRoot, file))) copy(join(packageRoot, file), join(output, file));
  }
  const acceptance = 'CODEX-ADAPTER-ACCEPTANCE-2026-11-25.md';
  if (existsSync(join(packageRoot, 'docs', acceptance))) {
    copy(join(packageRoot, 'docs', acceptance), join(output, 'docs', acceptance));
  }
  copy(join(adapterRoot, '.codex-plugin'), join(output, '.codex-plugin'));
  const plugin = JSON.parse(readFileSync(join(output, '.codex-plugin', 'plugin.json'), 'utf8'));
  plugin.version = `0.1.0-dev.${Date.now()}`;
  atomicJson(join(output, '.codex-plugin', 'plugin.json'), plugin);
  copy(join(adapterRoot, 'skills'), join(output, 'skills'));
  mkdirSync(join(output, 'kernel'), { recursive: true });
  for (const name of ['index.js', 'package.json', 'UPSTREAM.md', 'UPSTREAM-LICENSE.txt', 'APACHE-2.0.txt', `memo-kernel.${process.platform}-${process.arch}-${process.platform === 'linux' ? 'gnu' : 'unknown'}.node`]) {
    cpSync(join(packageRoot, 'kernel', name), join(output, 'kernel', name));
  }
  atomicJson(join(output, 'package.json'), { name: 'codex-memo-river-runtime', version: '0.1.0', private: true, type: 'module' });
  const defaultsPath = join(adapterRoot, 'config.defaults.json');
  const defaults = existsSync(join(packageRoot, 'bundle', 'cordis.patch.yml'))
    ? dshDefaults() : JSON.parse(readFileSync(defaultsPath, 'utf8'));
  atomicJson(join(output, 'codex-adapter', 'config.defaults.json'), defaults);
  atomicJson(join(output, 'codex-adapter', 'runtime.paths.json'), { dshRoot, stateRoot });
  const copied = new Map();
  function dependency(name, from) {
    const require = createRequire(from);
    let entry;
    try { entry = require.resolve(`${name}/package.json`); }
    catch { entry = require.resolve(name); }
    let root = dirname(realpathSync(entry));
    while (!existsSync(join(root, 'package.json'))) {
      const parent = dirname(root);
      if (parent === root) throw new Error(`Cannot locate dependency ${name}`);
      root = parent;
    }
    const manifest = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
    if (copied.has(name)) {
      if (copied.get(name) !== manifest.version) throw new Error(`Dependency version conflict for ${name}`);
      return;
    }
    copied.set(name, manifest.version);
    copy(root, join(output, 'node_modules', name));
    for (const child of Object.keys(manifest.dependencies || {})) dependency(child, join(root, 'package.json'));
    for (const child of Object.keys(manifest.peerDependencies || {})) {
      if (manifest.peerDependenciesMeta?.[child]?.optional) continue;
      dependency(child, join(root, 'package.json'));
    }
  }
  for (const name of ['@deepseek-ai/dsh-tools', '@deepseek-ai/dsh-llm', 'schemastery', 'undici', 'proper-lockfile', 'yaml', 'smol-toml']) {
    dependency(name, join(packageRoot, 'package.json'));
  }
  mkdirSync(join(output, 'bin'), { recursive: true });
  const executable = process.platform === 'win32' ? 'node.exe' : 'node';
  cpSync(process.execPath, join(output, 'bin', executable));
  const node = join(output, 'bin', executable);
  const hook = join(output, 'codex-adapter', 'hook.mjs');
  atomicJson(join(output, '.mcp.json'), { mcpServers: { memo_river: { command: node, args: [join(output, 'codex-adapter', 'mcp-server.mjs')], startup_timeout_sec: 30, tool_timeout_sec: 180 } } });
  const events = ['SessionStart', 'UserPromptSubmit', 'PostToolUse', 'Stop', 'PostCompact', 'SessionEnd', 'PreModelRequest', 'PostModelRequest'];
  const script = `& '${node.replaceAll("'", "''")}' '${hook.replaceAll("'", "''")}'`;
  const command = process.platform === 'win32'
    ? `powershell.exe -NoLogo -NoProfile -NonInteractive -EncodedCommand ${Buffer.from(script, 'utf16le').toString('base64')}`
    : `"${node}" "${hook}"`;
  const hooks = Object.fromEntries(events.map((name) => [name, [{
    hooks: [{ type: 'command', command, timeout: name === 'SessionEnd' ? 3 : 30,
      ...(['SessionStart', 'UserPromptSubmit', 'PostToolUse'].includes(name) ? { additionalContextLimit: 0 } : {}),
    }],
  }]]));
  // The manifest paths are rooted at the installed plugin directory.
  atomicJson(join(output, 'hooks', 'hooks.json'), { hooks });
  atomicJson(join(marketRoot, '.agents', 'plugins', 'marketplace.json'), {
    name: 'memo-river-local', plugins: [{ name: 'memo-river', source: { source: 'local', path: './memo-river' } }],
  });
  for (const [name, args] of [['install.ps1', '--package $PSScriptRoot'], ['uninstall.ps1', '--uninstall']]) {
    writeFileSync(join(marketRoot, name), [
      'param([string]$NodePath)',
      "$ErrorActionPreference = 'Stop'",
      "$memoNode = Join-Path $PSScriptRoot 'memo-river/bin/node.exe'",
      '$memoCodexHome = if ($env:CODEX_HOME) { $env:CODEX_HOME } else { Join-Path $env:USERPROFILE ".codex" }',
      '$memoStateHome = if ($env:MEMO_CODEX_HOME) { $env:MEMO_CODEX_HOME } else { Join-Path $memoCodexHome "memo-river" }',
      '$memoInstallation = Join-Path $memoStateHome "installation.json"',
      'if (Test-Path -LiteralPath $memoInstallation) {',
      '  $memoPrevious = Get-Content -LiteralPath $memoInstallation -Raw | ConvertFrom-Json',
      '  if ($memoPrevious.pluginRoot) {',
      '    $memoInstalledNode = Join-Path $memoPrevious.pluginRoot "bin/node.exe"',
      '    if (Test-Path -LiteralPath $memoInstalledNode) { $memoNode = $memoInstalledNode }',
      '  }',
      '}',
      'if ($NodePath) { $memoNode = (Resolve-Path -LiteralPath $NodePath).Path }',
      "$memoInstaller = Join-Path $PSScriptRoot 'memo-river/codex-adapter/install.mjs'",
      `& $memoNode $memoInstaller ${args}`,
      'exit $LASTEXITCODE', '',
    ].join('\r\n'));
  }
  let bytes = 0;
  const count = (dir) => { for (const name of readdirSync(dir)) { const p = join(dir, name); if (statSync(p).isDirectory()) count(p); else bytes += statSync(p).size; } };
  count(output);
  const report = { marketRoot, pluginRoot: output, dependencies: Object.fromEntries(copied), bytes, builtAt: new Date().toISOString() };
  atomicJson(join(marketRoot, 'build.json'), report);
  return report;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  console.log(JSON.stringify(build(process.argv[2]), null, 2));
}
