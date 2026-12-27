// Independent synthetic vectors, real SQLite/NNLS/pipeline/scoring/host selection.
import { ISOLATED_ROOT } from './isolated-env.mjs'
import { join } from 'node:path'
import { mkdtempSync } from 'node:fs'
import assert from 'node:assert/strict'
import { Config } from '../lib/config.js'
import { acquireWorkspace, releaseAllWorkspaces } from '../lib/workspace.js'
import * as rf from '../lib/riverfix.js'
import { discover, diagnose, experiment } from '../lib/riverfix-lab.js'
const dim = 1024
const vec = (...c) => {
  const v = new Float32Array(dim)
  v.set(c.map((x) => x / Math.hypot(...c)))
  return v
}
const lens = vec(0.75, Math.sqrt(1 - 0.75 ** 2)),
  remote = vec(0, 0, 0, 1)
const config = Config({
  native: { kernel: 'reimpl', vcpRoot: ISOLATED_ROOT },
  embed: {
    apiUrl: 'http://127.0.0.1:8091',
    model: 'fixture',
    dimension: dim,
    apiKey: 'local',
    fallbackApiUrl: '',
  },
  inject: { hybridEvidence: false, mode: 'topology_v3', k: 1 },
})
const cwd = mkdtempSync(join(ISOLATED_ROOT, 'signed-rf-'))
const ws = acquireWorkspace(cwd, config)
const store = ws.store
const parent = store.upsertTag('Acme', vec(1))
const focus = store.upsertTag('Acme Lens', lens)
const source = store.upsertTag('AR42', vec(0, 0, 1))
const other = store.upsertTag('Orion', remote)
const old = store.upsertTag('Archive', vec(0, 0, 0, 0, 1))
const competitor = store.upsertTag('Legacy', vec(0, 0, 0, 0, 0, 1))
const add = (id, vector, tagIds) =>
  store.writeDiary({
    path: id + '.md',
    diaryName: 'test',
    checksum: id,
    mtime: 1,
    size: 1,
    content: 'Document ' + id,
    chunkVector: vector,
    tagIds,
  })
const wanted = add('optics', vec(0.53, 0.74, 0.414), [source, old])
const rival = add('confuser', vec(0.82, 0.54, 0, 0, 0.19), [competitor, old])
const ref = add('reference', vec(0, 0, 0, 0.7, 0, 0.7), [parent, focus])
const ctrl = add('orion', vec(0, 0, 0.1, 0.99), [other, old])
ws.embed.embed = async (texts) =>
  texts.map((t) => (t === 'Orion' ? remote : t === 'outlier' ? vec(0, 0, 0, 0, 0, 0, 0, 1) : lens))
