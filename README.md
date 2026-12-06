# 可露希尔 · 明日方舟独立助手

Windows 本地原型。支持真实模型 BYOK、本地干员与基建技能图鉴、RIIC/MAA 知识检索、RIIC-Web 项目检索，以及明日方舟、MuMu 和 MAA 本机启动工具。

## 运行

需要 Node.js 22 或更新版本。

```powershell
npm ci
npm test
npm start
```

打开 <http://127.0.0.1:5218/>。模型密钥由 Windows DPAPI 加密并保存在当前用户本地，不写入仓库。

## 可选本地知识库

默认读取 `%USERPROFILE%\Documents\knowledge\RIIC-knowledge`。也可设置 `RIIC_BUTLER_KB_DIR` 指向自己的知识库；设置 `RIIC_PROJECT_DIR` 可让 `search_project` 检索另一个 RIIC-Web 工作树。

## 安全边界

启动工具只接受固定或本机选择的 `.exe` / `.lnk`。项目检索排除 `.env`、密钥、用户数据、构建产物和私有求解器。
