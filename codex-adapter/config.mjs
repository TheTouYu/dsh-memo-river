import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parse as parseYaml } from 'yaml';

export const adapterRoot = dirname(fileURLToPath(import.meta.url));
export const packageRoot = resolve(adapterRoot, '..');
const pathsFile = join(adapterRoot, 'runtime.paths.json');
const installedPaths = existsSync(pathsFile) ? JSON.parse(readFileSync(pathsFile, 'utf8')) : {};
function canonicalRoot(path) {
  const full = resolve(path);
  if (existsSync(full)) return realpathSync.native(full);
  return join(canonicalRoot(dirname(full)), basename(full));
}
export const stateRoot = canonicalRoot(process.env.MEMO_CODEX_HOME || installedPaths.stateRoot || join(process.env.CODEX_HOME || join(homedir(), '.codex'), 'memo-river'));
export const dshRoot = canonicalRoot(process.env.DSH_HOME || installedPaths.dshRoot || join(homedir(), '.dsh'));
process.env.DSH_HOME = dshRoot;

export function readJson(path, fallback = null) {
  if (!existsSync(path)) return fallback;
  return JSON.parse(readFileSync(path, 'utf8'));
}

export function atomicJson(path, value) {
  mkdirSync(dirname(path), { recursive: true });
  const temp = `${path}.${process.pid}.tmp`;
  writeFileSync(temp, JSON.stringify(value, null, 2) + '\n', { mode: 0o600 });
  renameSync(temp, path);
}

export function merge(base, overrides) {
  const out = { ...base };
  for (const [key, value] of Object.entries(overrides || {})) {
    out[key] = value && typeof value === 'object' && !Array.isArray(value)
      ? merge(base?.[key] || {}, value) : value;
  }
  return out;
}

const JS_EXPRESSION = Symbol('dsh-js-expression');
function yamlFile(path) {
  if (!existsSync(path)) return [];
  return parseYaml(readFileSync(path, 'utf8'), {
    customTags: [{ tag: 'tag:yaml.org,2002:js', resolve: (expression) => ({ [JS_EXPRESSION]: { expression, path } }) }],
  });
}

function evaluate(value) {
  if (value?.[JS_EXPRESSION]) {
    const { expression, path } = value[JS_EXPRESSION];
    return Function('process', 'baseUrl', 'ctx', `return (${expression})`)(process, pathToFileURL(path).href, { get: () => undefined });
  }
  if (Array.isArray(value)) return value.map(evaluate);
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, child]) => [key, evaluate(child)]));
  return value;
}

function nodes(value) {
  if (!value || typeof value !== 'object') return [];
  return [value, ...Object.values(value).flatMap((child) =>
    Array.isArray(child) ? child.flatMap(nodes) : nodes(child))];
}

/** Read the selected DSH preset and its profile patch without copying provider credentials. */
export function dshDefaults() {
  const profile = process.env.DSH_PROFILE_DIR || join(dshRoot, 'profiles', process.env.DSH_PROFILE || 'desktop');
  const patch = yamlFile(join(profile, 'cordis.patch.yml'));
  const selected = nodes(patch).find((n) => n.id === 'agent-preset-registry')?.config?.selectedDefault || 'memo-river';
  const bundle = yamlFile(join(packageRoot, 'bundle', 'cordis.patch.yml'));
  const matching = tree => nodes(tree).filter(n => n.name === '@deepseek-ai/dsh-agent-preset' && n.config?.id === selected);
  // An OPS preset can be provided by another bundle enabled in this profile.
  // Evaluate only the chosen plugin block, never expressions from sibling presets.
  const presets = matching(bundle);
  if (!presets.length) {
    const profileManifest = readJson(join(profile, 'package.json'), {});
    for (const name of profileManifest.dsh?.profile?.bundles || []) {
      if (typeof name !== 'string' || name === '@dsh-external/dsh-memo-river') continue;
      const spec = profileManifest.dependencies?.[name];
      const dir = spec?.startsWith('link:') ? resolve(profile, spec.slice(5)) : join(profile, 'node_modules', name);
      const source = readJson(join(dir, 'package.json'), {})?.dsh?.bundle?.patch;
      for (const file of [source].flat()) {
        if (typeof file === 'string') presets.push(...matching(yamlFile(resolve(dir, file))));
      }
    }
  }
  presets.push(...matching(patch));
  const plugin = presets.flatMap(nodes).filter((n) => n.id === 'memo-river-plugin');
  if (plugin.length === 0) throw new Error(`DSH selected preset ${selected} has no memo-river-plugin; set MEMO_CODEX_CONFIG explicitly`);
  let config = plugin.reduce((out, n) => merge(out, evaluate(n.config)), {});
  for (const entry of patch) {
    if (entry.id === 'memo-river-plugin') config = merge(config, evaluate(entry.config));
  }
  const tuningPath = join(dshRoot, '.agent-presets', selected, 'tuning.json');
  const tuning = readJson(tuningPath, {});
  config.inject = merge(config.inject, Object.fromEntries(Object.entries(tuning).filter(([key]) => key !== 'hubGateMode')));
  if (tuning.hubGateMode !== undefined) config.write = merge(config.write, { hubGateMode: tuning.hubGateMode });
  return { config, source: { profile, preset: selected, tuningPath } };
}

export function settings() {
  const path = process.env.MEMO_CODEX_CONFIG || join(stateRoot, 'config.json');
  const local = readJson(path, {});
  const defaults = readJson(join(adapterRoot, 'config.defaults.json')) || dshDefaults();
  const config = merge(defaults.config, local.config);
  config.native = { ...config.native, kernel: 'reimpl', vcpRoot: packageRoot };
  return { ...defaults, ...local, config, stateRoot, configPath: path, projectBuckets: local.projectBuckets || {} };
}
