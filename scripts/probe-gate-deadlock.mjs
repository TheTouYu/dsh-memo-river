#!/usr/bin/env node
/**
 * probe-gate-deadlock.mjs — 工作区串行闸 × 引擎单飞 promise 的死锁复现器（2026-12-07）
 *
 * 触发形状（生产事故）：
 *   1) 后台写入重建 B 在工作区闸外调用 engine.ensureArtifact()，同步占住 building，
 *      随后其 gate() 调用在 dbGate 链上排队（等闸）。
 *   2) memo_stats 先取得工作区闸，在闸内调用 engine.ensureArtifact()；
 *      旧实现命中 `if (this.building) return this.building`，await 一个正等闸的 promise。
 *   3) B 等闸、持闸者等 B —— 双双永挂。ensureLoaded/loading 同形。
 *
 * 本探针用真实 WorkspaceRuntime + 真实 node:sqlite，原生内核换成 fake-vcp/rust-vexus-lite
 * （只提供 VexusIndex 契约，不做真计算），因此不需要嵌入端点、内核或夹具；确定性触发
 * 靠 monkey-patch ws.withDb 发「后台已入闸」信号，而不是 sleep 猜时序。
 *
 * 判据：
 *   · 持闸者在 2.5s 内返回（旧实现会超时 → 非零退出，打印 DEADLOCK）；
 *   · 后台重建/载入随后也完成；
 *   · MEMO_GATE_WARN_MS 很小时，memo-river.log 出现 gate-watchdog 行（卡死可见）。
 *
 * 用法：node scripts/probe-gate-deadlock.mjs
 * 环境：MEMO_ACC_KEEP=1 保留隔离目录；MEMO_GATE_WARN_MS / MEMO_GATE_REPORT_MS 可调。
 */
import './isolated-env.mjs'
import { mkdirSync, writeFileSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { strict as assert } from 'node:assert'
import { ISOLATED_ROOT } from './isolated-env.mjs'
import { Config } from '../lib/config.js'
import { WorkspaceRuntime, releaseAllWorkspaces } from '../lib/workspace.js'

if (!ISOLATED_ROOT) {
  console.error('拒绝在未隔离的环境跑（MEMO_ACC_NO_ISOLATE=1）')
  process.exit(2)
}

const FAKE_VCP = join(ISOLATED_ROOT, 'fake-vcp')
mkdirSync(join(FAKE_VCP, 'rust-vexus-lite'), { recursive: true })
writeFileSync(join(FAKE_VCP, 'rust-vexus-lite', 'index.js'), `
'use strict'
const state = globalThis.__MEMO_GATE_PROBE__ ||= { recoveries: 0, builds: 0, recoverDelayMs: 0, buildDelayMs: 0 }
class VexusIndex {
  constructor(dim, capacity) { this.dim = dim; this.capacity = capacity }
  async recoverFromSqlite() {
    state.recoveries += 1
    if (state.recoverDelayMs) await new Promise((r) => setTimeout(r, state.recoverDelayMs))
    return true
  }
  addBatch() {}
  async rebuildMemoArtifact() {
    state.builds += 1
    if (state.buildDelayMs) await new Promise((r) => setTimeout(r, state.buildDelayMs))
    return { success: true, artifactSig: 'probe-sig-' + state.builds, sourceArtifactSig: '', graphGeneration: 'g' + state.builds,
      databaseGeneration: 'db', provenanceGeneration: 'p', generation: state.builds, nodeCount: 1, edgeCount: 0,
      persisted: true, resident: true, elapsedMs: 0 }
  }
  async computeEpaBasis() { return { basisCount: 1 } }
  publishEpaBasisCache() { return { success: true, basisCount: 1 } }
  async computeIntrinsicResiduals() { return { computedCount: 0, skippedCount: 0 } }
  async computePairwiseSimilarities() { return { storedCount: 0 } }
  memoRuntimeStats() { return {} }
}
module.exports = { VexusIndex }
`)
const nativeState = (globalThis.__MEMO_GATE_PROBE__ ||= { recoveries: 0, builds: 0 })

function openWorkspace(name) {
  const cwd = join(ISOLATED_ROOT, `ws-${name}`)
  mkdirSync(cwd, { recursive: true })
  const config = Config({ bucket: `闸死锁-${name}`, native: { vcpRoot: FAKE_VCP, kernel: 'vcp' } })
  return WorkspaceRuntime.open(cwd, config)
}

function deadline(promise, ms, label) {
  let timer
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`DEADLOCK/TIMEOUT: ${label} 超过 ${ms}ms 未完成`)), ms)
  })
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer))
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

/** 让下一次 ws.withDb(...) 调用发信号（确定性知道后台已尝试入闸，而不是 sleep 猜）。 */
function signalNextGateCall(ws) {
  const original = ws.withDb
  let resolveSignal
  const signal = new Promise((r) => { resolveSignal = r })
  ws.withDb = function patched(fn) {
    resolveSignal()
    resolveSignal = () => {}
    return original.call(this, fn)
  }
  return { signal, restore() { ws.withDb = original } }
}

