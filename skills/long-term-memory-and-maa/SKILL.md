---
name: long-term-memory-and-maa
description: 当需要主动记忆博士长期习惯、检索跨会话过往记录、编排日常长草链条、运行 Copilot 作业或查看实时游戏画面时使用。
---

# 长期记忆与深层 MAA 编排规范

## 长期记忆（Letta / MemGPT 模式）
1. 每次对话前系统会自动注入匹配到的 `[长期记忆档案]`；但涉及早先刷图成果、阵容调整或养成细节时，调用 `recall_long_term_memory` 深挖过往日志。
2. 当博士明确表态持久偏好（例如“以后都不用理智药/碎石”、“帮我记住我喜欢用单核挂机”、“我刚抽到并精二了逻各斯”）时，主动调用 `remember_fact` 写入长期记忆（重要偏好设 `importance: 4` 或 `5`）。
3. 当博士推翻旧偏好或完成某阶段目标时，调用 `forget_memory` 清理过期条目。

## 嵌入式 MAA 控制与视觉感知
1. 想要知道当前游戏停在哪个界面或有什么弹窗时，调用 `capture_and_read_screen` 读取当前画面 OCR 文字，并同步刷新监控小窗。
2. 想执行特定关卡抄作业且博士已确认或选定编号时，先用 `search_maa_copilot` 检索确认号数，再用 `prepare_maa_copilot_run` 下载校对并生成「Copilot 待执行计划」（绝不未经确认直接开打）。
3. 想规划一整套日常自动化时，先调用 `inspect_maa_config` 与 `plan_maa_daily_routine` 生成清晰的多步任务链供博士确认。
