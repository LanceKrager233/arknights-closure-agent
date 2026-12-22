# 可露希尔 · 明日方舟个人 AI Agent

开箱即用的明日方舟个人桌宠 Agent（Windows 桌面 / 本地 Web 工作台 + Stdio MCP 服务），将大模型推理、多层级长期记忆、嵌入式 MaaCore 控制、实时游戏监控小窗与开源明日方舟工具链融为一体。

---

## 快速开始（其他用户下载后直接使用）

1. **安装环境**：Node.js `>= 22.13`（推荐 Node 24；仅依赖 Python 3 + MAA 原生核心执行游戏内识别/挂机/抓屏，纯对话、查图鉴、公招与企鹅物流规划无需 Python）。
2. **安装依赖与启动**：
   ```powershell
   npm install
   npm start
   ```
   Windows 用户也可直接双击 [start-closure.bat](start-closure.bat) 自动完成依赖安装与启动。
3. **打开工作台与开箱体检**：
   - 访问 <http://127.0.0.1:5218/>（只监听本机回环地址，设置 `.env` 中 `RIIC_BUTLER_PORT` 可改端口）。
   - 点击侧栏或顶部的 **「环境体检」**，一键自动扫描本机 MAA、明日方舟客户端与 MuMu 模拟器入口，并配置真实大模型 Key（支持界面 DPAPI 加密或 `.env` `RIIC_MODEL` / `RIIC_API_KEY`）。
4. **整包便携迁移**：
   - 在 `.env` 中设置 `RIIC_BUTLER_DATA_DIR=./.closure-data` 后，角色档案、长期记忆、LibSQL 对话线程、MAA 缓存与作业文件将全部保存在同一目录内；亦可在「个人记忆」面板中一键导出/导入备份 JSON。

---

## 核心能力与开源架构

| 模块 | 采用开源栈 / 数据源 | 核心能力 |
| :--- | :--- | :--- |
| **HTTP 与流式网关** | `hono`, `@hono/node-server` | `POST /chat/stream` 实时 SSE 打字机流与工具进度，`/events` 后台实时推送 |
| **嵌入式 MAA 核心** | `MaaCore` (`asst` DLL) + [maa-engine.mjs](maa-engine.mjs) | 统一调用日常长草链、自动作战、PRTS Copilot 编号下载直跑、`Depot`/`OperBox`/`ReadSanity` 与 `inspect_maa_config` |
| **可移动监控小窗** | [screen-monitor.mjs](screen-monitor.mjs) + [maa-screen.py](maa-screen.py) | 界面内可拖拽、可折叠、可关闭的《明日方舟》监控浮窗：显示实时画面、MaaCore 识别框/动作状态、OCR 文字与紧急停止 |
| **多层级长期记忆** | `@mastra/memory`, `@mastra/libsql`, `MiniSearch`, OpenClaw `MEMORY.md` | Working Memory 个人档案 + SQLite 长期记忆库（重要度 × 时间衰减 × BM25 混合检索 + 去重合并）+ 行动日志自动沉淀 + 备份导出/导入 |
| **开源生态工具链** | Penguin Stats API v2 & MCP, PRTS Copilot (`prts.maa.plus`), `Kengxxiao/ArknightsGameData`, `croner` | 材料最省理智刷图排行、干员库比对抄作业、官方公招词条计算、北京时间 Croner 定时提醒与 6 分钟/点理智推算 |
| **MCP 双向生态** | `@mastra/mcp` (`MCPClient` & `MCPServer`) | 一键挂载企鹅物流官方 MCP 或自定义 HTTPS/Localhost MCP；`npm run mcp` 作为 Stdio MCP Server 接入 Codex/Claude/Cursor |
| **安全 Markdown UI** | `marked`, `dompurify` | 完整渲染 GFM 表格与代码块并严格 XSS 清洗 |

---

## 常用脚本

- `npm start`：启动本地助手服务端（<http://127.0.0.1:5218/>）
- `npm run mcp`：以 Stdio 模式启动 Closure MCP Server
- `npm run sync:gamedata`：从 `Kengxxiao/ArknightsGameData` 同步最新国服公开招募干员池到 `data/recruit-pool.json`
- `npm test`：运行单元测试套件（`node --test *.test.mjs`）
