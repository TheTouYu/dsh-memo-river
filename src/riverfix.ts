/** Workspace-local immutable releases. Use only under the workspace DB gate.
 * No new SQLite handles, diary mutations, or inferred permissions to publish. */
import { createHash } from 'node:crypto'
import { resolve } from 'node:path'
import type { KnowledgeStore } from './store.js'

export type Edge = [number, number, number]
export type FixSnapshot = { generation: number; id: string | null; edges: Edge[] }
export type Binding = {
  workspace: string
  modelSig: string
  dimension: number
  artifactSig: string
  revision: string
  scoring: string
}
export type Rule = {
  title: string
  reason?: string
  edges: { source: string; target: string; weight: number; lines: number[] }[]
}
export type ParseRule = (text: string) => string
export type Candidate = { binding: Binding; base: number; document: string; snapshot: FixSnapshot }
type Version = {
  number: number
  at: number
  previous: number
  restored?: number
  candidate: Candidate | null
  validation: string
  trials?: Trial[]
}
type Ticket = { candidate: Candidate; report: Trial[]; expires: number; validation: string; corpusState: string }

const prefix = 'memo:riverfix:v1:'
const head = prefix + 'head'
const ticket = prefix + 'ticket'
export const digest = (x: unknown) => createHash('sha256').update(JSON.stringify(x)).digest('hex')
export const workspaceId = (store: KnowledgeStore) => {
  const path = resolve(store.dbPath)
  return digest(process.platform === 'win32' ? path.toLowerCase() : path)
}
export function revision(store: KnowledgeStore) {
  const row = store.db.prepare("SELECT value FROM kbm_runtime_meta WHERE key='memo_tag_facts'").get()
  return (store.kvGet('memo:corpus-revision') ?? '') + '/' + (row?.value ?? '0')
}
function checkBinding(store: KnowledgeStore, binding: Binding) {
  if (binding.workspace !== workspaceId(store) || binding.revision !== revision(store))
    throw Error('RF_STALE_WORKSPACE')
}
export function generation(store: KnowledgeStore) {
  const n = Number(store.kvGet(head) ?? 0)
  if (!Number.isSafeInteger(n) || n < 0) throw Error('RF_INVALID_HEAD')
  return n
}
function version(store: KnowledgeStore, n: number): Version {
  const value = store.kvGet(prefix + n)
  let row
  try {
    row = JSON.parse(value ?? 'null')
  } catch {
    throw Error('RF_INVALID_VERSION')
  }
  if (!row?.data || row.number !== n || digest(row.data) !== row.checksum || row.data.number !== n)
    throw Error('RF_INVALID_VERSION')
  return row.data
}
export function history(store: KnowledgeStore) {
  const rows = []
  for (let n = generation(store); n > 0; n--) rows.push(version(store, n))
  return rows
}

/** A new binding never inherits edges from a different graph or bucket. */
export function pin(store: KnowledgeStore, binding: Binding) {
  const n = generation(store)
  const empty: FixSnapshot = { generation: n, id: null, edges: [] }
  if (!n) return { snapshot: empty, state: 'empty' }
  const candidate = version(store, n).candidate
  if (!candidate) return { snapshot: empty, state: 'revoked' }
  if (digest(candidate.binding) !== digest(binding) || revision(store) !== binding.revision)
    return { snapshot: empty, state: 'stale' }
  return { snapshot: { ...candidate.snapshot, generation: n }, state: 'active' }
}

/** Damage to the optional correction layer must not hide the original recall.
 * Experiments and the operator interface always use strict pinning. */
export function pinForRead(store: KnowledgeStore, binding: Binding) {
  try {
    return pin(store, binding)
  } catch (err) {
    if (!(err instanceof Error) || !['RF_INVALID_VERSION', 'RF_INVALID_HEAD'].includes(err.message)) throw err
    return { snapshot: { generation: 0, id: null, edges: [] } as FixSnapshot, state: 'invalid' }
  }
}

/** A document describes the full proposed release, not changes to live edges. */
export function compileRule(
  store: KnowledgeStore,
  binding: Binding,
  parse: ParseRule,
  document: string,
): Candidate {
  checkBinding(store, binding)
  const rule: Rule = JSON.parse(parse(document))
  const tags = new Map(store.tags().map((t) => [t.name, t]))
  const endpoint = (name: string) => {
    const tag = tags.get(name)
    if (
      !tag ||
      tag.id <= 0 ||
      tag.vector?.length !== binding.dimension ||
      !tag.vector.every(Number.isFinite) ||
      !tag.vector.some((x) => x !== 0)
    )
      throw Error('RF_INVALID_ENDPOINT ' + name)
    return tag.id
  }
  const edges: Edge[] = rule.edges
    .filter((e) => e.weight !== 0)
    .map((e) => [endpoint(e.source), endpoint(e.target), e.weight])
  const base = generation(store)
  const id = digest({ binding, base, document, edges })
  return { binding, base, document, snapshot: { generation: base + 1, id, edges } }
}

