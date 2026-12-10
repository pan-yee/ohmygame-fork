# OhMyGame Google AI Studio 插件（无侵入全模态适配）

在不修改任何 OhMyGame 原始源码的前提下，通过纯沙箱插件接入 **Google AI Studio**（`generativelanguage.googleapis.com`），只需填写**一个 API Key**，即可一站式解锁 Google Gemini 全家桶：

- **对话 / 文本（Gemini 4）**：`gemini-4-neon`、`gemini-4-carbon`、`gemini-4-hydrogen`、`gemini-4-argon`（并开启 `discoverModels`，支持动态拉取账号下全部 Gemini 模型）
- **生图（Nano Banana 系列）**：`gemini-nano-banana-3`（默认旗舰，支持 1K/2K/4K、原生透明背景与最多 14 张参考图）、`gemini-nano-banana-2.1`、`gemini-3.1-flash-image`（Nano Banana 2）、`gemini-3.1-flash-lite-image`、`gemini-3-pro-image`、`gemini-2.5-flash-image`
- **视频（Gemini Omni 1.2 Flash）**：`gemini-omni-1.2-flash`（原生音画同步，720p/1080p，16:9/9:16，4–15s，支持最多 6 张参考图及首尾帧过渡）
- **语音与音乐**：
  - `gemini-3.8-flash-tts` / `gemini-3.8-flash-lite-tts`（内置 30 种工作室音色 + 自定义音色 ID，WAV 输出）
  - `lyria-3.5` / `lyria-3-clip-preview`（完整音乐 / 30 秒音乐片段，MP3 / WAV 输出）

## 安全与无侵入说明

- 零原生代码（不需要 `native` / `processes` 权限），所有媒体请求均在 OhMyGame QuickJS 沙箱内通过 `host.fetch` 直连 `generativelanguage.googleapis.com`。
- API Key 由 OhMyGame 宿主安全保管并通过 `x-goog-api-key` 请求头自动注入，插件代码本身不可读取密钥。
- 与 [Antigravity 插件](../antigravity/README.md) 完美互补：安装后默认将 **生图（Nano Banana 3）、视频（Gemini Omni 1.2 Flash）、语音（Gemini 3.8 TTS）、音乐（Lyria 3.5）** 均设为 Google AI Studio 优先，同时保留 Antigravity 作为主对话与 Sealed 文本默认模型。

## 安装与配置

1. 前往 [Google AI Studio](https://aistudio.google.com/apikey) 创建 API Key。
2. 运行一键安装脚本：

```powershell
# 安装到网页开发模式（.data），并将图/视频/语音默认优先设为 Google AI Studio
node --conditions=ohmygame-source --import tsx plugins/google-ai-studio/setup.ts

# 或安装到 Electron 桌面版（%APPDATA%\OhMyGame\data）
node --conditions=ohmygame-source --import tsx plugins/google-ai-studio/setup.ts --desktop

# 也可在安装时直接写入 API Key（或安装后在 OhMyGame 的 Settings → Providers → Google AI Studio 页面填写）
node --conditions=ohmygame-source --import tsx plugins/google-ai-studio/setup.ts --api-key YOUR_API_KEY

# 如希望保留已有媒体默认设置不覆盖，追加 --keep-existing-defaults
node --conditions=ohmygame-source --import tsx plugins/google-ai-studio/setup.ts --keep-existing-defaults

# 卸载
node --conditions=ohmygame-source --import tsx plugins/google-ai-studio/setup.ts --uninstall
```
