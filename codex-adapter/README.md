# Codex 记忆河流

首版面向本机 Windows x64 Codex 桌面版。每轮用户输入通过 hooks 注入召回上下文，MCP 提供 DSH 的全部 15 个工具。MCP 与 hooks 通过命名管道连接同一个常驻进程，复用共享内核、查询场、门控、质量闸门、草稿预审与维护流程。

已实测宿主版本为 `0.171.0-alpha.13.2`。安装器通过该宿主的配置接口启用 hooks 并信任本地构建的 8 个声明。版本变更后可重新运行隔离宿主验收。[OpenAI hooks 定义](https://github.com/openai/codex/tree/main/codex-rs/hooks/schema/generated)

## 构建与安装

在仓库根目录运行以下命令。首次克隆先完成仓库 setup，备齐依赖、编译器及 Windows reimpl 内核。

```powershell
node scripts/setup.mjs
node node_modules/typescript/lib/tsc.js -p .
node codex-adapter/install.mjs
node codex-adapter/doctor.mjs
```

安装器把包含 Node、运行依赖、编译后的共享代码及 Windows 原生内核的包放入 `%USERPROFILE%\.codex\memo-river\packages\build-<时间戳>`，注册本地 marketplace，全局启用插件及 hooks。每次构建使用新目录，升级时先等待旧记忆服务完成工作并退出。DSH 使用本分支编译后的共享层才能参与新增的跨进程协调。由用户安排 DSH 与 Codex 桌面端的重启时间，随后用新会话验收。

也可先生成可安装目录，再从该目录安装。

```powershell
node codex-adapter/build.mjs E:\packages\memo-river-codex-build1
node codex-adapter/install.mjs --package E:\packages\memo-river-codex-build1
```

`--package` 参数指向包含 `build.json` 的 marketplace 根目录。安装器把包复制到 Codex 状态目录并重新生成绝对路径，移动分发目录后可以再次安装。已安装的版本目录承载实际运行命令，应保留到卸载完成。

分发目录附带 `install.ps1` 和 `uninstall.ps1`，使用包内的 Node 执行安装与卸载。解压后可直接从该目录运行 `powershell -ExecutionPolicy Bypass -File .\install.ps1`。

升级时启动器优先使用先前安装目录的 Node。Windows 对新解压运行程序的目录访问若返回 EPERM，可显式指定已有可用运行时，例如 `powershell -ExecutionPolicy Bypass -File .\install.ps1 -NodePath E:\tools\node\node.exe`。安装日志保留具体失败路径，本机此次升级已通过已有运行时完成。

## 配置与项目路由

共享数据默认为 `%USERPROFILE%\.dsh\memo-river`，可由 `DSH_HOME` 指定。Codex 状态默认为 `%USERPROFILE%\.codex\memo-river`，受 `CODEX_HOME`、`MEMO_CODEX_HOME` 控制。构建时将这两个根目录写入包内的 `runtime.paths.json`，确保 hooks 子进程使用同一位置。

构建时读取 DSH 当前选中的预设、profile patch 与预设调参。此次本机配置使用 `http://127.0.0.1:8091`、`Qwen3-Embedding-0.6B`、1024 维及 reimpl。`MEMO_CODEX_CONFIG` 可指定覆盖文件，缺省读取 Codex 状态目录下的 `config.json`。更换 DSH 预设或嵌入配置后重新构建安装，或在此文件显式覆盖。

以下示例把一个项目明确映射到现有桶。键使用规范化后的主仓库绝对路径，Windows 使用小写和正斜杠。桶哈希可从 `memo_buckets` 查询。

```json
{
  "projectBuckets": {
    "e:/h/plugins/dsh-memo-river": "现有桶的16位哈希"
  },
  "config": {
    "embed": {
      "apiUrl": "http://127.0.0.1:8091",
      "apiKey": "local",
      "model": "Qwen3-Embedding-0.6B",
      "dimension": 1024
    }
  }
}
```

显式配置的 `projectBuckets` 对整个主仓库及其工作树生效，优先于自动匹配。若主仓库和子工程要分别使用已有桶，请保留自动匹配。

自动匹配按 Git 工作树内的相对路径选择最近的已有桶。例如根目录和 `workspace/tetris` 各有一个桶时，`workspace/tetris/src` 归子工程，`workspace/tetris-old` 和其他无独立桶的目录归根目录。链接工作树的相同相对路径沿用这一规则。目录别名与 Windows 大小写使用规范路径匹配，保留 `workspace.json` 的原始 cwd。若同一层仍有多个候选，适配器会报歧义并列出候选。空项目在第一次成功写入时建立桶。各工具保留既有 `folder`、`bucket` 参数，跨桶时可用桶哈希消歧。

## 使用与生命周期

自动注入的会话上下文给出 `cwd` 与 `sessionId`，工具必须显式携带这两个字段。

- `memo_recall`、`memo_read`、`memo_tags`、`memo_buckets` 用于补证与查看词汇。
- `memo_write`、`memo_update`、`memo_supersede`、`memo_merge` 复用现有写入与质量闸门。
- `memo_drafts`、`memo_approve`、`memo_discard` 管理回合草稿，处置文件留在 `approved`、`rejected`。
- `memo_stats`、`memo_selfcheck`、`memo_patrol`、`memo_tuning` 提供检查、维护及调参。

近期查询场接受真实用户与助手对话，过滤工具输出、注入说明及召回块。回合由宿主 `turn_id` 标识，重复事件回放已保存结果。缺失 `turn_id` 与 `event_id` 的输入会显示接线失败通知。会话快照包括召回去重状态和会话调参，服务恢复后继续使用。

### 上下文构建与宿主映射

适配器直接安装共享 `installInjection` 与 `installTools`。查询场、门控、桶继承、候选选择、预算、失效过滤、回声抑制、去重、role/Ω 解释和正文截取都由现有共享实现执行。固定使用契约直接引用 `FIXED_CONTRACT_TEXT`，日记上下文直接使用共享渲染结果。嵌入复用已服役的本地服务，原生读出复用 Windows reimpl 内核与 `runMemoGeometry`。

UserPromptSubmit 在当前用户输入提交后执行回合首发召回。PostToolUse 刷新真实对话快照，并把同一模型生成产生的并行工具完成事件映射到同一个下一步。PreModelRequest 按生成标识推进模型步，重试沿用原步，压缩采样单独识别。现有注入器据此判断自主态节律。

会话快照最多读取末尾 2 MiB，保留最近 80 条消息。长工具输出可能把全部对话挤出窗口。仅当快照已截断、窗口为空或只剩记忆块、且 PostToolUse 的 `turn_id` 与已保存的用户提交一致时，本次查询才临时借用该轮原问题。原问题只参与历史查询，保留的记忆块仍用于去重。此操作不追加历史、不触发回合首发。窗口内有实际对话或压缩检查点时以快照为准。

PostCompact 更新压缩状态，随后由宿主的 SessionStart `source=compact` 提供上下文输出。压缩后的 `replacement_history` 恢复实际保留的用户与助手内容，压缩摘要单独过滤。仍保留的记忆块继续参与在场去重，已移除的块允许经共享规则补注。SessionStart 的固定契约随压缩恢复重新提供。

读取会话记录时优先依据 Codex 的逐内容来源标识识别真实输入，未知的用户角色上下文生产者自动排除。召回块保留完整原文供哈希去重，查询场过滤器排除这些块。三个可输出上下文的 hooks 使用 `additionalContextLimit=0`，由共享渲染预算约束最终记忆内容，保持正文和闭合标记完整。

Codex 通过宿主的 hook 上下文承载模型可见消息。DSH 通过 agent/pre-step 批次末尾消息承载日记，通过固定 system 段承载使用契约。两端的消息角色与事件名称由各自宿主管理。适配验收覆盖原文保真与触发映射，真实宿主验收确认内容进入模型并能驱动 MCP 读写。

Stop 收集回合候选草稿。已成功写入的回合跳过重复草稿。维护任务执行预审、资产刷新、体检与合并候选检测，桶级锁和持久运行时间协调 DSH 与 Codex 定时器。召回失败会通过上下文通知模型并写日志，用户任务继续进行。

## 共享一致性与恢复

共享层按桶串行执行写入、更新、合并和推翻，二进制嵌入缓存使用独立跨进程锁。数据库触发器维护语料版本，另一端下次进入桶操作时重载索引。原生 WAL keepalive 与 `runMemoGeometry` 沿用现有实现。

写工具支持稳定 `operationId`，同一请求重试时沿用该值。已完成请求回放持久结果。异常退出后仍为 `started` 的请求会提示核对目标文章，使用 `memo_read`、`memo_stats` 与日志确认后再决定补写。日志位于 Codex 状态目录的 `service.log`、`runtime.log`，会话快照在 `sessions`，操作日志在 `operations`。锁持有者异常退出后约 10 秒可恢复。

hooks RPC 总预算为 22 秒，等待队列中已过期的请求会拒绝执行。已经进入共享写入的工作会继续完成，以便保留一致的提交结果。超时后的完成记录写入服务日志，后续核对操作结果时应结合稳定请求标识。

## 自检、验收与卸载

```powershell
node codex-adapter/doctor.mjs
node codex-adapter/doctor.mjs --runtime-only
node scripts/acceptance-codex.mjs
node scripts/acceptance-shared-process.mjs
node scripts/acceptance-codex-host.mjs
node codex-adapter/install.mjs --uninstall
```

doctor 检查工具数量、真实嵌入维度、geometry 导出、内核轨、安装状态及 hooks 信任。`--runtime-only` 可在安装前检查运行时。隔离宿主验收使用本机现有模型配置执行真实模型回合，并将报告写入 `.dist/codex-host-acceptance.json`，会调用模型服务。性能采样从该次测试开始，分别统计 10 次进程冷启动和 10 次稳态召回。

卸载移除插件及 marketplace，保留共享记忆数据与 Codex 状态。完整验收状态、环境缺件及性能口径见 [验收记录](../docs/CODEX-ADAPTER-ACCEPTANCE-2026-11-25.md)。
