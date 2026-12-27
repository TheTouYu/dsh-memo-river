# RiverMemo V6 本地实现与验证 · 2026-12-23

这轮确定的用户可见收益来自宿主选材。固定的 230 篇日记、12 个独立问题上，保留 7 天近因保底后，两个宿主被动前三完整覆盖从 8 题增至 9 题。没有发现默认原生读出回退。钟形增益分流改变了分数，未改变这批题的最终席位。RiverFix 在另外两组可触发属门的样本上完成正、负和反例验证。保留原有默认配置，未发布正式修订，未开启后台学习。

## 部署与归档复核（2026-12-27）

12 月 23 日先完成[研究与隔离实验](../research/vcp-algorithm/RIVERMEMO-V6-2026-12-23.md)，当晚将 V6 切换到本机 DSH 和 Codex。下文的候选包测试发生在切换之前。12 月 27 日在 `674e60b` 的长回合修复之上单独归档本次升级。保留默认配置，未发布工作区关系，未开启自动学习。升级需要配套的 JS 和原生模块，已有安装仍需按各宿主的部署流程重载。

从暂存区导出独立目录，重新编译 TypeScript，核对随仓 Windows x64 内核、六个 JS 模块和 RiverFix 管理脚本。八个文件的 SHA-256 均与 12 月 23 日两端部署记录一致。Rust 离线 release 构建成功，单测 94/94。若 Windows 在创建临时夹具时拒绝访问，可在当前进程中把 `TEMP`、`TMP` 指向同盘可写的隔离目录后复测。

| 复核对象 | 实际结果 |
| --- | --- |
| 从源码重建的内核与随仓预编译件 | 自检、教室、三个归档桶共五组全部通过 |
| 固定上游 `cd199bb` 与随仓内核 | 自检通过，四组 PARTIAL。27 个查询的 3,749 条拓扑记录分数、名次和角色相同。上游未提供 DTSC |
| 旧版 `674e60b` 与随仓内核 | 9,473 条 DTSC 和 3,749 条拓扑记录的分数、名次和角色一致。四组全量对比均因新增残差视图签名而判为 FAIL，另有一次首层末两项 Tag 次序变化，新顺序与上游一致 |
| 主套件（DSH Node 24.22.3、本地 Qwen） | 新旧均为 37/38，仅历史第 8 项排名快照不符。三条查询在两版的初排和读出名次一致，未重录快照 |
| 专项回归 | 可见证据 35/35、写入闸门 6/6、查询场 8/8、Codex 98/98、共享进程 14/14、嵌入加载 6/6、选择权重 6/6、自适应 K 4/4。固定向量和本机 Qwen 两组 RiverFix 探针通过 |

## 复核与范围

