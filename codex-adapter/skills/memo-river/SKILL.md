---
name: memo-river
description: 使用与 DSH 共享的记忆河流查阅项目历史、决策与教训，在阶段性结论形成后沉淀记忆，维护草稿及已有知识。涉及历史经验或需要记忆读写时使用。
---

# 记忆河流

每轮输入由插件自动召回项目记忆。工具调用的 `cwd` 与 `sessionId` 取当前 `memo-river·会话` 上下文。Git 工作树共用主项目桶，`folder` 可以指定其他已有桶。

写入、更新、推翻、合并、草稿处置及修改调参时，为每次有意变更提供唯一 `operationId`，重试同一操作沿用该值。收到中断提示后先核对目标文章与日志，再决定补写。

- 用 `memo_recall` 定向补证，`memo_read` 阅读全文，`memo_buckets` 查看可用桶。
- 写前用 `memo_tags` 校对词汇。阶段性决策、已验证修复与可复用教训用 `memo_write` 沉淀，写清延续、转折、因果链与证据。
- 同主题推进用 `memo_update`，结论推翻用 `memo_supersede`，重复内容用 `memo_merge` 整理。
- 用 `memo_drafts` 查看候选草稿，审阅后使用 `memo_approve` 或 `memo_discard`。
- `memo_stats` 查看语料健康，`memo_selfcheck` 检查接线，`memo_patrol` 巡检，`memo_tuning` 调参。
- 每次操作沿用工具现有质量校验与新 Tag 闸门。发生召回故障时，根据通知核查后继续当前任务。
