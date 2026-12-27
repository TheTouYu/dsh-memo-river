# RiverMemo V6 升级评估 · 2026-12-23

**建议保留现有构图默认值，优先修正被动选材中已经证实的证据丢失，同时补足原生评分诊断。** 本地已经有 V6.1 路线读出。三种构图在固定 12 题上都得到主动全文前三 9/12、被动前三 8/12。第 8 题的关键记忆已被选中，最后才被近因保底换走。单独关闭保底后，两端被动均为 9/12，首条仍为 4/12。这组题没有触发 RiverFix 的计算条件。

本文和[实验补丁](v6-lab.patch)用于升级准备。未改运行代码、默认配置、已安装插件或生产图资产。补丁只实现本地双遍构图对照和评测观测，不包含上游发行版、RiverFix 发布服务或性能优化。

## 一、官网所说的 V6 包含哪些增量

从作者的 [VCP 官网更新日志](https://www.vcptoolbox.com/changelog) 和 [官网数学文档](https://www.vcptoolbox.com/?page=docs&doc=rivermemo-topology-v3) 读起。官网 12 月 21 日将 498 轮消融、双场统一、钟形传播解耦与 RiverFix 一起发布。498 是作者报告的实验轮数，本次没有复现整套实验。下列判定取自 [08d0477 到 cd199bb 的源码差异](https://github.com/lioensky/VCPToolBox/compare/08d0477189fc871caff0394dfdadc8abbc2c0f67...cd199bb75a6e969d97a589f34931db5f5cdb73c7) 和本地 `3fa72ea`，截止上游 main 2026-12-23 09:17（北京时间）。

| 时间与上游提交 | 实际变化 | 本地对应与决策 |
| --- | --- | --- |
| 12-18 [08d0477](https://github.com/lioensky/VCPToolBox/tree/08d0477189fc871caff0394dfdadc8abbc2c0f67) | 已有 NNLS 分解、查询解释能量、属门、路线态 Ω 和查询旋转。两端源码中的读出标识都是 `rivermemo.topological-transport-omega-v6.1` | [上次移植边界](../../kernel/UPSTREAM.md)和[双端回归](../../docs/RECALL-2026-12-18.md)记录了本地精确搜索与上游全局索引的差异。此次区间内 `memo_nnls.rs`、`memo_geometry.rs` 无差异 |
| 12-21 [fa57463](https://github.com/lioensky/VCPToolBox/commit/fa5746380b549681140963dd5099ddfa2c326f8b) | 将种差混合上限、场共振上限分别暴露为 `differentiaMixingCap` 和 `fieldResonanceCap`，默认 0.5 和 0.03，显式 0 生效 | 本地 [topology_scoring.rs](../../kernel/src/topology_scoring.rs#L1073) 仍写死这两个数。[topologyConfig](../../src/native.ts#L215) 可转发数值，Rust 仍需声明、限幅、回显和测试 |
| 12-21 [PR #752](https://github.com/lioensky/VCPToolBox/pull/752) | 共用双场迭代与图奖励结算，增加实际偏转诊断、可选 `identityOnly` 和 RiverFix 正向见证、发布与撤销 | 先移植诊断与等价重构。构图和读出修订各自验证 |
| 12-22 [9a314fb](https://github.com/lioensky/VCPToolBox/commit/9a314fbd372d50bcd37008db06c71b91ca9ec2db)、[ce256f1](https://github.com/lioensky/VCPToolBox/commit/ce256f1ba53d3696dd6dbaefe818a7cd28b23a04) | LightMemo 增加配对测量，RiverFix 增加负权、精确焦点保护、编译与兼容处理 | 只看 21 日 PR 会漏掉负权。不要把次日的测量接口当作自动学习或自动发布 |

### 双场、预算与路线

- [FieldScale::advance](https://github.com/lioensky/VCPToolBox/blob/cd199bb75a6e969d97a589f34931db5f5cdb73c7/rust-vexus-lite/src/memo_pipeline.rs#L1687-L1707) 统一每一步的更新过程。局部场和迁移场仍各有传播系数、容差、残差及停止条件。两场都在迭代时一次遍历图，一场先收敛就只更新另一场。本地 [solve_dual_fields](../../kernel/src/memo_pipeline.rs#L1886) 已有配对遍历。
- [图奖励结算](https://github.com/lioensky/VCPToolBox/blob/cd199bb75a6e969d97a589f34931db5f5cdb73c7/rust-vexus-lite/src/rivermemo_topology_v3.rs#L2477-L2490) 和 [代理合并](https://github.com/lioensky/VCPToolBox/blob/cd199bb75a6e969d97a589f34931db5f5cdb73c7/rust-vexus-lite/src/rivermemo_wormhole.rs#L264-L340) 统一了两次结算。基础分已包含场共振，路径先占拓扑预算，候选自身图证据与普通首跳代理按有界互补合并，路径与图合计默认不超过 0.08。沿用原始证据计算，避免重复累计。角色标签只用于解释，直接锚奖励为 0。
- [路线旋转](https://github.com/lioensky/VCPToolBox/blob/cd199bb75a6e969d97a589f34931db5f5cdb73c7/rust-vexus-lite/src/rivermemo_chart_rotation.rs#L19-L57) 发生在候选收缩之后。平面转角 θ 只作用于落在平面里的查询分量。振幅 h 越小，整条查询的实际偏转 φ 越小，φ = 2 asin(h sin(θ/2))。新版同时报告首跳边流量、同源总量、份额、振幅和偏转。没有胜出路线时保留空值。本地 [route_omega](../../kernel/src/rivermemo_route_omega.rs#L74) 仍只返回份额及胜出路线四元组，不能从 θ 单独反推 φ。

## 二、构图最容易漏掉的开关

上游 [build_fact_pair 与 build_transport](https://github.com/lioensky/VCPToolBox/blob/cd199bb75a6e969d97a589f34931db5f5cdb73c7/rust-vexus-lite/src/memo_artifact_builder.rs#L309-L508) 把两个问题分开。先决定一条共现边能否作为虫洞，再决定传播时这条边分到多少流量。令 F₀ 表示考虑顺序、间距、方向和逆向限制的共现权重，Fₛ 在此基础上乘以标签相似度的钟形增益。

| 配置 | 判定虫洞资格 | 基础传导 | 本地实验简称 |
| --- | --- | --- | --- |
| 语义增益关闭 | F₀ | F₀ | off |
| 增益打开，模式缺省或 `legacy` | Fₛ | Fₛ | legacy |
| 增益打开，模式为 `identityOnly` | Fₛ | F₀ | identityOnly |

资格还受目标锚增益与张力阈值影响。资格表缺边时，传导表中仍可能有普通边。即使采用 F₀ 传导，虫洞倍率、枢纽校正和每行的保留预算仍会改变流量。上游运行时只发布一张图，变更模式需要重建并验证签名。

**本地和上游的起点不同。** 上游 [rag_params.json](https://github.com/lioensky/VCPToolBox/blob/cd199bb75a6e969d97a589f34931db5f5cdb73c7/rag_params.json#L214-L228) 开启语义增益，未指定模式，走 legacy。当前仓库和本机 Codex 安装包根目录均无该文件。[本地配置加载](../../src/native.ts#L140) 返回空对象，[构图开关](../../kernel/src/memo_artifact_builder.rs#L621) 缺省关闭。原版内核也没有读取 `semanticGainMode`。只填写模式无法激活实验。上游还设置了逆向系数 0.35、距离衰减 0.08 等参数，本地缺省分别是 0.42、0。实验保持这些参数不变，只改变表中两项。

[作者实验分支的 6A 记录](https://github.com/lioensky/VCPToolBox/blob/be79e56e4150cab08804d20d9c915efefe4a1a13/docs/RiverMemoV6二期施工图.md#L97-L105) 也区分了两类验收。实现复现选定的构图变体，不代表变体和原版等价。折叠向量压力样本中两个模式首位相同 63/64，这是排序重合度，不能换算为正确率。

## 三、RiverFix 能修什么

设查询里既有一个宽泛的类别，又有一个更具体的概念。原生管线可以从查询向量中剥离冗余的类别方向，留下区分具体概念的方向，称为“种差”。为了防止无关文件仅凭种差获高分，需要先判断文件是否属于这些类别，这个系数叫“属门”。本地 [differentia_direction](../../kernel/src/memo_pipeline.rs#L947) 对父标签有严格要求，包括词元严格子集、同层贡献、显式标签保护及查询余弦至少 0.65。[genus_evidence](../../kernel/src/topology_scoring.rs#L1035) 对每个父轴取正文和标签中最强的证据，再由最弱父轴限制整篇。

官网用向量距离失真解释引入 RiverFix 的动机。[实验记录](https://github.com/lioensky/VCPToolBox/blob/be79e56e4150cab08804d20d9c915efefe4a1a13/docs/RiverMemoV6二期施工图.md#L107-L124) 显示，直接把传播流量分给某些实体，可能让同一篇在一问上升、另一问下降。主线最终把 Link 接在[候选已收缩、路线已选定之后](https://github.com/lioensky/VCPToolBox/blob/cd199bb75a6e969d97a589f34931db5f5cdb73c7/rust-vexus-lite/src/rivermemo_topology_v3.rs#L3199-L3281)。这解释了补丁为何无法捞回池外文件或绕过宿主前置门控。

1. **正权补归属证据。** 候选文件须带有源标签。对某个父轴，原始亲和度为 A，目标与父轴余弦为 C。仅当 C > A，才评估 `min(1, A + w × (C − A))`。多个见证都从同一个 A 出发，取最强者，最后仍受最弱父轴约束。权重 0 停用。见 [WitnessIndex::best](https://github.com/lioensky/VCPToolBox/blob/cd199bb75a6e969d97a589f34931db5f5cdb73c7/rust-vexus-lite/src/riverfix/mod.rs#L105-L120)。
2. **负权撤回部分自然授权。** 目标必须是具有向量的真实标签，且精确匹配本次整句焦点。候选带有该目标时受保护。多条反证只取最强一条。以 G 表示未加正向见证时的自然门值，L 表示加过正向见证后的门值，负权绝对值 N 只撤回 G 的一部分，结果为 `clip(L − G × N)`。例如 G 为 0.6、L 为 0.8、N 为 0.25，最终门值为 0.65，保留正向新增的 0.2。[负权实现](https://github.com/lioensky/VCPToolBox/blob/cd199bb75a6e969d97a589f34931db5f5cdb73c7/rust-vexus-lite/src/rivermemo_topology_v3.rs#L1853-L1916)
3. **门值只调制基础分里的种差分量。** 没有可用父轴、种差置信度为 0 或混合上限为 0，就没有这条改分通路。Link 不写回原始向量、文件标签、传播矩阵或全网 Ω，也不直接增加最终分。全网 Ω 继续控制路径和图奖励。

### 配置与生命周期

官网的简写不能直接当配置复制。[实际解析器](https://github.com/lioensky/VCPToolBox/blob/cd199bb75a6e969d97a589f34931db5f5cdb73c7/rust-vexus-lite/src/riverfix/mod.rs#L30-L76) 区分大小写，需要 `Title` 和至少一条 `Link`。每行只能用同一种箭头，链只展开相邻边。∪ 没有集合展开语义。方括号里是单个数，范围为 −1 至 2，省略时为 1。以下只示意语法，未发布任何规则。

```text
Title: 文件归属示例
Link: 甲 → 丙 [0.5]
Link: 乙 → 丙 [0.5]
Link: 丙 ↔ 丁 [1]
```

[LightMemo 的 linkLab](https://github.com/lioensky/VCPToolBox/blob/cd199bb75a6e969d97a589f34931db5f5cdb73c7/rust-vexus-lite/src/light_memo.rs#L210-L250) 取候选文件中全局唯一的标签和有正能量的零跳种子，测量余弦、训练半径下的双曲距离及已有关系。该实验依赖已训练的双曲场。迁到本地精确检索时需要标注度量来源，不能把本地半径读数标成上游训练值。

[RiverFix 插件](https://github.com/lioensky/VCPToolBox/blob/cd199bb75a6e969d97a589f34931db5f5cdb73c7/Plugin/RiverFix/RiverFix.js#L37-L90) 的文档修改、刷新候选和发布分别执行。Refresh 后需要 Probe 与 Search，两者完成才有票据，Apply 还检查确认标志、宿主、清单、代次及有效期。[原生 Probe](https://github.com/lioensky/VCPToolBox/blob/cd199bb75a6e969d97a589f34931db5f5cdb73c7/rust-vexus-lite/src/riverfix/release.rs#L96-L128) 对同一查询观测、同一候选池分别加载已发布版本和待测版本，基线可能含有旧补丁。对照应保留 `controlId`、`fixGeneration`、`fixWitnesses`、`fixCounter`，不能用 `genusGateBeforeFocus` 冒充无补丁分数。

## 四、本地实验结果

沿用 [12 题证据规则](../../scripts/tetris-12.json) 与[固定语料校验](../../scripts/bench-tetris.mjs#L45-L80)。从一致副本取 230 篇、74 个标签，内容、向量和标签关系摘要以 `87482c40` 开头，完整 SHA-256 与原脚本相同。模型为本地 Qwen3-Embedding-0.6B，1024 维。每组从独立副本启动，按题新会话，保留组内曝光。成功要求渲染文本前三条覆盖该题全部证据。

| 本地构图 | 最后一次构图的虫洞数 / 有向边数 | 主动查询全网 Ω 中位数 | 原生前三顺序相对 off 有变化的题号 | 关闭混合证据的主动前三 | 主动全文前三 | 被动前三 |
| --- | ---: | ---: | --- | ---: | ---: | ---: |
| off | 319 / 1010 | 0.487825 | 基线 | 5/12 | 9/12 | 8/12 |
| legacy | 324 / 1010 | 0.487357 | 3、8 | 5/12 | 9/12 | 8/12 |
| identityOnly | 324 / 1010 | 0.487833 | 8 | 5/12 | 9/12 | 8/12 |

- **构图确实生效。** 三个最终资产签名前缀依次是 `6b2ab8470`、`e50ab1719`、`4e3f286f7`。legacy 与 identityOnly 的主动全文实验共同返回 1,964 个“题号、块 ID”组合，其中 1,692 个原生分差超过 1e−6，最大约 0.01145。两组均只在第 8 题选中旋转路线，源和目标相同，路线 Ω 从 0.04389 变为 0.04200。切回 off 后原生分数和输出摘要都复现。
- **最终前三 ID 及顺序逐题相同。** 这不意味着原文逐字相同，输出中的分数和诊断会变。主动全文 36 个入选位置中 24 个 KNN 低于 0.6，[本地重排](../../src/recall.ts#L674) 会先换回 KNN，再考虑词面证据和时效。关闭混合证据的 `native` 组仍经过宿主选材，表中原生名次另从 Rust 返回值读取。
- **RiverFix 覆盖率不足。** 12 道主动题全部 `supersededIds=[]`、`differentiaConfidence=0`、`exactFocusId=null`。被动第 3、6 题分别在 0.5360、0.4833 低于 0.55 时[提前返回](../../src/recall.ts#L589)，其余 10 题也无父轴。此次没有运行 RiverFix 发布链，不能据此推断它对实体归属题的效果。

### 第 8 题为何值得先修

查询要求区分两种暂停对对局时钟的影响。原生排序中 D270 在三种构图下都排第 6。其 KNN 为 0.580628，低于 0.6，进入[互补选材](../../src/recall.ts#L351)后因为能补充尚未覆盖的证据获得第三席。随后[近因保底](../../src/recall.ts#L794)按原综合分寻找可替换席位，没计算替换后会丢失的证据。D270 带着 `recency-floor-evicted` 被换成 D273。

| 单变量对照 | 第 8 题实际可见的前三 | 两条证据 | 被动首条 / 前三完整命中 | 12 题被动总 Token |
| --- | --- | --- | --- | ---: |
| 默认 7 天 | D261、D9、D273 | 0/2 | 4/12、8/12 | 26,080 |
| 实验中设为 0 天 | D261、D9、D270 | 2/2 | 4/12、9/12 | 25,839 |

默认保底在第 2、5、7、8、10 题发生替换，完整命中只在第 8 题改变。时效类题目太少，不能据此全局关掉保底。两种设置下 Codex 和 DSH 的被动块都逐题一致。

## 五、建议的升级顺序

1. **先守住入选证据。** 给近因替换增加对照测试。替换前后比较入选文本能覆盖的高区分度查询词，优先换掉重复证据，避免挤走唯一能补充答案的段落。另测“当前版本”“昨天刚改了什么”、显式日期、已被取代和无关新日记，检验最新进展仍有机会入选。第 3、6 题另查门控与语料覆盖，不因两道题直接下调阈值。
2. **独立合入上游等价改动与诊断。** 核对默认值和显式 0，冻结候选、观测、配置与使用台账，比较逐候选基础分、路径、图、裁剪及总分。保留单场先收敛、共线无旋转、无选路返回空值的用例。本地 [原生调用](../../src/native.ts#L738) 默认关闭详细跟踪，诊断需显式透传。保持顶层 `runMemoGeometry`、WAL 长连接、DTSC 与原 ID。
3. **构图继续保留三组对照。** 正式实现可按上游一次扫描累积两组权重。增加大于 300 块、存在长尾关系和真实多跳的独立题集，观察候选召回、原生名次、最终证据、构图耗时和峰值内存。查询级参数与需要重建的构图参数分开验证，旧配置必须能回退。
4. **RiverFix 先做只读对照。** 另建确有父轴的缩写、品牌与产品、同名异物、强旧版本干扰样例。正例要求文件已入池、源标签存在、门值有提升空间，负例覆盖无父轴、长句子串、候选自带目标、多条反证和跨桶同名。再评估分桶发布与撤销，按模型、维度、基础图签名和修订代次绑定快照。保留正在执行的查询对旧代的读取。仅凭规则文档被写入或模型生成了建议，不应使修订自动生效。

## 六、复现范围

实验环境为 Windows x64、Node 24.22.3、Rayon 4 线程，独立临时目录下运行 Release 内核和本地 8091。实验内核已有 Rust 单测 83/83。补丁复验包括 3 种构图 × 5 个入口 × 12 题，加上关闭近因的 2 个入口 × 12 题，共 204 次，独立问题只有 12 道。逐题核对原生分数、路线、校准、签名以及渲染摘要，两端主动去掉耗时后相同，被动块相同。实验在本地内核里扫描两遍同一批冻结数据来区分资格与传导，不能用来估计上游单遍的耗时或内存。未做新版上游二进制五腿差分或主套件验收。

在独立的 `3fa72ea` 源码副本中应用 [v6-lab.patch](v6-lab.patch)。补丁只用于该副本，保持原插件目录不变。依照[上次复现说明](../../docs/RECALL-2026-12-18.md#复现和数据保护)准备可信的离线数据库副本、匹配的 lib、依赖和 js-tiktoken 1.0.21。补丁应用后在副本中用 `cargo build --locked --offline --release` 构建，确保加载的是该副本新生成的内核。每次目录为空时才能放入新文件，不覆盖已经加载的 .node。以下命令假定 `$snapshot` 为离线语料目录，`$out` 是新建的结果目录，`$env:TOKENIZER_ROOT` 指向含 tokenizer 依赖的目录。

```powershell
$env:MEMO_NATIVE_KERNEL = 'reimpl'
$env:RAYON_NUM_THREADS = '4'
$env:ARMS = 'native,active,dsh-active,codex,dsh'
$env:LAB_FLOOR_DAYS = '7'
foreach ($mode in 'off','legacy','identityOnly') {
    $env:LAB_GRAPH = $mode
    node scripts/bench-tetris.mjs $snapshot (Join-Path $out "$mode.json") .
    if ($LASTEXITCODE) { throw "构图实验失败 $mode" }
}
$env:LAB_GRAPH = 'off'
$env:LAB_FLOOR_DAYS = '0'
$env:ARMS = 'codex,dsh'
node scripts/bench-tetris.mjs $snapshot (Join-Path $out 'no-floor.json') .
if ($LASTEXITCODE) { throw '近因对照失败' }
```

检查 stderr 中 off 为 `split=false gain=false`，legacy 为 `split=false gain=true`，identityOnly 为 `split=true gain=true`。缺少这些行时先查实际加载的二进制。输出 `native.scores` 按原生次序保存 ID 与分数，`ids` 取自渲染文本，`evicted`、`pulled` 对应保底换出的条目与补入的条目，`facts` 为逐项证据。离线语料和逐题原始结果不入库。
