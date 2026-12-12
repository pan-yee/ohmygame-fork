# OhMyGame Antigravity 插件（无侵入适配）

在不修改任何 OhMyGame 原始源码的前提下，以纯插件方式接入你的 **Google Antigravity 会员**（`agy` CLI），并默认优先使用 **Gemini 4** 与 **Nano Banana 2**，无需额外购买 API Key。

## 提供的能力

1. **Antigravity Coding Agent（对话 + 全节点 Sealed 非对话模式）**
   - 通过官方 ACP 协议（`agy acp --process-per-session`）接入完整对话与 OhMyGame 工具桥接；`agy` 原生将 Gemini 4（`gemini-4-neon` / `gemini-4-carbon` / `gemini-4-hydrogen` / `gemini-pro-orchestrator-*`）排在最前面。
   - 通过 `sealed` 隔离模式（零工具的 `ohmygame-sealed` agent 定义），自动接管画布文本/文档/表格、项目命名、随机灵感、插件 `host.models` 与面板助手等全部非对话节点。
2. **Antigravity Image（Nano Banana 2 本地无 Key 生图）**
   - 插件在应用级宿主（`capabilities.sessions`）中自动启动仅监听本机 `127.0.0.1:43199` 的轻量桥接服务。
   - 直接调用你 Antigravity 会员自带的 `generate_image`（Nano Banana 2），支持自定义画幅比例（`AspectRatio`）与最多 14 张参考图（`ImagePaths`），且严格拒绝任何非生图工具权限请求。
3. **插件设置页实时状态与配额**
   - 在 **Plugins → Antigravity → Settings** 中可直接查看 `agy` 版本、本地 Nano Banana 2 桥接状态与 Gemini 5 小时 / 7 天剩余额度。

## 一键安装与启用

确保本机已安装并登录 `agy` CLI（如尚未登录可运行 `agy acp --login`）：

```powershell
# 为网页开发模式（默认 .data 目录）一键安装并设为 Gemini / Nano Banana 2 默认模型
node --conditions=ohmygame-source --import tsx plugins/antigravity/setup.ts

# 更新插件，保留现有默认模型与 Agent 权限模式
node --conditions=ohmygame-source --import tsx plugins/antigravity/setup.ts --plugin-only

# 若使用 Electron 桌面版（%APPDATA%\OhMyGame\data），追加 --desktop
node --conditions=ohmygame-source --import tsx plugins/antigravity/setup.ts --desktop

# 指定自定义数据目录
node --conditions=ohmygame-source --import tsx plugins/antigravity/setup.ts --data-dir <path>

# 卸载恢复
node --conditions=ohmygame-source --import tsx plugins/antigravity/setup.ts --uninstall
```

安装完成后直接启动 OhMyGame（`bun run dev` 或 `bun run dev:desktop`）即可使用。

## 仅用会员额度生图

当用户明确要求用 Google 会员生图时，插件附带的 Skill 会引导项目 Agent 在现有 `generate_image` 工具中指定 Antigravity Image。遇到登录、额度或本地桥接错误时，Skill 要求 Agent 报告失败并停止这次生成。Antigravity 本身的超额计费仍由 Google 账号设置控制。