const opts = {
  queryId: 'test',
  k: 1,
  mode: 'topology_v3',
  trace: 'pool',
  dynamicK: 1,
  tokenBudget: 3000,
  gate: false,
  gateThreshold: 0.55,
  minKnnForReward: 0.6,
}
const query = 'Acme Lens'
const baseline = await ws.recall(query, opts)
const { binding, parse } = ws.engine.riverFixContext()
const doc = 'Title: entity\nLink: AR42 → Acme Lens [1]'
const draft = rf.compileRule(store, binding, parse, doc)
const negative = rf.compileRule(store, binding, parse, 'Title: counter\nLink: Legacy → Acme Lens [-1]')
const pair = await ws.recall(query, { ...opts, probes: [draft, negative] })
assert.equal(pair.fallbackReason, null)
const [positive, neg] = pair.probes
const scores = (o) => o.diagnostics.nativeScores.map((r) => [r.chunkId, r.score])
const row = (o, id) => o.diagnostics.nativeScores.find((r) => r.chunkId === id)
assert.deepEqual(scores(pair), scores(baseline))
assert.deepEqual(pair.diagnostics.calibration.supersededIds, [parent])
assert.equal(pair.diagnostics.calibration.exactFocusId, focus)
assert.equal(pair.selected[0].id, rival.chunkId)
for (const arm of [positive, neg]) {
  assert.equal(arm.selected[0].id, wanted.chunkId)
  assert.equal(arm.diagnostics.controlId, pair.diagnostics.controlId)
  assert.deepEqual(arm.diagnostics.parameters, pair.diagnostics.parameters)
  assert.deepEqual(
    scores(arm)
      .map((x) => x[0])
      .sort(),
    scores(pair)
      .map((x) => x[0])
      .sort(),
  )
}
assert.equal(row(positive, 1).topologyV3.genusGate, 1)
assert.equal(row(neg, 2).topologyV3.fixCounter.weight, -1)
assert.equal(row(neg, 2).topologyV3.genusGate, 0)
const sub = await ws.recall(query + ' 配件', { ...opts, probes: [negative] })
assert.equal(sub.diagnostics.calibration.exactFocusId, null)
assert.deepEqual(scores(sub.probes[0]), scores(sub))
const missing = await ws.recall(query, { ...opts, coreTags: ['Acme'], probes: [draft] })
assert.deepEqual(scores(missing), scores(missing.probes[0]))
assert.equal(diagnose(missing, 1, 1).blocker, 'no-parent')
const suppressed = await ws.recall(query, { ...opts, minKnnForReward: 0.99, probes: [draft] })
assert.equal(diagnose(suppressed, 1, 1).blocker, 'reward-suppressed')
assert.equal(suppressed.probes[0].selected[0].id, suppressed.selected[0].id)
const blocked = await ws.recall('outlier', { ...opts, gate: true, passive: true, probes: [draft] })
assert.equal(diagnose(blocked, 1, 1).stage, 'gate-rejected')
assert.equal(diagnose(pair, 999, 1).stage, 'outside-pool')
assert.equal(
  diagnose({ ...pair, selected: [], dropped: [{ id: 2, reason: 'recency-floor-evicted' }] }, 2, 1).stage,
  'host-dropped',
)
assert.equal(diagnose(pair, 1, 1).stage, 'low-rank')
const ex = { query, k: 1, kind: 'positive', expected: 1 }
const counter = { query: 'Orion', k: 1, kind: 'counter', expected: ctrl.chunkId }
const ideas = await discover(ws, ex, [{ id: 1, score: 0.93 }], 'fixture')
assert.equal(ideas.misses[0].links.length, 1)
assert.equal(ideas.misses[0].links[0].line, 'Link: AR42 → Acme Lens [1]')
for (const item of [
  { id: 2, score: 1 },
  { id: 1, score: 0 },
  { id: 1, score: NaN },
])
  assert.equal((await discover(ws, ex, [item], 'fixture')).misses.length, 0)
