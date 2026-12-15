# 可露希尔 · 明日方舟独立 Agent 交接

## 当前独立仓库交接（2026-12-16）

当前版本位于 [arknights-closure-agent](https://github.com/LanceKrager233/arknights-closure-agent) 的 `main` 分支。安装和使用见 [README](README.md)。
运行 npm test 和 npm start，本机页面使用 5218 端口。聊天入口见 desk.html、desk.mjs，模型及工具注册见 assistant.mjs。project-search.mjs 提供本地源码检索，knowledge.mjs 提供知识库。密钥保存在用户配置中。

“开始唤醒”先选择客户端和连接配置。[聊天任务](maa-chat.mjs) 调用 [启动模块](maa-wakeup.mjs)，再由 [Python 助手](maa-wakeup.py) 加载本机 MaaCore。PC 端单独请求 Windows 管理员授权，使用窗口截图、MAA StartUp 和官服主页 OCR 校验。唤醒仅等待助手退出，游戏可继续运行。唤醒时仍可聊天，其他游戏任务需等唤醒完成。

小黑盒抽卡记录由 [导入器](heybox-import.mjs) 解析，[本机服务](gacha-service.mjs) 负责预览和角色校验，[分析模块](gacha-analysis.mjs) 生成统计。测试使用虚构记录。

## 早期架构记录

以下内容保留独立建仓前的原型设计，功能现状和运行方式以 README 为准。


更新于 2026-12-05。本次选择的是《管家 Agent 技术架构选型与演进方案》。产品目标是给明日方舟玩家一个独立助手：博士可以在对话里查自己的干员、规划养成，也可以让助手调用本机已经配置好的游戏入口。现阶段先验证 Windows 原型。

### 早期工作树

> 请继续开发明日方舟独立助手「可露希尔」。先打开下面的工作树，阅读本文件，运行现有测试，再启动本地原型。第一步优先把真实模型选工具接到已有聊天页，保留本地指令模式。先在本地验证，等我明确要求再推送或建 PR。

| 项目 | 位置或状态 |
| --- | --- |
| 历史工作树 | `activity-calendar-demo` |
| Git 分支 | `codex/butler-agent-p0`，基于 RIIC-Web 的 `develop@871e72598` |
| 原型目录 | `experiments/butler-agent-p0`，即本文所在目录 |
| 保存状态 | 当前原型和本文都在本地，尚未提交、推送或创建 Agent PR。新对话请复用这份工作树，克隆远端或切到其他工作树看不到这些文件。 |
| 本机预览 | [打开助手](http://127.0.0.1:5218/)，需要服务正在运行。别人使用时需要在自己的电脑上运行服务。 |

## 运行与验证

在 Windows PowerShell 运行。开发时使用 Node.js 24.14.0。在当前工作树已有依赖，可直接测试和启动。

~~~powershell
Set-Location 'experiments\butler-agent-p0'
# 首次安装或依赖缺失时运行 npm ci
npm test
npm start
~~~

浏览器打开本机预览。先发“查阿米娅的基建技能”，应看到「合作协议」「小提琴独奏」、解锁条件和技能效果。点击「选择游戏入口…」，选择自己电脑的官方启动器或模拟器游戏快捷方式。然后发“帮我打开明日方舟”，助手会向 Windows 请求启动。是否还要点击启动器里的“开始游戏”，取决于所选入口。

## 当前究竟实现了什么

| 能力 | 实现与验证边界 |
| --- | --- |
| 独立聊天界面 | [desk.html](desk.html) 提供聊天、查技能、选入口和启动按钮。[desk.mjs](desk.mjs) 在回环地址提供页面与聊天接口，展示工具的实际回执。 |
| 聊天选工具 | [assistant.mjs](assistant.mjs) 使用 Mastra Workflow，按本地规则识别明确的启动指令，按干员名称查询仓库图鉴。无需 API Key。任意含干员名的问题目前都可能走技能查询；自由问答与上下文追问尚未接入。 |
| 本机工具 | [desktop-game.mjs](desktop-game.mjs) 注册无路径参数的启动工具。用户通过 Windows 文件选择器指定本地 EXE 或快捷方式。优先读取当前用户保存的入口，未配置时读取环境变量 `RIIC_ARKNIGHTS_ENTRY` 或公共桌面的「明日方舟.lnk」。配置保存在 `%LOCALAPPDATA%\RIIC-Butler\game.json`。 |
| 模型与流式验证 | [stream.test.mjs](stream.test.mjs) 用模拟模型验证网站现有回复过滤、送达回调、token 用量和取消信号经 Mastra 转到 AI SDK 7。代码中已有接受模型的 `createDesktopButler(model)`，网页聊天当前仍走本地规则。尚未验证真实模型调用、实际扣费、退款。 |
| 挂起与恢复 | [workflow.mjs](workflow.mjs) 和 [恢复测试](workflow.test.mjs) 用 Mastra + LibSQL 在 SQLite 文件中保存目标。新进程凭 run ID 恢复「先平铺精二」。这是独立实验，聊天页尚无任务卡、跨会话历史或长期记忆。 |

本轮之前共通过 6 项自动测试：聊天路由与否定指令、启动工具固定入口、每用户保存和更换入口、流式过滤与送达、取消传递、跨进程恢复。启动测试使用替身；此前另用命令行实际打开过鹰角启动器。两者都不足以证明真实模型已通过对话启动游戏。

## 后续开发顺序

1. **下一项可展示的成果：真实模型在聊天里选工具。** 提供可选的用户自带密钥模式；把基建技能查询和本地启动两个工具接入同一个 Agent。界面显示当前模式、调用的工具和执行结果。用“阿米娅精二才解锁哪个基建技能？”及其追问验证上下文。分别验证“打开明日方舟”“怎么打开明日方舟”“先别打开游戏”，后两种都应停留在对话。用户可在没有密钥时继续使用现有功能。
2. **完成 P0 验收。** 用 PostgreSQL 重跑挂起、进程重启、恢复流程；验证真实模型和网站账本在取消、超时、重试时的状态与费用。再验证无 embedding 服务的 BYOK 检索、中文知识库评测、桌面壳体积和 3D 毛绒渲染。方案提出的共享包 `packages/agent-core`、`packages/agent-tools-arknights` 尚未抽取。若 Mastra 无法保留流式计费和取消语义，备选为 LangGraph.js 包裹原生 AI SDK。
3. **P1 用户档案与单目标规划。** 支持“先平铺精二，再满练”，能查看、更正和删除记忆；新森空岛快照到达后修订计划。验证用户删除的偏好不会被旧摘要恢复。
4. **P2 多目标与数据工具。** 协调攒抽、养成和图鉴目标，防止同一份资源重复分配。第一份方案为这个阶段提供日历、材料掉落与定价、商店、抽卡收入、获取渠道及皮肤源石售价。查询用可追溯数据，公布时间和推测分开；用户确认后再写入养成目标。[日历 PR #851](https://github.com/Closure-RIIC/RIIC-Web/pull/851) 是独立工作，尚未接到本助手。
5. **P3 / P4 分发与常驻。** P3 涵盖 Windows 安装包、BYOK、本地 SQLite、网页账号互通、云端能力授权及 MAA/Mower 执行回执。P4 再做常驻调度、预算限制、目标取消、MCP 和多游戏扩展。当前源码还引用仓库里的图鉴和图片，单独复制实验文件夹不足以分发。

## 尚待决定

桌面壳选 Electron 或 Tauri + Node Sidecar；首版云端是否提供积分模型代理；跨游戏数据何时预留 game_id；首个 MAA/Mower 版本与授权粒度。上述都属于方案选项，当前没有定案。

## 原始依据与代码入口

- 《管家 Agent 技术架构选型与演进方案》重点看第 4 节双端架构、第 5 节里程碑和第 6 节待定事项。
- 《多源融合数据底座与活动日历》重点看 §5.2 和 P2 主线 B，定义 Agent 所需的确定性工具和确认写入流程。
- [网站现有 Agent 服务端](../../apps/arknights/src/server/agent/) · [本地干员与基建技能图鉴](../../packages/arknights-domain/src/generated/arkntools/) · [原型依赖与运行命令](package.json)。
