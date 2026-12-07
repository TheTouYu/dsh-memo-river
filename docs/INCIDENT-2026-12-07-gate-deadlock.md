# 2026-12-07 事故复盘：工作区串行闸 × 引擎单飞 promise 的死锁

## 结论

`memo_stats` 永久转圈不是体检逻辑本身，而是 `WorkspaceRuntime.withDb`（工作区串行闸 Q1）
与 `MemoEngine.ensureArtifact/ensureLoaded` 的单飞 promise（可能正在排队等 Q1）互等。
整条链上没有超时，进程锁 `knowledge_base.sqlite.memo-runtime.lock` 由死锁进程每 2s 续期，
所以表现为「锁是热的、会话永远不返回」。

生产触发序列（tetris 桶 2026-12-07 11:30:34）：

1. `memo_update` 返回后，`workspace.background` 启动后台重建 B；
2. B 在闸外调用 `engine.ensureArtifact(true)`，同步占住 `building`，随后它的
   `gate()` 调用在 `dbGate` 链上排队等 Q1；
3. 紧随其后的 `memo_stats` 先取得 Q1，在闸内调用 `ensureArtifact()`；
4. 旧实现 `if (this.building) return this.building` 让持闸者 await B —— B 正等 Q1。
   `ensureLoaded/loading` 是同一形状，只是触发条件换成首次载入。

## 修复

### 1. 单飞 promise 记录闸亲和性（`src/native.ts`）

`building` 从裸 promise 改成 `{ promise, inGate, startedAt }`。`ensureArtifact` 在创建时
用 `MemoEngineOptions.gateHeld()` 判定当前上下文是否持 Q1：

- 持闸者遇到 `inGate=false` 的构建：**不等**，自己走 `gate()`（ALS 直通）+ `runExclusive`
  跑一遍；被抢占的构建稍后自行完成，`artifactSig` 比对吸收重复成本。
- 其余组合照旧共享单飞。
- `singleFlightState` 暴露 `{ building: { inGate, ageMs }, bypasses }` 供诊断。

### 2. `ensureLoaded/loading` 同形修复（`src/workspace.ts`）

`loading` 同样记录 `{ promise, inGate, startedAt }`；持闸者遇到闸外 loading 时自行载入，
并在桶日志写 `native-load-singleflight-bypass`。`gateHeld` 由 `WorkspaceRuntime` 注入为
`dbGateContext.getStore()?.has(this)`。

### 3. 长持闸看门狗（`src/workspace.ts`）

`withDb` 在入闸时启动 unref 定时器：

- 超过 `MEMO_GATE_WARN_MS`（缺省 120000，0=关闭）先告警一次；
- 之后每 `MEMO_GATE_REPORT_MS`（缺省 60000）重复；
- 行内带 `heldMs/waiters/loaded/loading(inGate,age)/building(inGate,age)/bypasses/pid`；
- 若 `building.inGate=false` 额外提示死锁形态；
- 等闸超过阈值也会在获准后写 `gate-wait waited=...ms`。

看门狗只让卡死可见，不强行拒绝请求（拒绝可能把半完成的写操作与仍持锁的原生任务拆开）。

## 回归测试

新增 `scripts/probe-gate-deadlock.mjs`，用真实 `WorkspaceRuntime` + 真实 `node:sqlite`，
原生内核换成 fake `rust-vexus-lite`（只实现 VexusIndex 契约），通过 monkey-patch
`ws.withDb` 确定性地在「后台已入闸排队」时放行持闸者，不依赖 sleep 猜时序。

判据：

1. 持闸者 `ensureArtifact` 在 2.5s 内返回，后台重建随后完成；
2. 持闸者 `ensureLoaded` 在 2.5s 内返回，后台载入随后完成；
3. `MEMO_GATE_WARN_MS=60` 时桶日志出现 `gate-watchdog`。

实测：

- 修复前（同一探针）：3/3 FAIL，两个场景都在 2500ms 超时，看门狗日志缺失；
- 修复后：3/3 PASS，`artifact` 场景 `builds=2, bypasses=1`。

另做两项不入库的验证：

- 真内核冒烟：`kernel=reimpl` 打开空库，`ensureLoaded/ensureArtifact(true)` 正常；
  人为制造闸内/闸外交错，`bypasses=1`，15s 内完成。
- 真工具链 e2e：`memo_write` → 立刻 `memo_stats` 连续 4 轮（真嵌入 8091、真内核）。
  写 783/216/231/227ms，体检 33/35/24/22ms，`bypasses=3`，无 `gate-watchdog`。

## 部署

改动只涉及插件仓库；`lib/` 已重新编译（`node node_modules/typescript/lib/tsc.js -p .`）。
本机 profile 以 `link:E:/h/plugins/dsh-memo-river` 挂载，重启桌面端后新进程才会加载新
`lib/`。已经在死锁中的会话不能热修——它持有的 Q1 与进程锁都在旧模块内存里，只能重启。

重启后建议核对：

```bash
node scripts/probe-gate-deadlock.mjs
node scripts/doctor.mjs
```

## 残余风险与纪律

- 单飞闸亲和性只覆盖 `ensureArtifact` 与 `ensureLoaded`；以后新增任何「单飞 promise 里先
  `gate()` 再等结果」的结构，都要记录创建时是否持闸。通用纪律：**持 Q1 的上下文不得
  await 任何可能在等 Q1 的 promise**（Q1=工作区串行闸，Q2=引擎原生队列）。
- 修复允许一次重复构建（持闸者抢占后，闸外构建稍后仍会跑）；`artifactSig` 未变时几何
  资产跳过，实测成本可接受。不要为了省这一次构建重新引入「持闸者等闸外」。
- 看门狗不是超时熔断：它只写日志。真正卡住时先读 `memo-river.log` 的
  `gate-watchdog` 行，确认 `building.inGate=false` 或 `loading.inGate=false`，再重启。
- 2026-12-07 本机主验收套件仍受 Windows 缺 VCPToolBox 夹具限制，不能作为本修复的门禁；
  本次门禁是 `probe-gate-deadlock.mjs` + 真内核冒烟 + 真工具链 e2e。
