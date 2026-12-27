# 模块来源与本地差异

## 2026-12-23 增量

沿用 [lioensky 与 VCPToolBox 贡献者](https://github.com/lioensky/VCPToolBox/tree/cd199bb75a6e969d97a589f34931db5f5cdb73c7/rust-vexus-lite/src) 的 CC BY-NC-SA 4.0 许可与[声明](UPSTREAM-LICENSE.txt)。相对于下方 08d0477，本轮对齐 cd199bb 的构图分流、残差视图签名、双场迭代、路线偏转、图预算、属门修订及相关测试。对应上游 memo_artifact_builder、memo_pipeline、rivermemo_topology_v3、rivermemo_chart_rotation、rivermemo_route_omega、rivermemo_wormhole 和 riverfix 系列模块。移植与改编部分保留原署名、非商业及相同方式共享要求。

本地将解析和正负见证封装在 riverfix.rs，将冻结观测的一次多组读出接入 topology_scoring.rs。端点限本桶已存在且有向量的真实 Tag。存储、确认票据和撤销采用现有 SQLite 连接及工作区锁，避免引入第二写库。分歧实验参考 [VCPChat 98e2543 的交互与筛选规则](https://github.com/lioensky/VCPChat/blob/98e254325c33f31b49c1f080fe5eb0ea4f715a4c/Memomodules/memo-link-lab.js)，本地接口接受有来源的离线排名。未接入上游 Jev 服务、虚拟端点或文件监听发布。实验与差分边界见 [V6 验证报告](../docs/RIVERMEMO-V6-2026-12-23.md)。

## 2026-12-18 基线

2026-12-18 按 [lioensky 与 VCPToolBox 贡献者的源码快照 08d0477](https://github.com/lioensky/VCPToolBox/tree/08d0477189fc871caff0394dfdadc8abbc2c0f67/rust-vexus-lite) 移植。该快照的 [许可原文](UPSTREAM-LICENSE.txt) 为 CC BY-NC-SA 4.0。来自 VCPToolBox 的部分和相应改编按相同许可保留署名、非商业和相同方式共享要求。单独标有其他许可的代码按其原许可处理。

- 以同名 Rust 源文件为基准移植 topology_scoring、rivermemo_chart_rotation、rivermemo_route_omega、rivermemo_wormhole、memo_nnls 和评分契约夹具。接入本地 rivermemo_topology_v3，并合入 memo_pipeline 的背景校准、NNLS、投影和拓扑查询状态，以及 memo_geometry 的几何资产更新。参数映射参考同提交的 KnowledgeBaseManager.js、RiverMemoEngine.js 和 rag_params.json。
- warped_geometry.rs 的精确度量摘自 rust-vexus-lite/crates/vcp-tdb-index/src/index/quiver/hyperbolic/warped_geometry.rs，源自 [Pelorus](https://github.com/YoKONCy) 98136b2，Copyright 2024 TriviumDB Authors。按 [Apache 2.0](APACHE-2.0.txt) 保留声明。本次裁剪插值表和外部索引依赖，保留径向剖面与精确距离计算。
- warped.rs 针对本地 SQLite 和 N-API 改写候选检索。沿用本地作用域、WAL 长连接、跨工作区互斥与 DTSC 路径。未引入整套上游存储引擎和全局 ANN 资产。大池的精确搜索、局部分位数和候选并集与上游索引近似搜索可能有差异。通过内核单测不能推导出与上游运行时逐分数相等。
- 本地词面证据、时效排序、片段选择、曝光台账、被动门控、Codex 和 DSH 适配留在宿主侧。变更范围、消融实验与复现步骤见仓库 docs/RECALL-2026-12-18.md。
