// Compare sanitized bench-tetris outputs. No DB access or embedding service.
import { readFileSync } from 'node:fs'
import assert from 'node:assert/strict'
const files = process.argv.slice(2)
if (files.length !== 4)
  throw Error('Usage: node scripts/verify-river-v6.mjs old.json off.json legacy.json identityOnly.json')
const modes = ['old', 'off', 'legacy', 'identityOnly']
const runs = files.map((f) => JSON.parse(readFileSync(f, 'utf8')))
const stats = runs[0].stats
const { results: base } = runs[1]
const output = { stats, modes: {} }
for (const [index, { stats: fixture, results: data }] of runs.entries()) {
  assert.deepEqual(fixture, stats, 'corpus drift')
  const mode = modes[index]
  for (const [a, b] of [
    ['codex', 'dsh'],
    ['active', 'dsh-active'],
  ]) {
    assert.equal(data[a].rows.length, 12)
    assert.deepEqual(
      data[a].rows.map((r) => r.hash),
      data[b].rows.map((r) => r.hash),
      mode + ' adapter mismatch',
    )
    assert.ok(data[a].rows.every((r) => r.hash))
  }
  let common = 0,
    shifted = 0,
    max = 0
  const summary = {}
  for (const arm of ['native', 'active', 'dsh-active', 'codex', 'dsh']) {
    const { rows } = data[arm]
    assert.equal(rows.length, 12)
    for (const [i, r] of rows.entries()) {
      const control = base[arm].rows[i]
      assert.equal(!!r.native, !!control.native)
      if (index !== 0)
        assert.deepEqual(r.ids, control.ids, mode + ' seats changed on ' + arm + ' #' + (i + 1))
      if (!r.native) continue
      if (index === 0)
        assert.deepEqual(r.native.scores, control.native.scores, 'default score or order changed')
      const old = new Map(control.native.scores.map(([id, ...s]) => [id, s]))
      for (const [id, ...values] of r.native.scores) {
        if (!old.has(id)) continue
        assert.equal(values.length, 5)
        assert.ok(values.every(Number.isFinite))
        const diff = Math.max(...values.map((s, k) => Math.abs(s - old.get(id)[k])))
        max = Math.max(max, diff)
        ++common
        if (diff > 1e-6) ++shifted
      }
    }
    summary[arm] = {
      full: rows.filter((r) => r.facts.every(Boolean)).length,
      first: rows.filter((r) => r.first).length,
      tokens: rows.reduce((sum, r) => sum + r.tokens, 0),
      missing: rows.flatMap((r, i) => (r.full ? [] : [i + 1])),
    }
  }
  assert.ok(common > 0)
  if (index > 1) assert.ok(shifted > 0, 'graph experiment did not reach scores')
  const q = data.codex.rows[7],
    native = data.active.rows[7].native
  output.modes[mode] = {
    summary,
    common,
    shifted,
    max,
    artifact: native.sig,
    q8: {
      ids: q.ids,
      evicted: q.evicted,
      protected: q.protected,
      route: native.route,
      participation: native.participation,
      deflection: native.deflection,
    },
  }
}
for (const arm of ['codex', 'active']) {
  const old = runs[0].results[arm].rows
  for (const [i, row] of base[arm].rows.entries()) {
    assert.ok(
      old[i].facts.every((fact, k) => !fact || row.facts[k]),
      arm + ' lost a fact on #' + (i + 1),
    )
  }
}
assert.ok(!runs[0].results.codex.rows[7].full && base.codex.rows[7].full)
assert.ok(base.codex.rows[7].protected.includes(270))
assert.equal(new Set(runs.slice(1).map((r) => r.results.active.rows[7].native.sig)).size, 3)
console.log(JSON.stringify(output, null, 2))