export function assertCandidate(store: KnowledgeStore, binding: Binding, candidate: Candidate) {
  checkBinding(store, binding)
  const { base, document, snapshot } = candidate
  if (
    base !== generation(store) ||
    snapshot.generation !== base + 1 ||
    digest(candidate.binding) !== digest(binding) ||
    snapshot.id !== digest({ binding, base, document, edges: snapshot.edges })
  )
    throw Error('RF_STALE_CANDIDATE')
}

function transaction<T>(store: KnowledgeStore, fn: () => T): T {
  store.db.exec('BEGIN IMMEDIATE')
  try {
    const result = fn()
    store.db.exec('COMMIT')
    return result
  } catch (err) {
    store.db.exec('ROLLBACK')
    throw err
  }
}

function publish(
  store: KnowledgeStore,
  candidate: Candidate | null,
  validation: string,
  restored?: number,
  trials?: Trial[],
) {
  const previous = generation(store)
  const number = previous + 1
  const data: Version = { number, previous, at: Date.now(), candidate, validation, restored, trials }
  store.db
    .prepare('INSERT INTO kv_store(key,value) VALUES (?,?)')
    .run(prefix + number, JSON.stringify({ number, data, checksum: digest(data) }))
  store.kvSet(head, String(number))
  store.db.prepare('DELETE FROM kv_store WHERE key=?').run(ticket)
  return data
}

export type Trial = {
  queryHash: string
  controlId: string
  kind: 'positive' | 'counter'
  expected: number
  before: number
  after: number
  gain: number
  witnessed: boolean
  valid: boolean
}
export function validate(trials: Trial[]) {
  const unique = new Set(trials.map((t) => t.queryHash))
  const rr = (r: number) => (r === 0 ? 0 : 1 / r)
  return (
    unique.size === trials.length &&
    trials.every(
      (t) =>
        t.valid &&
        t.controlId &&
        Number.isSafeInteger(t.expected) &&
        t.expected > 0 &&
        [t.before, t.after].every((r) => Number.isSafeInteger(r) && r >= 0) &&
        t.gain === rr(t.after) - rr(t.before) &&
        t.gain >= 0,
    ) &&
    trials.some((t) => t.kind === 'positive' && t.gain > 0 && t.witnessed) &&
    trials.some((t) => t.kind === 'counter' && t.before > 0)
  )
}

// Only completed, independently labelled searches can mint a single-use ticket.
// Neither a judge's score nor a positive shift in a hidden raw score suffices.
export function stage(store: KnowledgeStore, binding: Binding, candidate: Candidate, trials: Trial[]) {
  return transaction(store, () => {
    assertCandidate(store, binding, candidate)
    store.db.prepare('DELETE FROM kv_store WHERE key=?').run(ticket)
    if (!validate(trials)) return null
    const expires = Date.now() + 15 * 60_000
    const corpusState = digest([...store.supersessions()])
    const validation = digest({ candidate, report: trials, expires, corpusState })
    store.kvSet(ticket, JSON.stringify({ candidate, report: trials, expires, validation, corpusState }))
    return validation
  })
}

export function apply(store: KnowledgeStore, binding: Binding, parse: ParseRule, confirmation: string) {
  return transaction(store, () => {
    const pending: Ticket | null = JSON.parse(store.kvGet(ticket) ?? 'null')
    if (!pending || !confirmation || confirmation !== pending.validation) throw Error('RF_CONFIRMATION_REQUIRED')
    const { candidate, report, expires, validation, corpusState } = pending
    if (
      !Number.isFinite(expires) ||
      expires <= Date.now() ||
      digest({ candidate, report, expires, corpusState }) !== validation ||
      corpusState !== digest([...store.supersessions()]) ||
      !Array.isArray(report) ||
      !validate(report)
    )
      throw Error('RF_INVALID_TICKET')
    assertCandidate(store, binding, candidate)
    if (digest(compileRule(store, binding, parse, candidate.document)) !== digest(candidate))
      throw Error('RF_MANIFEST_CHANGED')
    return publish(store, candidate, validation, undefined, report)
  })
}

/** Undo is a forward-only generation, so a stale publisher cannot win an ABA race. */
export function undo(store: KnowledgeStore, binding: Binding, expected: number, restore = expected - 1) {
  return transaction(store, () => {
    checkBinding(store, binding)
    if (generation(store) !== expected || !Number.isSafeInteger(restore) || restore < 0 || restore >= expected)
      throw Error('RF_STALE_UNDO')
    const candidate = restore ? version(store, restore).candidate : null
    if (candidate && digest(candidate.binding) !== digest(binding)) throw Error('RF_INCOMPATIBLE_RESTORE')
    return publish(store, candidate, 'undo', restore)
  })
}
