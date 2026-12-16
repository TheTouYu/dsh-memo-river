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

function projectLayout(cwd) {
  if (typeof cwd !== 'string' || !isAbsolute(cwd) || !existsSync(cwd)) throw new Error('cwd must be an existing absolute project directory');
  try {
    const worktrees = execFileSync('git', ['-C', cwd, 'worktree', 'list', '--porcelain', '-z'],
      { encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    const paths = worktrees.split('\0').filter((field) => field.startsWith('worktree ')).map((field) => field.slice(9));
    if (!paths[0] || !isAbsolute(paths[0])) throw new Error('Git did not return a main worktree');
    return { root: realpathSync.native(paths[0]), trees: paths.filter(existsSync).map(pathKey).sort((a, b) => b.length - a.length) };
  } catch {
    return { root: realpathSync.native(cwd), trees: [pathKey(cwd)] };
  }
}

export function projectRoot(cwd) {
  return projectLayout(cwd).root;
}

// Compare paths relative to their own worktrees. A linked tree may itself
// live inside the main tree, so strip the longest matching root first.
function nearestBuckets(cwd, trees, buckets) {
  function suffix(dir) {
    const path = pathKey(dir);
    const tree = trees.find((base) => path === base || path.startsWith(base + '/'));
    return tree === undefined ? null : path.slice(tree.length);
  }
  const current = suffix(cwd);
  if (current === null) throw new Error('Git did not list the current worktree');
  const matches = [];
  let best = -1;
  for (const bucket of buckets) {
    if (!bucket.cwd || !existsSync(bucket.cwd)) continue;
    const scope = suffix(bucket.cwd);
    if (scope === null || scope.length < best || (current !== scope && !current.startsWith(scope + '/'))) continue;
    if (scope.length > best) matches.length = 0;
    best = scope.length;
    matches.push(bucket);
  }
  return matches;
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
  const { root, trees } = projectLayout(cwd);
  const key = pathKey(root);
  const buckets = existingBuckets();
  const explicit = options.projectBuckets?.[key];
  const matches = explicit
    ? buckets.filter((b) => b.hash === explicit || b.bucket === explicit)
    : nearestBuckets(cwd, trees, buckets);
  if (matches.length > 1) throw new Error(`Ambiguous project memory bucket: ${matches.map((b) => `${b.bucket} (${b.hash})`).join(', ')}. Set projectBuckets[${JSON.stringify(key)}] to its hash.`);
  if (explicit && matches.length === 0) throw new Error(`Configured project bucket does not exist: ${explicit}`);
  return { projectRoot: root, cwd: matches[0]?.cwd || root, entry: matches[0] || null };
}
