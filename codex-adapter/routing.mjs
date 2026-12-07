import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, realpathSync } from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';
import { dshRoot } from './config.mjs';

export function pathKey(path) {
  let full = resolve(path);
  if (existsSync(full)) full = realpathSync.native(full);
  full = full.replace(/\\/g, '/').replace(/\/+$/, '');
  return process.platform === 'win32' ? full.toLowerCase() : full;
}

export function projectRoot(cwd) {
  if (typeof cwd !== 'string' || !isAbsolute(cwd) || !existsSync(cwd)) throw new Error('cwd must be an existing absolute project directory');
  try {
    const worktrees = execFileSync('git', ['-C', cwd, 'worktree', 'list', '--porcelain', '-z'],
      { encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    const main = worktrees.split('\0').find((field) => field.startsWith('worktree '))?.slice(9);
    if (!main || !isAbsolute(main)) throw new Error('Git did not return a main worktree');
    return realpathSync.native(main);
  } catch {
    return realpathSync.native(cwd);
  }
}

export function existingBuckets() {
  const root = join(dshRoot, 'memo-river');
  if (!existsSync(root)) return [];
  return readdirSync(root).filter((name) => /^[a-f0-9]{16}$/.test(name)).flatMap((hash) => {
    const dir = join(root, hash);
    if (!existsSync(join(dir, 'knowledge_base.sqlite'))) return [];
    try { return [{ ...JSON.parse(readFileSync(join(dir, 'workspace.json'), 'utf8')), hash, root: dir }]; }
    catch { return []; }
  });
}

export function resolveProject(cwd, options = {}) {
  const root = projectRoot(cwd);
  const key = pathKey(root);
  const buckets = existingBuckets();
  const explicit = options.projectBuckets?.[key];
  const matches = explicit
    ? buckets.filter((b) => b.hash === explicit || b.bucket === explicit)
    : buckets.filter((b) => b.cwd && (pathKey(b.cwd) === key ||
      (existsSync(b.cwd) && pathKey(projectRoot(b.cwd)) === key)));
  if (matches.length > 1) throw new Error(`Ambiguous project memory bucket: ${matches.map((b) => `${b.bucket} (${b.hash})`).join(', ')}. Set projectBuckets[${JSON.stringify(key)}] to its hash.`);
  if (explicit && matches.length === 0) throw new Error(`Configured project bucket does not exist: ${explicit}`);
  return { projectRoot: root, cwd: matches[0]?.cwd || root, entry: matches[0] || null };
}