async function artifactPhase() {
  const ws = openWorkspace('artifact')
  await ws.ensureLoaded()
  assert.equal(ws.engine.isLoaded, true, '预热载入失败')

  let enterHolder
  const holderEntered = new Promise((r) => { enterHolder = r })
  let releaseHolder
  const hold = new Promise((r) => { releaseHolder = r })
  let holderSig = null

  const holder = ws.withDb(async () => {
    enterHolder()
    await hold
    // 等价 memo_stats：持闸期间要求 ensureArtifact（旧实现在这里 await 闸外 building）
    const state = await ws.engine.ensureArtifact(false)
    holderSig = state.artifactSig
  })
  await deadline(holderEntered, 1000, 'artifact 场景：持闸者未进闸')

  const gateCall = signalNextGateCall(ws)
  let bgOk = false
  let bgError = null
  let resolveBg
  const bgDone = new Promise((r) => { resolveBg = r })
  ws.background(async () => {
    try {
      // 等价 memo_write/update 的异步重建：闸外调用，先占单飞再等闸
      await ws.engine.ensureArtifact(true)
      bgOk = true
    } catch (e) {
      bgError = e
    } finally {
      resolveBg()
    }
  })
  await deadline(gateCall.signal, 1000, 'artifact 场景：后台重建没有发起闸调用')
  const queuedSnap = ws.gateSnapshot()
  assert.equal(queuedSnap.building?.inGate, false, '后台构建应被识别为闸外单飞（building.inGate=false）')
  assert.ok(queuedSnap.waiters >= 1, `后台构建应在等闸，实际 waiters=${queuedSnap.waiters}`)
  gateCall.restore()
  releaseHolder()

  await deadline(holder, 2500, 'artifact 场景：持闸者 ensureArtifact（旧实现死锁点）')
  await deadline(bgDone, 2500, 'artifact 场景：后台重建')
  assert.equal(bgError, null, `后台重建失败：${bgError}`)
  assert.equal(bgOk, true, '后台重建未成功')
  assert.ok(holderSig, '持闸者没有拿到 artifactSig')
  assert.ok(ws.gateSnapshot().bypasses >= 1, '持闸者没有走闸亲和性抢占路径（bypasses=0）')
  assert.ok(nativeState.builds >= 2, `预期两次构建（持闸者一次+后台一次），实际 ${nativeState.builds}`)
  return { builds: nativeState.builds, bypasses: ws.gateSnapshot().bypasses }
}

async function loadPhase() {
  const ws = openWorkspace('load')
  assert.equal(ws.engine.isLoaded, false, 'load 场景必须从空引擎开始')

  let enterHolder
  const holderEntered = new Promise((r) => { enterHolder = r })
  let releaseHolder
  const hold = new Promise((r) => { releaseHolder = r })
  let holderLoaded = null

  const holder = ws.withDb(async () => {
    enterHolder()
    await hold
    // 等价 memo_stats：持闸期间 ensureLoaded（旧实现 await 闸外 loading）
    holderLoaded = await ws.ensureLoaded()
  })
  await deadline(holderEntered, 1000, 'load 场景：持闸者未进闸')

  const gateCall = signalNextGateCall(ws)
  let bgLoaded = null
  let bgError = null
  let resolveBg
  const bgDone = new Promise((r) => { resolveBg = r })
  ws.background(async () => {
    try {
      bgLoaded = await ws.ensureLoaded()
    } catch (e) {
      bgError = e
    } finally {
      resolveBg()
    }
  })
  await deadline(gateCall.signal, 1000, 'load 场景：后台载入没有发起闸调用')
  const queuedSnap = ws.gateSnapshot()
  assert.equal(queuedSnap.loading?.inGate, false, '后台载入应被识别为闸外单飞（loading.inGate=false）')
  gateCall.restore()
  releaseHolder()

  await deadline(holder, 2500, 'load 场景：持闸者 ensureLoaded（旧实现死锁点）')
  await deadline(bgDone, 2500, 'load 场景：后台载入')
  assert.equal(bgError, null, `后台载入失败：${bgError}`)
  assert.equal(holderLoaded, true, '持闸者载入失败')
  assert.equal(bgLoaded, true, '后台载入失败')
  assert.equal(ws.engine.isLoaded, true, '载入后 engine 未就绪')
  const log = readFileSync(ws.paths.logPath, 'utf8')
  assert.match(log, /native-load-singleflight-bypass/, '持闸者没有留下闸亲和性抢占日志')
  return { recoveries: nativeState.recoveries }
}

async function watchdogPhase() {
  process.env.MEMO_GATE_WARN_MS = '60'
  process.env.MEMO_GATE_REPORT_MS = '60'
  const ws = openWorkspace('watchdog')
  let release
  const hold = new Promise((r) => { release = r })
  const held = ws.withDb(async () => { await hold })
  await sleep(300)
  release()
  await deadline(held, 2000, 'watchdog 场景：持闸者未按时释放')
  await sleep(30)
  const log = readFileSync(ws.paths.logPath, 'utf8')
  assert.match(log, /gate-watchdog/, '看门狗没有在长时间持闸时留下可读日志')
  return { logLines: log.split('\n').filter((line) => line.includes('gate-watchdog')).length }
}

const phases = [
  ['artifact 单飞：持闸者不 await 闸外 building', artifactPhase],
  ['load 单飞：持闸者不 await 闸外 loading', loadPhase],
  ['watchdog：长持闸留下可读日志', watchdogPhase],
]
let failed = 0
for (const [label, fn] of phases) {
  try {
    const detail = await fn()
    console.log(`PASS ${label}${detail ? ` ${JSON.stringify(detail)}` : ''}`)
  } catch (error) {
    failed += 1
    console.error(`FAIL ${label}\n     ${String(error?.stack || error)}`)
  }
}
try { releaseAllWorkspaces() } catch { /* 收尾失败不影响判据 */ }
console.log(failed === 0 ? `\n全部通过（${phases.length}/${phases.length}）` : `\n失败 ${failed}/${phases.length}`)
process.exit(failed === 0 ? 0 : 1)
