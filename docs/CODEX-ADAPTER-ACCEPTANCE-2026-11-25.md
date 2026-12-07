# Codex 记忆河流验收记录

日期为 2026-11-25，分支为 `codex/codex-adapter`，基于当前 `main` 开发。环境为 Windows x64，Node v24.9.0，Codex `0.171.0-alpha.13.2`。嵌入使用 `http://127.0.0.1:8091`、`Qwen3-Embedding-0.6B`、1024 维，内核采用 reimpl。

## 交付与安装状态

实现位于 `codex-adapter/`，共享层补齐桶级跨进程锁、语料版本触发器、外部更新后的原生索引刷新、二进制缓存写入协调、草稿来源过滤和维护周期协调。保留原生 WAL keepalive 与 `runMemoGeometry` 接口。

全局插件 `memo-river@memo-river-local` 已注册并启用。安装自检确认全部 15 个工具、8 个启用且受信任的 hooks、hooks 功能开关、1024 维真实向量和 geometry 导出。DSH 当前有效预设 `memo-river` 已作为 Codex 配置基线。

可安装分发目录为 `.dist/codex-memo-river-windows-x64-20261125`。其中包括运行依赖、便携 Node、Windows 原生内核、MCP、hooks、使用说明和 PowerShell 安装及卸载入口。安装器复制到 Codex 状态目录的独立版本目录，并重新生成路径。移动分发目录后的安装已通过隔离验证。

用户已于当晚重启 DSH 与 Codex。重启后的当前桌面会话已收到插件使用契约及会话上下文，实际 MCP 调用成功。当前桌面回合的相关性门控结果、专项 hook 正例与共享库读写结果见下节。

## 重启后桌面核验

2026-11-25 23 时核验了已安装版本 `0.1.0-dev.1795617706609`。DSH 主进程启动于 22:59:55，Codex app-server 启动于 23:10:09。记忆常驻服务 PID 22492 在桌面重启后继续提供服务。重新运行已安装包的 doctor，工具、向量维度、geometry、内核、全局安装和 hooks 六项检查全部通过。

当前桌面会话 `01a212de-a32d-7a73-ab8d-c3bd4c2026d4` 的 SessionStart 恢复事件、UserPromptSubmit 及模型和工具生命周期事件均有持久记录。模型上下文已包含记忆使用契约、工作目录及会话标识。实际通过当前桌面 MCP 执行了 buckets、selfcheck、recall、read、tags、tuning get 与 write，也完成了跨桶查询。

用户“我已经重启了。你核验一下，看看用的是否顺手，自动召回是否生效”触发了自动召回，结果为 `gate-below-threshold`，日记注入数为 0。日志中的助手锚相似度为 0.6153，用户基线为 0.55，助手锚附加余量为 0.07，实际门槛为 0.62。此回合按当前 DSH 规则跳过日记投喂。随后用户讨论上下文严谨性与适配工程设计时，当前桌面模型实际收到含 D2 的被动召回块，Ω 为 0.778，D3 带 `recently-written-echo` 过滤说明。由此补齐真实桌面模型收到日记片段的正例。

使用安装目录 hooks.json 的原始 PowerShell 命令另建诊断会话，以“Codex 插件、生命周期钩子、命名管道、会话幂等”为明确查询主题，UserPromptSubmit 返回了含 D3 和 D2 的 `additionalContext` 被动召回块。完整启动器调用单次耗时 3140.1 ms，stderr 为空。此前直接经共享服务调用 hook 的专项正例命中 D2，返回 1190 字符上下文，单次耗时 1215.6 ms。两项均为诊断事件输入，其结果保留在本地证据文件中。

当前桌面模型通过 memo_read 读到了 DSH 既有 D2，并通过 memo_write 新增 D3《Codex插件通过hooks自动召回并与DSH共享项目记忆》，随后回读成功。另一个独立 Node 进程通过 DSH 的 installTools 统一注册入口召回了 D3，knn 为 0.7372，score 为 0.8325，单次查询 264 ms。由此确认 Codex 写入对独立 DSH 共享层进程可见。运行中 DSH 图形会话内的互相召回仍待该端实际会话观察。

本次新增的生产记忆为 D3，包含实现、安装、验收结论及本轮门控结果。专项诊断会话在测试后结束。证据文件为 `.dist/desktop-restart-verification.json`，桶日志为共享数据目录中的 `0ab7ed34b64afdac/memo-river.log`。

## 上下文工程复核与适配修订

用户要求复核多次注入与原实现的一致性后，对当前源码和已安装包进行了逐文件 SHA256 比对。`injector.js`、`recall.js`、`render.js`、`prompt.js`、`native.js` 及 Windows reimpl `.node` 六项一致，证据在 `.dist/context-engineering-audit.json`。现有本地嵌入端点与模型继续作为运行配置。固定契约直接引用共享常量，工具调用直接使用共享统一注册入口。

