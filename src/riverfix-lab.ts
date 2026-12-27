/** Offline ranking comparisons. A supplied judge ranking is a lead, never a label. */
import { cosine } from './embed.js'
import { filterWeakSignal, recallOptions } from './injector.js'
import type { RecallOutcome } from './recall.js'
import type { WorkspaceRuntime } from './workspace.js'
import { compileRule, digest, pin, stage, validate, type Candidate, type Trial } from './riverfix.js'

export type Judgement = { id: number; score: number }
export type Search = { query: string; k: number; passive?: boolean }
export type Example = Search & { expected: number; kind: 'positive' | 'counter' }
type Trace = {
  genusGate: number | null
  differentiaScore: number | null
  linkAxes?: number[][]
  linkTagIds?: number[]
  fixWitnesses?: [number, { sourceId: number; targetId: number }][]
  fixCounter?: { sourceId: number; targetId: number; protected: boolean }
}
type Row = { chunkId: number; rank: number; score: number; topologyV3: Trace }
type Calibration = {
  exactFocusId: number | null
  supersededIds: number[]
  differentiaConfidence: number
  differentiaMixingCap: number
}
const rows = (o: RecallOutcome) => (o.diagnostics.nativeScores ?? []) as Row[]
const calibration = (o: RecallOutcome) => o.diagnostics.calibration as Calibration | undefined
const queryHash = (s: string) =>
  digest(
    s
      .normalize('NFKC')
      .toLowerCase()
      .replace(/[\s\p{P}]/gu, ''),
  )
const check = (s: Search) => {
  if (
    typeof s.query !== 'string' ||
    !s.query.trim() ||
    s.query.length > 8192 ||
    !Number.isSafeInteger(s.k) ||
    s.k < 1 ||
    s.k > 100
  )
    throw Error('RF_INVALID_SEARCH')
}

export async function context(ws: WorkspaceRuntime) {
  if (!(await ws.ensureLoaded())) throw Error('RF_NATIVE_UNAVAILABLE')
  await ws.engine.ensureArtifact()
  return ws.engine.riverFixContext()
}

async function search(ws: WorkspaceRuntime, s: Search, probes: Candidate[] = []) {
  check(s)
  const url = new URL(ws.resolved.apiUrl)
  if (
    !['http:', 'https:'].includes(url.protocol) ||
    !['127.0.0.1', '[::1]', 'localhost'].includes(url.hostname) ||
    ws.resolved.fallback
  )
    throw Error('RF_LOCAL_EMBED_REQUIRED')
  const id = 'rf-' + queryHash(s.query)
  const opts = recallOptions(ws.config, id, s.query)
  if (!['topology_v3', 'rivermemo'].includes(opts.mode)) throw Error('RF_TOPOLOGY_REQUIRED')
  return ws.recall(s.query, {
    ...(s.passive
      ? opts
      : {
          mode: opts.mode,
          hybridEvidence: opts.hybridEvidence,
          dynamicK: 1,
          tokenBudget: opts.tokenBudget,
          gate: false,
          gateThreshold: opts.gateThreshold,
          minKnnForReward: opts.minKnnForReward,
          queryId: id,
        }),
    k: s.k,
    trace: 'pool',
    probes,
  })
}

function visible(ws: WorkspaceRuntime, o: RecallOutcome, s: Search) {
  // A fresh single-bucket session. Exclude obsolete evidence from credit even
  // in historical active search, which deliberately displays it with a warning.
  const live = o.selected.filter((c) => c.supersededBy === undefined)
  return (s.passive && ws.config.inject.weakSignalFloorSuppress ? filterWeakSignal(live).kept : live)
    .slice(0, s.k)
    .map((c) => c.id)
}

