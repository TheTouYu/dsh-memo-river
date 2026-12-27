// Private corpus required. Only copies go under a fresh DSH_HOME, no source database handles.
import { createHash } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { existsSync, readFileSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { pathToFileURL, fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'
import assert from 'node:assert/strict'
import { safeRm } from './safe-rm.mjs'

const [source, output, build = fileURLToPath(new URL('..', import.meta.url))] = process.argv.slice(2)
if (!source || !output) throw Error('node scripts/bench-tetris.mjs <snapshot directory> <new.json> [build root]')
// The parent removes isolated copies after native WAL handles have closed.
if (!process.env.MEMO_TETRIS_CHILD) {
  const dir = mkdtempSync(join(tmpdir(), 'memo-tetris-'))
  try {
    const child = spawnSync(process.execPath, process.argv.slice(1), {
      stdio:'inherit', windowsHide:true, env: {...process.env, MEMO_TETRIS_CHILD:dir},
    })
    if (child.error) throw child.error
    process.exitCode = child.status ?? 1
  } finally { safeRm(dir) }
  process.exit(process.exitCode)
}
const root = mkdtempSync(join(process.env.MEMO_TETRIS_CHILD, 'run-'))
// Compare relative age and exposure on the same day, with elapsed time still advancing.
const now = Date.now.bind(Date)
const offset = Date.parse('2026-12-18T00:00:00+08:00') - now()
Date.now = () => now() + offset
process.env.DSH_HOME = join(root, 'home')
process.env.MEMO_CODEX_HOME = join(root, 'codex')
process.env.MEMO_NATIVE_KERNEL = 'reimpl'
const load = path => import(pathToFileURL(resolve(build, path)).href)
const { workspacePaths, estimateTokens } = await load('lib/runtime.js')
const { CodexRuntime } = await load('codex-adapter/runtime.mjs')
const { messageText } = await load('lib/injector.js')
const { BLOCK_OPEN, BLOCK_CLOSE } = await load('lib/render.js')
const { getEncoding } = createRequire(resolve(process.env.TOKENIZER_ROOT || '.', 'package.json'))('js-tiktoken')
const enc = getEncoding('o200k_base')
const questions = JSON.parse(readFileSync(new URL('tetris-12.json', import.meta.url)))
const sha = b => createHash('sha256').update(b).digest('hex')
const file = 'knowledge_base.sqlite'
const snapshot = new Map()
for (const name of [file, file + '-wal']) {
  if (existsSync(join(source, name))) snapshot.set(name, readFileSync(join(source, name)))
}
for (const [name, bytes] of snapshot) assert.equal(sha(readFileSync(join(source, name))), sha(bytes), 'unstable snapshot')
const results = {}
const stats = {}
const armList = (process.env.ARMS || 'knn,active,codex,dsh').split(',')
for (const arm of armList) {
  const cwd = join(root, arm, 'tetris')
  mkdirSync(cwd, { recursive: true })
  const paths = workspacePaths(cwd)
  mkdirSync(paths.root, { recursive: true })
  for (const [name, bytes] of snapshot) writeFileSync(join(paths.root, name), bytes, {flag:'wx'})
  const db = new DatabaseSync(paths.dbPath)
  assert.equal(db.prepare('pragma integrity_check').get().integrity_check, 'ok')
  // D275 is the evaluation diary, recorded after the original experiment.
  db.exec('BEGIN; DELETE FROM file_tags WHERE file_id>274; DELETE FROM chunks WHERE file_id>274; DELETE FROM files WHERE id>274; DELETE FROM tags WHERE NOT EXISTS(SELECT 1 FROM file_tags WHERE tag_id=tags.id); DELETE FROM kv_store WHERE key LIKE ' + "'memo_river.%'; COMMIT")
  const docs = db.prepare('SELECT id, file_id,content,vector FROM chunks ORDER BY id').all()
  assert.equal(docs.length, 230)
  assert.equal(new Set(docs.map(x=>x.file_id)).size,230)
  const digest = createHash('sha256')
  for (const row of docs) {
    assert.equal(row.vector?.length,4096)
    digest.update(String(row.id)).update(row.content).update(row.vector)
  }
  for (const row of db.prepare('SELECT file_id,position,name,vector FROM file_tags JOIN tags ON tag_id=tags.id ORDER BY file_id,position').all()) {
    assert.equal(row.vector?.length,4096)
    digest.update([row.file_id,row.position,row.name].join('|')).update(row.vector)
  }
  stats.sha256 = digest.digest('hex')
  assert.equal(stats.sha256,'87482c40e206ea8d62fdb3ff8aec9b8da9ed4e4afeee830c4c7599ce4c38485b','fixture drift')
  stats.tags = db.prepare('SELECT count(*) AS n FROM tags').get().n
  stats.long = docs.filter(d=>d.content.length>800).length
  db.close()
  const runtime = new CodexRuntime({
    projectBuckets:{}, stateRoot:join(root,arm,'state'),
    config:{native:{kernel:'reimpl',vcpRoot:resolve(process.env.MEMO_BENCH_CONFIG_ROOT || build)}, maintenance:{enabled:false},
      embed:{apiUrl:'http://127.0.0.1:8091',apiKey:'local',model:'Qwen3-Embedding-0.6B',dimension:1024,fallbackApiUrl:''},
      inject:{hybridEvidence:arm !== 'native',k:3,tokenBudget:3500,gate:true,mode:'topology_v3',gateOnCurrentMessage:true,embedTimeoutMs:15000}},
  })
  const ws = runtime.workspace(cwd)
  if (arm.startsWith('dsh')) {
    // DSH already resolved the project. Do not measure the Codex Git resolver twice.
    runtime.workspace = () => ws
  }
  const recall = ws.recall.bind(ws)
  let last, native
  const rerank = ws.engine.rerankTopologyV3.bind(ws.engine)
  ws.engine.rerankTopologyV3 = async (...args) => {
    const out = await rerank(...args)
    const p = out.parameters
    native = {scores:out.results.map(r=>[r.chunkId,r.baseScore,r.pathBonus,r.graphBonus,r.scoreClipping,r.score]),
      route:p.selectedChartSourceTargetOmegaAngle, participation:p.selectedChartParticipation,
      deflection:p.selectedChartDeflectionRad, sig:out.artifactSig, generation:out.fixGeneration,
      eligible:p.wormholeEligibleRoutes, calibration:p.queryCalibration}
    return out
  }
  ws.recall = async (...args) => (last = await recall(...args))
  const call = async (name,args={}) => (await runtime.dispatch('tools/call',{name,arguments:{cwd,sessionId:'check',...args}},'check')).content.map(c=>c.text).join('\n')
  const check = await call('memo_selfcheck')
  const maxPairCos = check.match(/maxPairCos=([^ ]+)/)?.[1]
  await call('memo_recall',{query:'初始化索引',k:1})
  const rows = []
  for (const {query, evidence} of questions) {
    const id = arm + rows.length
    last = null
    native = null
    const start = performance.now()
    let text
    if (arm === 'codex') {
      const r = await runtime.dispatch('hook',{cwd,session_id:id,hook_event_name:'UserPromptSubmit',prompt:query,turn_id:id})
      text = r.hookSpecificOutput.additionalContext
    } else if (arm === 'dsh') {
      const messages = [{role:'user',content:query,source:{kind:'user'}}]
      const r = await runtime.inject({agent:{session:{id,header:{cwd},deriveMessages:()=>[]}},turn:1,step:1,messages},
        async()=>({kind:'enter',messages}))
      text = r.messages.slice(1).map(messageText).join('\n')
    } else if (arm === 'dsh-active') {
      text = await runtime.tools.get('memo_recall').execute({query,k:3,truncate:false},
        {agent:{session:{id,header:{cwd},deriveMessages:()=>[]}}})
    } else {
      text = await call('memo_recall',{query,k:3,truncate:arm==='preview',rerank:arm!=='knn'})
    }
    if (process.env.RANKS && last) {
      const targets = process.env.RANKS.split(',').map(Number)
      console.log(id, last.candidates.flatMap((r,i) => i < 3 || targets.includes(r.id)
        ? [[r.id, i+1, r.knnScore.toFixed(3), r.rawScore.toFixed(3),r.score.toFixed(3),r.freshness?.toFixed(3),
            r.evidence?.bm25.toFixed(2),[...(r.evidence?.terms.keys() || [])].join('/')].join(' ')] : []).join(' | '))
    }
    const ms = Math.round(performance.now()-start)
    if (!last || (last.fallbackReason && last.fallbackReason!=='gate-below-threshold')) throw Error(last?.fallbackReason || text.slice(0,120))
    if (['codex','dsh'].includes(arm)) text = text.includes(BLOCK_OPEN) ? text.slice(text.indexOf(BLOCK_OPEN), text.indexOf(BLOCK_CLOSE)+BLOCK_CLOSE.length) : ''
    const hits = [...text.matchAll(/^(?:· )?D(\d+)「/gm)]
    const ids = hits.slice(0,3).map(m=>Number(m[1]))
    const covers = n => {
      const visible = hits.length ? text.slice(hits[0].index,hits[n]?.index).split(/未注入|· 诊断/)[0] : ''
      return evidence.map(pattern=>new RegExp(pattern,'iu').test(visible))
    }
    const facts = covers(3)
    rows.push({ids, facts, first:covers(1).every(Boolean), full:facts.every(Boolean), native,
      protected:last.diagnostics.floorProtected,
      pulled:last.selected.filter(r=>r.floorPulled).map(r=>r.id),
      evicted:last.dropped.filter(r=>r.reason==='recency-floor-evicted').map(r=>r.id),
      ms, tokens:enc.encode(text,[],[]).length, estimate:estimateTokens(text), omega:last.omega,
      knn:last.gate.retrievalMaxKnn, suppressed:last.selected.filter(c=>c.rewardSuppressed).length,
      targetRank:ids.indexOf(274)+1, rawRank:last.candidates.findIndex(c=>c.id===274)+1, fallback:last.fallbackReason,
      hash:sha(text.replace(/耗时=\d+ms/g, "耗时=*ms")), algorithm:last.diagnostics.algorithm, calibration:last.diagnostics.calibration})
  }
  const pct = (k,p) => rows.map(r=>r[k]).sort((a,b)=>a-b)[Math.ceil(p*rows.length)-1]
  results[arm] = {maxPairCos,rows, summary:{first:rows.filter(r=>r.first).length, full:rows.filter(r=>r.full).length,
    partial:rows.filter(r=>!r.full&&r.facts.some(Boolean)).length, ms:[pct('ms',.5),pct('ms',.9)],
    tokens:[pct('tokens',.5),pct('tokens',.9)], sum:rows.reduce((s,r)=>s+r.tokens,0),omega:[pct('omega',.5),pct('omega',.9)]}}
  console.log(arm,maxPairCos,results[arm].summary,rows.map(r=>r.ids.join('/')).join(' '))
}
console.log(stats)
writeFileSync(output,JSON.stringify({stats,results},null,2)+'\n',{flag:'wx'})
safeRm(root)