2026-12-23 再查 [VCP 官网更新记录](https://www.vcptoolbox.com/changelog)、[VCPToolBox cd199bb](https://github.com/lioensky/VCPToolBox/tree/cd199bb75a6e969d97a589f34931db5f5cdb73c7/rust-vexus-lite/src) 和 [VCPChat 98e2543](https://github.com/lioensky/VCPChat/blob/98e254325c33f31b49c1f080fe5eb0ea4f715a4c/Memomodules/memo-link-lab.js)。官网 V6 条目日期为 12 月 21 日，两个仓库的 HEAD 与交接时一致。对照固定提交的源码和 Windows 原生模块，纳入 12 月 22 日新增的负权及焦点保护。上游的实验规模、Jev 和未来自动学习规划均不计作本地效果。署名、许可和改编范围见 [UPSTREAM.md](../kernel/UPSTREAM.md)。

| 环节 | 实际行为 | 核验入口 |
| --- | --- | --- |
| 宿主选材 | 比较预算截断后的可见片段。保护仅剩一份、IDF 大于 3 的非纯数字查询词。过时材料不替代有效证据。跳过受保护席后，低于奖励门槛的新篇不能再挤掉更强语义席。仍允许冗余席被近期日记替换 | `floorProtected`、`floorPulled`、`recency-floor-evicted` |
| 构图 | 同一遍共现计算同时生成传播与资格权重，保留缺边语义。按固定顺序纳入残差比率视图和 `residual-view-v1` 摘要 | `artifactSig`、`rawResidualRatioView` |
| 传播与评分 | 局部场、迁移场共同迭代，分别收敛。余弦路径按库内原始向量重核入选标签。合并路径与图奖励预算，避免重复结算 | `baseScore`、`pathBonus`、`graphBonus`、`scoreClipping` 和最终分 |
| 旋转与诊断 | 输出首跳流量、同源流量、份额、平面转角 θ、参与振幅 h 和实际偏转 φ。φ = 2 asin(h sin(θ/2))。无胜出路线时保留空值 | `parameters.wormholeGate`、`selectedChartSourceTargetOmegaAngle`、`selectedChartParticipation`、`selectedChartDeflectionRad` |
| 修订 | 原始候选、向量、曲线、锚、路线与校准共享。每个版本独立结算，再以相同曝光台账、时间、取代关系和预算选材 | `fixState`、`fixGeneration`、`fixCandidateId`、`controlId`、`fixWitnesses`、`fixCounter`、`linkAxes` |

`memo_recall` 传 `debug:true` 可取选中项分解，常规请求不带整池诊断。实验使用 `trace:'pool'`。保持现有 DSH 和 Codex 路由、原生 WAL 长连接、工作区串行锁与顶层 `runMemoGeometry`。未引入 VCP 全局索引，较大语料的候选并集和召回范围可能不同。

## 配置

下面是启用分流的示例，放在所用 `vcpRoot` 下的 `rag_params.json` 对应层级。仓库未添加默认参数文件。正式部署时两个宿主需要同一模型和构图参数。变更构图配置后以新进程重建资产并对照签名。

```json
{
  "KnowledgeBaseManager": {
    "orderedCooccurrence": {
      "semanticGainEnabled": true,
      "semanticGainMode": "identityOnly"
    },
    "riverMemo": {
      "topology": {
        "differentiaMixingCap": 0.5,
        "fieldResonanceCap": 0.03
      }
    }
  }
}
```

| 语义增益 | 模式 | 虫洞资格 | 基础传播 |
| --- | --- | --- | --- |
| 关闭或本地缺省 | 未指定 | 原始共现 | 原始共现 |
| 开启 | 缺省或 `legacy` | 乘钟形增益 | 乘钟形增益 |
| 开启 | `identityOnly` | 乘钟形增益 | 原始共现 |

仅写模式不会开启增益，未知模式拒绝构建。两项读出上限独立限制在 [0,1]，显式 0 有效。单改上限不使图失效，会改变修订的评分绑定。上游参数文件还改变其他构图参数，消融实验只变更表中开关和模式。

## 本地 RiverFix 操作

使用已编译的配套 `lib` 和内核。`scripts/riverfix.mjs` 读取既有项目路由和配置，要求桶已有数据库，试算只接受回环嵌入地址，关闭备用端点。`history` 首次运行可能准备派生资产。优先在一致副本验证。样例中的 ID、权重和标签只对应机制测试。

**本机 Windows 路径限制**　从 E 盘候选包直接启动的 `bin/node.exe` 对 C 盘临时目录创建普通文件返回 EPERM，启用 SQLite WAL 时也无法打开测试库。两份 Node 二进制的 SHA-256 相同。从 DSH 原位置启动 Node 24.22.3 可正常运行。将候选包按安装器的构建步骤暂存至 C 盘独立目录后，包内 Node 也通过了同一测试桶的读取、试算、发布和撤销（第 2→3→4 代）。未替换当前桌面插件。源码和 E 盘候选目录的命令示例请优先使用下列解释器。

```powershell
$node = Join-Path $env:USERPROFILE '.dsh\dsh-runtimes\dsh-primary-runtime\dependencies\node\bin\node.exe'
& $node --version
$env:Path = (Split-Path $node) + ';' + $env:Path
```

```powershell
$project = 'E:\path\to\project'
node scripts/riverfix.mjs $project history
node scripts/riverfix.mjs $project discover .\judge.json
node scripts/riverfix.mjs $project sweep .\sweep.json
node scripts/riverfix.mjs $project probe .\probe.json
```

先从 `history` 取 16 位 `bucket`。`judge.json` 接受按相关性排序、有来源的 D 编号与分数。D 编号指 chunk ID。筛选正分前 K，按文件排除本地精确 KNN 与原生前 K 已覆盖的结果。它可以接受离线判断夹具，未配置或请求新的外部裁判。

```json
{"bucket":"填入桶哈希","query":"Acme Lens","k":1,"source":"fixture","judge":[{"id":1,"score":0.93}]}
```

先看 `why.stage`、`why.reason` 和 `why.blocker`。门控、池外、过时、选材丢弃、奖励受抑、缺父轴、缺种差及已饱和分别处理。仅对可修订的低排漏项，将文件独有 Tag 配对有正能量的零跳种子，附本地余弦和父轴测量。发现器只自动建议单向正关系。负关系需要人工提供明确反例。

每个候选文档都表示**完整规则集**，已有规则要显式保留。必填 `Title:` 与 `Link:`，可写 `Reason:`。用 `→` 表示单向，`↔` 表示双向，链式书写只生成相邻边。支持 [-1,2]，缺省 1，零权不产生见证。只接受桶内有有效向量的真实端点，不生成虚拟 Tag，不向日记写入关系。每个父轴正向取相对同一原始亲和最强的见证，不递归、不改变候选集合。负向只命中精确焦点，直接含焦点标签的材料受保护，只扣自然属门部分，保留独立正向增量。

`sweep.json` 支持一次最多 8 档、64 个标注样本。每个查询的所有档位共享同一次 Rust 观测。`passive:true` 用默认单桶首轮被动选材，实际多桶合并、会话去重和渲染仍须另做端到端验证。

```json
{
  "bucket":"填入桶哈希",
  "template":"Title: optics\nLink: AR42 → Acme Lens [{weight}]",
  "weights":[0,0.5,0.9,1],
  "examples":[
    {"query":"Acme Lens","k":1,"kind":"positive","expected":1},
    {"query":"Orion","k":1,"kind":"counter","expected":4}
  ]
}
```

`probe.json` 使用 `document` 替换 `template` 和 `weights`。在真实使用中另备未参与选权的独立样本。下例复用机制夹具便于检查命令。

```json
{
  "bucket":"填入桶哈希",
  "document":"Title: optics\nLink: AR42 → Acme Lens [0.9]",
  "examples":[
    {"query":"Acme Lens","k":1,"kind":"positive","expected":1},
    {"query":"Orion","k":1,"kind":"counter","expected":4}
  ]
}
```

每例计算最终有效席位的倒数名次差，未命中计 0。要求正例有见证且改善，反例原先命中，每例均不退步，变更边在有分数变化的项中出现见证。拒绝规范化后重复的问题、无效对照、未测边和仅有原生分变化的方案。脚本不能独立判断人工标签的真实性、反例代表性或训练集泄漏。`sweep` 永不签发票据，`probe` 通过时才在当前桶暂存一次性票据。复核实际入选内容后，由操作者显式执行以下命令。

```powershell
node scripts/riverfix.mjs $project apply "--confirm=<probe 返回的 ticket>"
node scripts/riverfix.mjs $project history
node scripts/riverfix.mjs $project undo "--confirm=<桶哈希>@<当前代号>"
# 如需明确回到无规则状态，在确认参数后追加目标版本 0
node scripts/riverfix.mjs $project undo "--confirm=<桶哈希>@<当前代号>" 0
```

票据有效期 15 分钟，绑定规则内容、基线版本、库路径、语料与标签代号、模型、维度、构图签名、评分配置和取代状态。发布时复核并重新编译，原子追加版本后销票。每次撤销也追加新一代，默认还原前一版，可指定兼容旧版。语料新增等变更会令原规则 `stale`，需要重新验证。版本校验失败时常规读取降回未修订结果并显示 `invalid`，实验与管理命令严格报错。此校验用于发现损坏和状态变化，可信边界仍是本地文件与操作系统权限。适配器未向模型暴露发布工具。

## 真实语料与反例

2026-12-23 在 Windows x64、DSH Node 24.22.3、Rayon 4 线程、本机 Qwen3-Embedding-0.6B 1024 维上验证。只复制私有一致快照及 WAL，在隔离副本内排除评测日记后校验 230 篇、74 个 Tag、136 篇长文。正文、向量和标签序列的 SHA-256 为 `87482c40e206ea8d62fdb3ff8aec9b8da9ed4e4afeee830c4c7599ce4c38485b`。沿用 12 月 18 日的评测时间基准、预算、判题词和查询。每个版本 5 条调用路径，合计 240 次调用，独立问题只有 12 道。按实际可见文本是否覆盖全部预置事实计分。

| 路径 | 旧版 3fa72ea | 新版关闭增益 | legacy | identityOnly |
| --- | ---: | ---: | ---: | ---: |
| 关闭宿主词面互补的主动前三 | 5/12 | 5/12 | 5/12 | 5/12 |
| Codex 与 DSH 主动全文前三 | 9/12 | 9/12 | 9/12 | 9/12 |
| Codex 与 DSH 被动前三 | 8/12 | 9/12 | 9/12 | 9/12 |
| 主动与被动首条完整 | 4/12 | 4/12 | 4/12 | 4/12 |

两个宿主的主动文本去掉耗时后、被动文本抽取注入块后，逐题哈希相同。主动全文合计 17,850 tokens，被动由 26,080 降至 26,020，按 o200k_base 计。单改宿主、沿用旧内核也得到被动 9/12。第 8 题原始 D270 第 6，KNN 0.580628 低于 0.6，由词面互补选入后曾被 D273 置换。新版保留 D261、D9、D270，覆盖全盘暂停和对局时钟继续两项。早期只保护独有词的实验导致第 5 题漏证，补上强语义席保护后逐题未见旧事实丢失。第 2 题仍缺人数上限。被动第 3、6 题未过前置门控。12 个主动查询均无被剥离的父轴，不能用于估计 RiverFix 收益。

- 默认读出与旧版的 8,985 条候选观测（含重复）按顺序逐分一致。新增残差视图签名后散列改变。三个新图签名前缀依次为 `4d23aa8e`、`c0708e14`、`3e6cdd17`。
- legacy 与关闭增益相比，8,959 个重合观测中 7,974 个至少一个评分分量变化超过 1e-6，最大差 0.011415。identityOnly 为 6,817 / 8,974，最大差 0.009260。第 8 题默认路线 17→13，θ 约 0.06287、h 约 0.61681，实际 φ 约 0.03877 弧度。另两图 φ 约 0.03148 和 0.03012。三个图的最终前三顺序相同。
- 构造向量夹具经过真实 SQLite、NNLS、拓扑和宿主选材。正向 `AR42 → Acme Lens` 在 0、0.5、0.9、1 四档的属门约为 0.1365、0.6364、1、1，D1 依次第 2、2、1、1。权重 1 时 D1 从 0.494009 到 0.813524。独立负向使混淆项 D2 从 0.756050 降至 0.486064。加入旧型号反例后倒数名次下降 1，拒发票据。344 条材料的另一次查询仅 100 条入池，池外材料未被补入。
- 独立编写 15 条手机、平板等短文，实调本机 Qwen。以配件应进入前三为人工标签，`手机壳 → 苹果手机 [0.2]` 使 5、10、7 变为 5、10、14，平板反例前三不变。权重 1 会把配件抬到第一，说明需人工复核排序。仅压低 iPad 会让另一品牌进入前三，未获收益。另一个红米样本的原生名次从第五升到第四，低于奖励门槛使最终席位不变，也未获收益。此组用于验证机制和限制，权重在本组探索，不能推算真实部署提升。在该隔离桶还以独立进程验证了确认发布和撤销，版本 0→1→2。

## 测试与复现

Windows 预编译件和配套 JS 必须一起使用。请在独立构建目录运行测试，避免覆盖桌面版链接的运行文件。内核部署按仓库的临时文件加重命名规则执行。

```powershell
$env:MEMO_NATIVE_KERNEL = 'reimpl'
$env:RAYON_NUM_THREADS = '4'
node node_modules/typescript/lib/tsc.js -p .
node scripts/probe-recall-evidence.mjs
node scripts/probe-riverfix.mjs
# 需本机 127.0.0.1 的 8091 端口提供上述 Qwen 嵌入
node scripts/probe-riverfix-qwen.mjs
node scripts/acceptance-queryfield.mjs
node scripts/acceptance-codex.mjs
node scripts/acceptance-shared-process.mjs
cargo test --manifest-path kernel/Cargo.toml --locked --offline --release --lib
```

- Rust release 单测 94 项通过。可见证据 35、Codex 88、共享进程 14、查询场 8、选择权重 6、自适应 K 4、过时资产恢复 4、H7 6、取代关系 7、文件夹路由 8、共享路由 6、嵌入加载 6、互锁探针 3 及两组 RiverFix 探针通过。
- `scripts/acceptance.mjs` 采用隔离教室夹具和本机 Qwen，主套件 **37/38**。独立构建的旧版 3fa72ea 同样 37/38。两版仅第 8 项不符，固定快照来自 bge-m3 / Parasail，KNN 初排即不同。保留原快照。该项和上面 12 题中的第 8 题是两套测试。
- 取 cd199bb 的 Windows 原生模块、配套 `rag_params.json`、教室夹具及 3 个归档桶副本运行 `kernel/tools/diff-runner.mjs`。使用 cosine、投影上限 256，动态虫洞开启和关闭均核对过。自比 PASS，另四组 PARTIAL。每轮 27 个查询、3,749 条拓扑候选的分数、名次、角色与 Ω 均一致。该版上游缺 DTSC 接口。另用 3fa72ea 本地旧内核对照 9,473 条 DTSC 记录，分数、名次和角色一致。后者仅说明该路径本地未变。两组结果不能合称上游五组全通过。

私有夹具不随包分发。复核差分需备齐 `MEMO_VCP_ROOT` 和归档桶目录。运行旧版对照时也使用本轮 `bench-tetris.mjs`，将构建根指向独立编译的 3fa72ea。`TOKENIZER_ROOT` 指向装有 js-tiktoken 1.0.21 的目录。每组输出使用新文件，`off` 配置目录留空，另两组只写 `KnowledgeBaseManager.orderedCooccurrence`，启用增益并设相应模式。

```powershell
node kernel/tools/diff-runner.mjs --oracle $oracle --bucket-root $archive --config $upstreamParams
$env:ARMS = 'native,active,dsh-active,codex,dsh'
$env:MEMO_BENCH_CONFIG_ROOT = $off
node scripts/bench-tetris.mjs $snapshot old.json $oldBuild
node scripts/bench-tetris.mjs $snapshot off.json $newBuild
$env:MEMO_BENCH_CONFIG_ROOT = $legacy
node scripts/bench-tetris.mjs $snapshot legacy.json $newBuild
$env:MEMO_BENCH_CONFIG_ROOT = $identityOnly
node scripts/bench-tetris.mjs $snapshot identityOnly.json $newBuild
node scripts/verify-river-v6.mjs old.json off.json legacy.json identityOnly.json
```

验证器按此固定夹具检查各题事实、双端文本、默认评分、构图生效和席位，并输出无正文的汇总。不要将同一批用来探索权重的问题当作上线收益证明。
