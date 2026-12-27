#!/usr/bin/env node
// Explicit local operator interface. No adapter tool, hook or daemon can publish.
import { readFileSync, existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { Config } from '../lib/config.js'
import { workspacePaths } from '../lib/runtime.js'
import { acquireWorkspace, acquireBucketRuntime, releaseAllWorkspaces } from '../lib/workspace.js'
import { settings } from '../codex-adapter/config.mjs'
import { resolveProject } from '../codex-adapter/routing.mjs'
import { apply, undo, history, pin } from '../lib/riverfix.js'
import { context, discover, experiment } from '../lib/riverfix-lab.js'

async function run() {
  const [cwd, command, arg, restore] = process.argv.slice(2)
  if (!cwd || !['discover', 'sweep', 'probe', 'apply', 'history', 'undo'].includes(command))
    throw Error(
      'node scripts/riverfix.mjs <workspace> discover|sweep|probe|apply|history|undo [manifest.json|--confirm=...]',
    )
  const options = settings()
  const route = resolveProject(resolve(cwd), options)
  const db = route.entry ? join(route.entry.root, 'knowledge_base.sqlite') : workspacePaths(route.cwd).dbPath
  if (!existsSync(db)) throw Error('RF_WORKSPACE_NOT_FOUND')
  const config = Config({
    ...options.config,
    maintenance: { enabled: false },
    embed: { ...options.config.embed, fallbackApiUrl: '' },
  })
  const ws = route.entry ? acquireBucketRuntime(route.entry, config) : acquireWorkspace(route.cwd, config)
  return ws.withDb(async () => {
    const { binding, parse } = await context(ws)
    const current = pin(ws.store, binding)
    const bucket = ws.paths.hash
    if (command === 'history') return { bucket, binding, current, versions: history(ws.store) }
    if (command === 'apply' || command === 'undo') {
      if (!arg?.startsWith('--confirm=')) throw Error('RF_CONFIRMATION_REQUIRED')
      const token = arg.slice('--confirm='.length)
      if (command === 'apply') return { bucket, published: apply(ws.store, binding, parse, token) }
      if (token !== bucket + '@' + current.snapshot.generation) throw Error('RF_STALE_UNDO')
      return {
        bucket,
        published: undo(
          ws.store,
          binding,
          current.snapshot.generation,
          restore == null ? undefined : Number(restore),
        ),
      }
    }
    const manifest = JSON.parse(readFileSync(arg, 'utf8').replace(/^\uFEFF/, ''))
    if (manifest.bucket !== bucket) throw Error('RF_BUCKET_MISMATCH ' + bucket)
    if (command === 'discover') return discover(ws, manifest, manifest.judge, manifest.source)
    if (command === 'probe') return experiment(ws, [manifest.document], manifest.examples, true)
    const { template, weights, examples } = manifest
    if (
      typeof template !== 'string' ||
      template.split('{weight}').length !== 2 ||
      !Array.isArray(weights) ||
      !weights.every((w) => Number.isFinite(w) && w >= -1 && w <= 2)
    )
      throw Error('RF_INVALID_SWEEP')
    const trials = await experiment(
      ws,
      weights.map((w) => template.replace('{weight}', String(w))),
      examples,
    )
    return trials.map((r, i) => ({ weight: weights[i], ...r }))
  })
}
try {
  console.log(JSON.stringify(await run(), null, 2))
} catch (e) {
  console.error(e.message)
  process.exitCode = 1
} finally {
  releaseAllWorkspaces()
}