export function diagnose(o: RecallOutcome, id: number, k: number) {
  if (o.fallbackReason === 'gate-below-threshold' || !o.gate.passed)
    return {
      stage: o.fallbackReason === 'gate-below-threshold' ? 'gate-rejected' : 'unavailable',
      reason: o.fallbackReason,
      learnable: false,
    }
  const row = rows(o).find((r) => r.chunkId === id)
  if (!row) return { stage: 'outside-pool', learnable: false }
  const host = o.candidates.find((r) => r.id === id)
  if (!host) return { stage: 'outside-scope', learnable: false }
  const trace = row.topologyV3
  const cal = calibration(o)
  const reason =
    host.supersededBy !== undefined
      ? 'superseded'
      : o.dropped.find((d) => d.id === id && d.reason !== 'truncated-to-first-sentence')?.reason
  const selected = o.selected.slice(0, k).some((s) => s.id === id)
  const stage =
    reason === 'superseded'
      ? 'obsolete'
      : selected
        ? 'selected'
        : row.rank <= k || (reason && reason !== 'k-limit')
          ? 'host-dropped'
          : 'low-rank'
  const blocker = host.rewardSuppressed
    ? 'reward-suppressed'
    : !cal?.supersededIds.length || trace?.linkAxes?.length !== cal.supersededIds.length
      ? 'no-parent'
      : !cal.differentiaConfidence || !cal.differentiaMixingCap || !(Number(trace.differentiaScore) > 0)
        ? 'no-differentia'
        : trace.genusGate == null || trace.genusGate >= 1
          ? 'saturated'
          : null
  return {
    stage,
    reason,
    blocker,
    nativeRank: row.rank,
    nativeScore: row.score,
    hostRank: o.candidates.indexOf(host) + 1,
    hostScore: host.score,
    gate: trace.genusGate,
    learnable: stage === 'low-rank' && !blocker,
  }
}

/** Local exact KNN replaces upstream ANN. Union coverage and uniqueness are
 * file-level, while the measured miss and score are chunk-level. */
export async function discover(ws: WorkspaceRuntime, s: Search, judge: Judgement[], source: string) {
  return ws.withDb(async () => {
    if (!source?.trim() || !Array.isArray(judge)) throw Error('RF_JUDGE_SOURCE_REQUIRED')
    const o = await search(ws, s)
    const owners = ws.store.chunkOwners()
    const file = (id: number) => owners.get(id)?.fileId
    const covered = new Set(
      [
        ...((o.diagnostics.knnOrder as number[]) ?? []).slice(0, s.k),
        ...rows(o)
          .slice(0, s.k)
          .map((r) => r.chunkId),
      ].map(file),
    )
    const tags = ws.store.tags()
    const frequency = new Map(ws.store.tagFrequency().map((t) => [t.id, t.count]))
    const seeds = (o.diagnostics.parameters as { positiveZeroHopIds?: number[] })?.positiveZeroHopIds ?? []
    const { binding } = await context(ws)
    const live = pin(ws.store, binding).snapshot
    const misses = []
    for (const { id, score } of judge.slice(0, s.k)) {
      const fid = file(id)
      if (!fid || !Number.isFinite(score) || score <= 0 || covered.has(fid)) continue
      covered.add(fid)
      const why = diagnose(o, id, s.k)
      const trace = rows(o).find((r) => r.chunkId === id)?.topologyV3
      const links = []
      if (why.learnable && trace) {
        const safe = (name: string) =>
          name.trim() === name && [...name].length <= 128 && !/[\p{Cc}[\]→↔≡←<>\uFEFF\u200B]/u.test(name)
        for (const a of tags.filter((t) => trace.linkTagIds?.includes(t.id) && frequency.get(t.id) === 1)) {
          for (const b of tags.filter((t) => seeds.includes(t.id) && t.id !== a.id)) {
            if (
              !safe(a.name) ||
              !safe(b.name) ||
              !a.vector ||
              !b.vector ||
              live.edges.some(([x, y]) => x === a.id && y === b.id)
            )
              continue
            const axes = trace.linkAxes!.map(([parent, raw, current]) => {
              const v = tags.find((t) => t.id === parent)?.vector
              return { parent, raw, current, endpoint: v ? cosine(v, b.vector!) : null }
            })
            if (!axes.some((x) => x.endpoint !== null && x.endpoint > x.current)) continue
            links.push({
              source: a.name,
              target: b.name,
              cosine: cosine(a.vector, b.vector),
              axes,
              line: 'Link: ' + a.name + ' → ' + b.name + ' [1]',
            })
          }
        }
      }
      misses.push({ id, fileId: fid, score, why, links: links.sort((a, b) => b.cosine - a.cosine) })
    }
    return {
      source,
      reference: 'local-exact-knn + native',
      metric: 'local-cosine',
      controlId: o.diagnostics.controlId,
      generation: live.generation,
      misses,
    }
  })
}

