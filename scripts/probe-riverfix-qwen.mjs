// Independent authored product notes. Only the loopback Qwen endpoint is used.
// Intentionally check final seats separately from movement in native scores.
import { ISOLATED_ROOT as isolated } from './isolated-env.mjs'
import assert from 'node:assert/strict'
import { Config } from '../lib/config.js'
import { acquireWorkspace, releaseAllWorkspaces } from '../lib/workspace.js'
import { experiment } from '../lib/riverfix-lab.js'
import { mkdtempSync } from 'node:fs'
import { join } from 'node:path'
const config = Config({
  native: { kernel: 'reimpl', vcpRoot: isolated },
  embed: {
    apiUrl: 'http://127.0.0.1:8091',
    apiKey: 'local',
    dimension: 1024,
    model: 'Qwen3-Embedding-0.6B',
    fallbackApiUrl: '',
  },
})
const cwd = mkdtempSync(join(isolated, 'qwen-rf-'))
const ws = acquireWorkspace(cwd, config)
const docs = [
  ['手机维修登记，红米 K70 的屏幕和电池都换好了。', '红米K70', '屏幕维修'],
  ['小米集团的年度财报，主要业务包括手机和智能家居。', '小米集团', '财报'],
  ['小米电视的色彩校正方式。', '小米电视', '色彩'],
  ['智能家居品牌索引和类目映射。', '小米', '小米手机'],
  ['苹果手机进水关机后，先备份手机相册。', '苹果手机', '备份'],
  ['红米手机保修单，设备型号是 Redmi Note 12。', 'Redmi Note 12', '保修单'],
  ['苹果平板电脑系统升级。', '苹果', 'iPad'],
  ['小米笔记本电脑，充电接口故障维修。', '小米笔记本', '充电接口'],
  ['小米粥用什么锅煮。', '小米粥', '早餐'],
  ['iPhone 15 Pro 手机更换原装屏幕后要校正颜色。', 'iPhone 15 Pro', '色彩'],
  ['苹果公司手机业务的全球利润和出货量。', '财报', '苹果公司'],
  ['单反相机镜头清洁方法。', '镜头', '相机'],
  ['iPhone 手机的电池保养记录。', '手机电池', '保养'],
  ['iPhone 13 手机壳。', '手机配件', '手机壳'],
  ['Redmi 小米旗下的手机。', 'Redmi', '手机'],
]
const tags = [...new Set(docs.flatMap((d) => d.slice(1)))]
const vectors = await ws.embed.embed([...tags, ...docs.map((d) => d[0])])
const ids = tags.map((t, i) => ws.store.upsertTag(t, vectors[i]))
docs.forEach(([content, ...names], i) =>
  ws.store.writeDiary({
    path: i + '.md',
    diaryName: 'product',
    checksum: 'c' + i,
    mtime: 1,
    size: content.length,
    content,
    chunkVector: vectors[tags.length + i],
    tagIds: names.map((t) => ids[tags.indexOf(t)]),
  }),
)
try {
  const phone = { query: '苹果手机', k: 3, kind: 'positive', expected: 14 }
  const tablet = { query: '苹果平板', k: 3, kind: 'counter', expected: 7 }
  const docsFor = (weights) => weights.map((w) => 'Title: accessory\nLink: 手机壳 → 苹果手机 [' + w + ']')
  const [off, small, full] = await experiment(ws, docsFor([0, 0.2, 1]), [phone, tablet])
  const [phoneResult, tabletResult] = small.cases
  assert.equal(off.eligible, false)
  assert.equal(small.eligible, true)
  assert.deepEqual(phoneResult.baseline.ids, [5, 10, 7])
  assert.deepEqual(phoneResult.candidate.ids, [5, 10, 14])
  assert.deepEqual(tabletResult.baseline.ids, tabletResult.candidate.ids)
  assert.equal(tabletResult.trial.before, 1)
  assert.equal(full.cases[0].trial.after, 1)
  assert.equal(full.cases[0].trial.controlId, phoneResult.trial.controlId)
  // Removing the tablet alone can admit a wrong brand. No reward for movement.
  const [negative] = await experiment(ws, ['Title: tablet\nLink: iPad → 苹果手机 [-1]'], [phone, tablet])
  assert.equal(negative.eligible, false)
  assert.equal(negative.cases[0].trial.witnessed, true)
  assert.equal(negative.cases[0].trial.gain, 0)
  const [blocked] = await experiment(
    ws,
    ['Title: device\nLink: 红米K70 → 小米手机 [1]'],
    [{ ...phone, query: '小米手机', expected: 1 }, tablet],
  )
  const redmi = blocked.cases[0]
  assert.ok(redmi.candidate.score > redmi.baseline.score)
  assert.deepEqual(redmi.baseline.ids, redmi.candidate.ids)
  assert.equal(redmi.why.blocker, 'reward-suppressed')
  assert.equal(blocked.eligible, false)
  console.log(
    'PASS Qwen3-Embedding-0.6B',
    JSON.stringify({ phoneResult, tabletResult, wrongBrand: negative.cases[0].candidate.ids, redmi }),
  )
} finally {
  releaseAllWorkspaces()
}