复核发现已安装首版的三个适配缺口，修订已在分支代码与新包内完成。

- PostToolUse 使用了回合开始时的对话快照，当前回合的新助手内容缺席。修订后每个带会话记录路径的事件重读受来源过滤的快照，回合中查询场能看到最新真实对话。
- 原先按工具完成次数推进步号，并行工具会加快自主态节律。修订后按 PreModelRequest 的生成标识推进模型步，并行工具完成共用下一步，模型重试沿用原步，压缩采样独立识别。
- 原压缩处理清空旧历史后未恢复 replacement_history，并清除了仍有效的注入审计。修订后重建实际保留历史，以稳定压缩标识接入共享压缩触发规则，保留在场块的去重依据，在 SessionStart source=compact 输出需要补回的日记。

同时加强了逐内容来源过滤，混合消息只保留真实用户部分，压缩摘要和未知上下文生产者自动排除。完整召回块从 hook 消息中直接恢复，供共享 blockHash 在场去重使用。回合输入先于注入块写入适配历史，无 transcript 路径时也覆盖结构化消息的兼容行为。SessionStart、UserPromptSubmit、PostToolUse 的声明增加 `additionalContextLimit=0`，完整上下文预算由共享实现管理。

修订后 `acceptance-codex` 为 **83/83**，`acceptance-queryfield` 为 **6/6**，真实宿主验收为 **17/17**。新增用例覆盖来源过滤、回合中历史刷新、并行工具、模型重试、压缩保留与移除块、同回合多次压缩、固定契约及渲染原文保真。DSH 原入口与 Codex 适配入口的非空上下文逐字一致对照通过，该对照显式禁用 gate、将三种选择权重 cap 设为 0、禁用过注入和弱信号抑制，以冻结有状态选择机制。门控、来源和在场去重由其他专项用例覆盖。

真实宿主复跑中一次模型回合超过 180 秒测试预算，该轮只完成安装、自检和真向量铺台，未取得模型回合结论。保留失败报告 `.dist/codex-host-context-audit-timeout.json` 后，同一配置重试完成 17 项检查。失败运行输出在 `.dist/acceptance-codex-host-context-audit.log`，成功重试在 `.dist/acceptance-codex-host-context-audit-retry.log`，成功宿主报告在 `.dist/codex-host-acceptance.json`。

本次成功重试的每组 10 个召回样本从测试启动后采集，口径同下文性能章节。RPC 冷启动 p50/p90/p95 为 491.4/517.8/646.3 ms，RPC 稳态为 169.0/177.2/180.7 ms，完整启动器冷启动为 924.8/939.6/946.0 ms，完整启动器稳态为 601.9/619.2/655.5 ms。原始样本保留在成功宿主报告。

修订代码的隔离验收完成。用户随后授权现在安装并自行重启 Codex，全局安装版本已更新为 `0.1.0-dev.1795622016467`，实际目录为 `C:\Users\Administrator\.codex\memo-river\packages\build-1795622016315\memo-river`。全局 doctor 六项通过，15 个工具和 8 个受信任 hooks 已注册，当前桌面重启由用户执行。Codex 的 hook 输出由宿主承载为模型上下文消息，DSH 的 agent/pre-step 批次与 system 契约由 DSH 承载，消息角色及宿主触发点存在平台差异。此次验收验证共享内容一致和对应生命周期行为，源码审计与隔离模型验收覆盖上述修订。

实际分发启动器首次用解压目录内的 Node 写入 Codex 安装目录时返回 EPERM，具体路径见 `.dist/install-context-audit.log`。通过已有本机 Node 安装成功后，启动器增加升级时优先使用已安装 Node 及显式 `-NodePath` 支持。最终 r3 分发目录的原始 `install.ps1` 已直接执行成功，安装结果见 `.dist/install-context-audit-r3.log`，全局自检结果见 `.dist/doctor-context-audit.json`。可安装包为 `.dist/codex-memo-river-windows-x64-20261125-r3.zip`。

## 新增验收

| 套件 | 结果 | 覆盖范围 |
|---|---|---|
| `scripts/acceptance-codex.mjs` | 57/57 | 全部工具、真实向量、注入与事件去重、幂等请求、草稿处置、维护、路径及工作树、跨桶、空项目、会话恢复及调参、同轮多次压缩 |
| `scripts/acceptance-shared-process.mjs` | 14/14 | 两个独立进程分别使用 DSH 注册入口与 Codex 适配器，覆盖同时写入、同篇更新、外部索引刷新、推翻、并发合并和审批、缓存完整性、持锁进程被终止后的恢复及已提交数据恢复 |
| `scripts/acceptance-codex-host.mjs` | 16/16 | 可移动自包含包安装、受信任 hooks、自检、真实模型回合、自动上下文、MCP 读写、共享层可见性、性能采样及卸载保留数据 |