function witnessKeys(o: RecallOutcome, other: RecallOutcome) {
  const keys = new Set<string>()
  const scores = new Map(rows(other).map((r) => [r.chunkId, r.score]))
  for (const { chunkId, score, topologyV3: t } of rows(o)) {
    if (Math.abs(score - (scores.get(chunkId) ?? score)) <= 1e-9) continue
    for (const [, w] of t.fixWitnesses ?? []) keys.add(w.sourceId + '/' + w.targetId)
    if (t.fixCounter && !t.fixCounter.protected) keys.add(t.fixCounter.sourceId + '/' + t.fixCounter.targetId)
  }
  return keys
}

function measure(ws: WorkspaceRuntime, ex: Example, a: RecallOutcome, b: RecallOutcome | undefined) {
  const before = visible(ws, a, ex),
    after = b ? visible(ws, b, ex) : []
  const x = before.indexOf(ex.expected) + 1,
    y = after.indexOf(ex.expected) + 1
  const hit = (rank: number) => (rank ? 1 / rank : 0)
  const found = (o: RecallOutcome) => rows(o).find((r) => r.chunkId === ex.expected)
  const score = (o: RecallOutcome) => {
    const r = found(o)
    return {
      rank: r?.rank,
      score: r?.score,
      gate: r?.topologyV3.genusGate,
      ids: visible(ws, o, ex),
      fixGeneration: o.diagnostics.fixGeneration,
      fixCandidateId: o.diagnostics.fixCandidateId,
    }
  }
  const witnessed = !!b && !!(witnessKeys(a, b).size || witnessKeys(b, a).size)
  const trial: Trial = {
    queryHash: queryHash(ex.query),
    controlId: String(a.diagnostics.controlId ?? ''),
    kind: ex.kind,
    expected: ex.expected,
    before: x,
    after: y,
    gain: hit(y) - hit(x),
    witnessed,
    valid:
      !!b &&
      !!found(a) &&
      !!found(b) &&
      !!a.diagnostics.controlId &&
      a.diagnostics.controlId === b.diagnostics.controlId &&
      !a.fallbackReason &&
      !b.fallbackReason &&
      (ex.kind === 'positive' || (ex.kind === 'counter' && x > 0)),
  }
  return { trial, why: diagnose(a, ex.expected, ex.k), baseline: score(a), candidate: b ? score(b) : null }
}

/** All weights in a sweep share one Rust observation per example. A sweep
 * cannot issue a publication ticket. A separate labelled probe is required. */
export async function experiment(ws: WorkspaceRuntime, documents: string[], examples: Example[], issue = false) {
  if (
    !documents.length ||
    documents.length > 8 ||
    !examples.length ||
    examples.length > 64 ||
    (issue && documents.length !== 1)
  )
    throw Error('RF_EXPERIMENT_LIMIT')
  return ws.withDb(async () => {
    const { binding, parse } = await context(ws)
    const live = pin(ws.store, binding).snapshot
    const drafts = documents.map((doc) => compileRule(ws.store, binding, parse, doc))
    const seen = drafts.map(() => new Set<string>())
    const cases = drafts.map(() => [] as ReturnType<typeof measure>[])
    for (const ex of examples) {
      if (!Number.isSafeInteger(ex.expected) || ex.expected <= 0 || !['positive', 'counter'].includes(ex.kind))
        throw Error('RF_INVALID_LABEL')
      const base = await search(ws, ex, drafts)
      drafts.forEach((_, i) => {
        const probe = base.probes?.[i]
        cases[i].push(measure(ws, ex, base, probe))
        if (probe) {
          for (const key of witnessKeys(probe, base)) seen[i].add(key)
          // A removal must have been active on the published side.
          for (const key of witnessKeys(base, probe))
            if (!drafts[i].snapshot.edges.some(([a, b]) => a + '/' + b === key)) seen[i].add(key)
        }
      })
    }
    return drafts.map((candidate, i) => {
      const trials = cases[i].map((r) => r.trial)
      const changed = [...live.edges, ...candidate.snapshot.edges].filter(
        ([a, b, w]) =>
          ![live.edges, candidate.snapshot.edges].every((edges) =>
            edges.some(([x, y, z]) => x === a && y === b && z === w),
          ),
      )
      const untested = changed.filter(([a, b]) => !seen[i].has(a + '/' + b))
      const eligible = !!changed.length && !untested.length && validate(trials)
      const ticket = issue ? stage(ws.store, binding, candidate, eligible ? trials : []) : null
      return {
        id: candidate.snapshot.id,
        base: candidate.base,
        cases: cases[i],
        untested,
        eligible,
        reciprocalRankGain: trials.reduce((sum, t) => sum + t.gain, 0) / trials.length,
        ticket,
      }
    })
  })
}
