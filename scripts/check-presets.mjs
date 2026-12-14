// Desktop: $env:ELECTRON_RUN_AS_NODE='1'; & $env:DSH_NODE_EXECUTABLE scripts/check-presets.mjs
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const install = process.env.DSH_INSTALL_DIR
assert(install, 'Run from DSH with DSH_INSTALL_DIR set')
const host = createRequire(join(install, 'package.json'))
const { loadOverlayPatches, composeEntries } = host('@deepseek-ai/dsh-app-boot')
const factory = join(dirname(host.resolve('@deepseek-ai/dsh-web-app/package.json')), 'presets')
const bundle = fileURLToPath(new URL('../bundle/', import.meta.url))
function plugins(path, id) {
  const rows = composeEntries([loadOverlayPatches('dsh', path)])
  const row = rows.find(entry => entry.id === `preset-${id}`)
  assert.equal(row?.config.id, id)
  return row.config.plugins
}
for (const [base, id, dir] of [['standard', 'memo-river', bundle], ['ptc', 'memo-river-ops', join(bundle, 'ops-preset')]]) {
  const actual = plugins(join(dir, 'cordis.patch.yml'), id)
  const expected = plugins(join(factory, `${base}.patch.yml`), base)
  const memo = actual.find(row => row.id === 'memo-river')
  assert.equal(memo?.config[0].name, '@dsh-external/dsh-memo-river')
  const ops = actual.find(row => row.id === 'ops-integration')
  if (base === 'ptc') {
    assert.equal(ops?.name, 'dsh-ops/integration')
    assert.equal(ops.config.preset, id)
    assert.equal(ops.config.profile, 'ptc')
  } else assert.equal(ops, undefined)
  assert.deepEqual(actual.filter(row => row !== memo && row !== ops), expected)
  console.log(`${id} matches ${base} (${expected.length} rows)`)
}