assert.equal(rf.generation(store), 0)
assert.throws(
  () => rf.compileRule(store, binding, parse, 'Title: bad\nLink: Legacy → Fake [-1]'),
  /INVALID_ENDPOINT/,
)
const sweep = await experiment(
  ws,
  [0, 0.5, 0.9, 1].map((w) => doc.replace('[1]', '[' + w + ']')),
  [ex, counter],
)
assert.equal(new Set(sweep.map((s) => s.cases[0].trial.controlId)).size, 1)
assert.ok(sweep.every((s) => s.ticket === null))
assert.equal(sweep[0].eligible, false)
assert.equal(sweep[3].eligible, true, JSON.stringify(sweep[3]))
assert.equal(rf.generation(store), 0)
const harmful = { ...counter, query: query + ' old model', expected: 2 }
const [rejected] = await experiment(ws, [doc], [ex, harmful], true)
assert.equal(rejected.ticket, null)
assert.equal(rejected.cases[1].trial.gain, -1)
assert.equal((await experiment(ws, [doc], [ex], true))[0].ticket, null)
const [signed] = await experiment(ws, [negative.document], [ex, harmful])
assert.ok(signed.eligible)
assert.equal(signed.cases[1].trial.gain, 0)
assert.equal(signed.ticket, null)
const [unused] = await experiment(ws, [doc + '\nLink: Orion → Acme [1]'], [ex, counter], true)
assert.ok(unused.untested.length)
assert.equal(unused.ticket, null)
const [expiring] = await experiment(ws, [doc], [ex, counter], true)
const now = Date.now
try {
  Date.now = () => now() + 16 * 60000
  assert.throws(() => rf.apply(store, binding, parse, expiring.ticket), /INVALID_TICKET/)
} finally {
  Date.now = now
}
assert.equal(rf.generation(store), 0)
const [accepted] = await experiment(ws, [doc], [ex, counter], true)
assert.ok(accepted.ticket)
assert.throws(() => rf.apply(store, binding, parse, 'wrong'), /CONFIRMATION/)
assert.throws(() => rf.apply(store, { ...binding, dimension: 3 }, parse, accepted.ticket), /STALE/)
assert.throws(() => rf.apply(store, { ...binding, artifactSig: 'wrong' }, parse, accepted.ticket), /STALE/)
const peer = acquireWorkspace(mkdtempSync(join(ISOLATED_ROOT, 'peer-')), config)
assert.throws(() => rf.assertCandidate(peer.store, binding, draft), /STALE_WORKSPACE/)
const v1 = await ws.withDb(async () => rf.apply(store, binding, parse, accepted.ticket))
assert.equal(v1.number, 1)
assert.equal(v1.trials.length, 2)
assert.throws(() => rf.apply(store, binding, parse, accepted.ticket), /CONFIRMATION/)
assert.throws(() => rf.assertCandidate(store, binding, draft), /STALE_CANDIDATE/)
const empty = rf.compileRule(store, binding, parse, doc.replace('[1]', '[0]'))
const active = await ws.recall(query, { ...opts, probes: [empty] })
assert.deepEqual(scores(active), scores(positive))
assert.deepEqual(scores(active.probes[0]), scores(baseline))
assert.equal(active.diagnostics.fixGeneration, 1)
assert.equal(active.diagnostics.fixCandidateId, draft.snapshot.id)
process.env.MEMO_CODEX_HOME = join(ISOLATED_ROOT, 'codex')
const { CodexRuntime } = await import('../codex-adapter/runtime.mjs')
const rt = new CodexRuntime({ config, projectBuckets: {}, stateRoot: process.env.MEMO_CODEX_HOME })
const viaAdapters = async (expected) => {
  const args = { query, k: 1, debug: true, truncate: false }
  const sessionId = 'fixture-' + expected
  const mcp = await rt.dispatch(
    'tools/call',
    { name: 'memo_recall', arguments: { ...args, cwd, sessionId } },
    sessionId,
  )
  const codex = mcp.content.map((c) => c.text).join('\n')
  const dsh = await rt.tools
    .get('memo_recall')
    .execute(args, { agent: { session: { id: sessionId, header: { cwd }, deriveMessages: () => [] } } })
  for (const text of [codex, dsh]) {
    assert.equal(Number(text.match(/· D(\d+)「/)?.[1]), expected)
    assert.ok(text.includes('"genusGate"') && text.includes('"scoreClipping"'))
    assert.equal(text.includes('"fixWitnesses"'), expected === 1)
  }
}
await viaAdapters(1)
const key = 'memo:riverfix:v1:1'
const original = store.kvGet(key)
try {
  store.kvSet(key, original.slice(0, -1))
  const safe = await ws.recall(query, opts)
  assert.equal(safe.diagnostics.fixState, 'invalid')
  assert.deepEqual(scores(safe), scores(baseline))
  await assert.rejects(experiment(ws, [doc], [ex, counter], true), /RF_INVALID_VERSION/)
} finally {
  store.kvSet(key, original)
}
assert.equal(rf.pin(store, { ...binding, modelSig: 'other' }).state, 'stale')
assert.throws(() => rf.undo(store, binding, 0), /STALE_UNDO/)
await ws.withDb(async () => rf.undo(store, binding, 1))
assert.equal(rf.generation(store), 2)
assert.deepEqual(scores(await ws.recall(query, opts)), scores(baseline))
await viaAdapters(2)
assert.deepEqual(
  rf.history(store).map((v) => v.number),
  [2, 1],
)
await ws.withDb(async () => rf.undo(store, binding, 2, 1))
assert.deepEqual(scores(await ws.recall(query, opts)), scores(positive))
// Corpus or graph drift invalidates a release. Include >300 rows and a
// long tail, so that a real in-scope chunk is absent from the candidate union.
store.exec('BEGIN')
for (let i = 0; i < 340; i++) add('tail' + i, vec(0.09, 0.04, 0, 0, 0.6, 0, 0.7 + i / 1000), [old, other])
store.exec('COMMIT')
const large = await ws.recall(query, opts)
assert.equal(large.diagnostics.fixState, 'stale')
assert.equal(large.diagnostics.fixCandidateId, null)
assert.ok(large.candidateCount <= 300)
const excluded = store.chunks().find((c) => !row(large, c.id))
assert.ok(excluded)
assert.equal(diagnose(large, excluded.id, 1).stage, 'outside-pool')
const fresh = ws.engine.riverFixContext()
const trial = rf.compileRule(store, fresh.binding, fresh.parse, doc)
const replay = await ws.recall(query, { ...opts, probes: [trial] })
assert.equal(row(replay.probes[0], excluded.id), undefined)
assert.equal(replay.probes[0].candidateCount, large.candidateCount)
console.log('large corpus', store.counts().chunks, 'native pool', large.candidateCount)
console.log(
  'fixture',
  JSON.stringify({
    scores: scores(pair),
    positive: scores(positive),
    negative: scores(neg),
    sweep: sweep.map((r) => [r.cases[0].candidate.gate, r.cases[0].candidate.rank, r.eligible]),
    counterLoss: rejected.cases[1].trial.gain,
  }),
)
console.log('PASS RiverFix signed witnesses, same pool, disagreement, counterexamples, release and undo')
releaseAllWorkspaces()
