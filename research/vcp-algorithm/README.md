# vcp-algorithm/ — VCP 浪潮算法学习归档

2026-12-23 补充了 [RiverMemo V6 官网、源码与双端对照实验](RIVERMEMO-V6-2026-12-23.md)，附仅供离线副本复现的 [构图实验补丁](v6-lab.patch)。

[无 LoRA 记忆检索自学习](learn/BV12mSKzMEji/知识提炼.md) 对照作者 12 月 22 日视频、VCPChat 前端与 VCPToolBox 内核，复算第 6871 号记忆块的 Link 试验。

本目录是 **VCPToolBox 作者（B站 UP「红莲の狮子」= lioensky）口述算法体系的学习与上游对照材料**，2026-10-15 由 B站学习线产出。产品文档在 `docs/`；这里是一手材料的留档。

| 路径 | 一句话内容 | 来源 | 日期 |
|---|---|---|---|
| `知识提炼.md` | 核心产出：作者口述的算法演进主线 V2→V9.2 逐版提炼（共现矩阵→SVD 蛾网轴→PSR 语义偏振→神经元传播→测地线→流体力学河道→统一数学场），每条带字幕行号出处；开头附视频清单与字幕状态表，并澄清「口播用词≠文档用词」（虫洞=瀑布飞溅的 ASR 讹变等） | B站字幕抓取 + 源码交叉实证（bilibili-learn 线） | 2026-10-15 |
| `learn/`（13 个 BV 目录） | 每视频一目录：`ALL.md` 字幕全文 + `P1-*.md` 分P字幕——V3/V8/V8.2/v9/上下文引力场/通向AGI/VCP1.0/VCP5.0/VCP6.1/Horizon 宏递归/知识库系统前瞻/两期杂谈特别篇 | B站字幕轨直取（登录态通道，412 绕行） | 2026-10-15 |
| `learn-extra/`（2 件） | 跨视频合并消化稿：`BV17qtGz9EfY+BV1YgnWzxENL-digest.md`（Horizon 宏递归 × 知识库前瞻）、`VCP5.0+未来+6.1-digest.md`（VCP5.0/未来篇/6.1 三片合读） | 学习线消化产物 | 2026-10-15 |
| `search/`（12 个 JSON） | B站搜索三轮原始命中：round1（VCP记忆/VCP/VCPToolBox）、round2（浪潮RAG/浪潮_v9）、round3（浪潮V4/V5/V6），每关键词一文件 + `-all` 合并——选视频的原始依据 | B站搜索线 | 2026-10-15 |
| `upstream/`（8 件） | 上游 VCPToolBox 文档快照：MEMORY_SYSTEM.md、RIVERMEMO_TOPOLOGY_V3.md、TAGMEMO_V9_DUAL_TRACK_IMPLEMENTATION_BLUEPRINT.md、TAGMEMO_V9_1正式版更新说明、TAGMEMO_RUST_EPA_IR_CONSISTENCY_CHANGELOG、TAGMEMO_TUNING_GUIDE、SpikeRouting_Params_Guide、RiverMemo 思想笔记——与真件对照的文档面证据 | 上游仓抓取 | 2026-10-15 |

> 与 `../vcp-rp-forensics.md` 的关系：那份是对**代码**的独立取证（残差金字塔机制判决），本目录是**作者口述+上游文档**面；两者互为印证时以代码取证为准。