真实宿主验收先向隔离桶写入随机凭据，用户提示只要求引用现有凭据。随后确认 UserPromptSubmit 的召回上下文携带该凭据、模型回复引用凭据，并实际经 MCP 执行 `memo_read` 与 `memo_write`。另一份共享工作区运行时读取到模型新增文章。SessionStart、UserPromptSubmit、Stop 的真实宿主事件和回合身份均有持久记录。

会话状态与已完成工具请求结果可在记忆服务恢复后重建。中断请求的日志保留 `started` 状态，重试会要求核对目标记忆。等价参数调整 JSON 键顺序后可回放原结果，显式跨桶查询保留既有 `folder` 路由。

## 现有 Windows 回归

| 套件 | 结果 |
|---|---|
| acceptance-queryfield | 6/6 |
| probe-emb-cache | 45/45，真桶旧 JSON 迁移段按条件跳过 |
| probe-selfcheck | 33/33 |
| probe-memo-read | 15/15 |
| probe-injection-filters | 13/13 |
| acceptance-method-contract | 13/13 |
| acceptance-supersede | 7/7 |
| acceptance-hub-gate | 8/8 |
| acceptance-draft-tags | 7/7 |
| acceptance-folder-route | 8/8 |
| acceptance-title-gate | 7/7 |
| acceptance-selection-weights | 6/6 |
| probe-h7 | 6/6，真实本地嵌入 |

title-gate 的独立标题断言 7/7 通过。它尝试铺设主套件夹具时输出缺少上游语料及嵌入配置的诊断，该步骤未提供额外语义覆盖。

`acceptance-inject-dedup` 为 6/8，#65、#66 依赖旧模型的排名快照。同配置下从 `git archive main` 单独构建的基线也在相同两项失败，保留了负对照输出。当前本地 Qwen3 模型与原 bge-m3 快照的排名存在差异。

主套件 `scripts/acceptance.mjs` 所需 VCPToolBox 真实语料在本机缺失，38 项完整验收待具备夹具的环境执行。`kernel/tools/diff-runner.mjs` 五腿所需上游 `rust-vexus-lite` 二进制 oracle 在本机缺失。对应本机覆盖由以上现有回归、新增双进程测试、真实内核及本地嵌入宿主验收提供。

## 性能

全部样本从本次测试启动后采集，每组 10 个成功召回。使用隔离小语料和真实本地嵌入。进程冷启动会重启记忆服务，操作系统与磁盘缓存保留。稳态复用服务进程。各组使用独立新会话身份，确保触发召回。分位数使用最近秩法。

| 测量边界 | n | p50 ms | p90 ms | p95 ms |
|---|---|---|---|---|
| 命名管道 RPC，服务进程冷启动 | 10 | 534.7 | 576.4 | 691.1 |
| 命名管道 RPC，服务稳态 | 10 | 180.9 | 184.5 | 195 |
| PowerShell 启动器到 hook 输出，服务冷启动 | 10 | 1452.1 | 1492.9 | 1643 |
| PowerShell 启动器到 hook 输出，服务稳态 | 10 | 1260.9 | 1445.1 | 1446.9 |

RPC 组测量服务启动、路由、召回和返回结果。启动器组另外包含 PowerShell 和 hook Node 子进程启动开销。Codex 宿主自身的调度与外层 shell 启动开销在该测量边界之外。

以下原始样本单位为毫秒，保留一位小数。

```text
RPC 冷启动 691.1, 520.0, 566.1, 576.4, 548.9, 534.7, 523.2, 537.7, 507.3, 501.4
RPC 稳态 177.5, 180.9, 184.5, 175.3, 178.7, 195.0, 184.2, 181.0, 182.9, 178.2
启动器冷启动 1473.3, 1492.9, 1487.3, 1487.3, 1428.2, 1436.2, 1443.3, 1426.1, 1452.1, 1643.0
启动器稳态 1352.0, 1313.4, 1223.1, 1446.9, 1182.7, 1276.7, 1260.9, 1179.3, 1168.9, 1445.1
```

## 证据与复跑

本机完整宿主事件与原始性能样本在 `.dist/codex-host-acceptance.json`，现有回归输出在 `.dist/regression-final.json`，排名负对照在 `.dist/baseline-dedup.log`。这些构建及诊断文件留在本机，工程验收摘要由本文保留。

```powershell
node node_modules/typescript/lib/tsc.js -p .
node scripts/acceptance-codex.mjs
node scripts/acceptance-shared-process.mjs
node scripts/acceptance-codex-host.mjs
node codex-adapter/doctor.mjs
```

隔离宿主测试使用现有模型提供方执行真实回合。临时提供方配置在测试收尾时移除。此次保留的早期测试目录与临时记忆服务已清理。

安装和卸载入口见 `codex-adapter/README.md`。卸载操作已在隔离环境确认保留共享知识库。
