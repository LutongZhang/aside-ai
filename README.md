# Aside

[English](README.en.md) · [使用说明](docs/usage.md) · [贡献指南](CONTRIBUTING.md) · [更新记录](CHANGELOG.md)

一款 Mac 桌面 Agent 助手。在 Word、Excel、PowerPoint 旁展开独立讨论，让 AI 读取完整文件、直接编辑当前选区；也能在长回答旁追问，以及截图标红框后提问。

Aside 通过 stdin/stdout JSON-RPC 连接本机 `codex app-server`，复用 Codex 的登录、模型、工具和审批能力。支持本机 Codex、DeepSeek、千问 Qwen、智谱 GLM、Kimi 和自定义 Responses API 服务。

原创代码采用 [Apache-2.0](LICENSE)，版权声明见 [NOTICE](NOTICE)，第三方许可见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。

## 功能演示

选中长回答中的一段，在旁边继续讨论；AI 给出改写建议后，点击「应用到原文」，保留原回答和历史版本。

![长回答旁追问与改写](docs/demos/paragraph-discussion.gif)

在网页中选中一段文字，按 `⌘⇧Enter`，选择「新讨论」，再输入自己的问题。AI 结合网页正文，围绕选区回答。以下演示在 Chrome 的 MDN 页面上选中 CSS 盒模型说明，提问各层的含义与宽度计算。

![在网页选区旁提问](docs/demos/webpage-question.gif)

在 Office 中选中内容，按 `⌘⇧Enter`，选择继续或新建讨论，再输入要求。AI 使用整份文件的上下文，直接修改原文件。以下演示更新 Excel 数据、公式和原生图表。

助手打开后，网页和 Office 的稳定选区会自动更新「待发送引用」，点击助手输入问题会保留最后一次有效选区。发送时固定本轮引用；运行中选区变化只用于下一轮，追加指令仍使用本轮引用。跟随不会自动提问；截图和红框保持固定，需主动重新截图。

![在 Excel 旁直接编辑](docs/demos/office-editing.gif)

在目标窗口按 `⌘⇧2`，可标红框、输入问题，再按 `⌘Enter` 发送。截图提问需要支持图片输入的模型。

![截图标红框后提问](docs/demos/screenshot-question.gif)

## 安装与首次使用

当前支持 **Apple Silicon Mac、macOS 14+**。从 [Releases](https://github.com/LutongZhang/aside-ai/releases) 下载可用的 ZIP，解压后将 `Aside.app` 放入「应用程序」；没有发布包时，可按下面的步骤从源码构建。

安装包内置 Swift 系统桥、Python 和 xlwings 核心版。Office 编辑需要本机 Microsoft Office。**Codex CLI 需要自行安装**，本项目不附带账号或登录凭据。

默认先在终端安装并登录 Codex（npm 安装方式需要 Node.js 22+）：

```bash
npm install -g @openai/codex
codex login
codex login status
```

已经安装并登录 Codex 的用户可跳过以上步骤，Aside 复用本机登录。打开 App 后，在左下角设置中「保存并连接」，再从顶部选择当前账号可用的模型。

默认查找 `/opt/homebrew/bin/codex` 和 `/usr/local/bin/codex`。其他位置运行 `command -v codex`，将绝对路径填入设置中的「Codex 可执行文件」。自定义 `CODEX_HOME` 时，终端与 App 需使用同一认证目录。

Aside 中的「登录 ChatGPT」是备选登录入口，已在终端登录无需重复操作。使用其他模型服务时，在设置中填写 API Key 和模型，再「测试模型」；这些服务仍需要 Codex CLI 运行层，但无需 `codex login`。

普通聊天无需系统读取权限。文字选区、截图和 Office 自动化会按场景请求 macOS 权限；快捷键可在设置中修改。安装包目前使用临时签名，尚未经过 Apple Developer ID 签名和公证。首次打开及系统授权的说明见 [使用说明](docs/usage.md)。

## 从源码运行

需要 macOS 14+、Apple Silicon、Node.js 22+、Xcode Command Line Tools 和 [uv](https://docs.astral.sh/uv/getting-started/installation/)。模型功能另需 Codex CLI。

```bash
git clone https://github.com/LutongZhang/aside-ai.git
cd aside-ai
xcode-select --install  # 已安装 Command Line Tools 时跳过
npm ci
npm run desktop:dev
```

开发模式使用 `127.0.0.1:4174` 和项目内 `.aside-dev-data/`，与正式 App 的数据目录分开。可用 `ASIDE_UV` 指定 uv 的绝对路径。首次构建下载 Python 3.13.13 及固定版本的 xlwings 依赖，并编译 Swift 桥与 lxml；lxml 链接 macOS 系统库。

```bash
npm run build
npm run test:integration
npm run package
npm run verify:package
```

`build` 生成 `dist/`、`dist-desktop/` 和 `ui-preview.html`。`package` 输出 arm64 ZIP 到 `release/`；`package:dmg` 可生成 DMG。打包不会自动发布。浏览器预览只用于查看界面，不提供 Agent 运行能力。

CI 在 macOS arm64 上构建、运行集成测试并核对安装包。测试使用明确的 Codex 替身，不调用真实模型或 Office；真实服务与系统交互的验证需在配置好的 Mac 上执行。

## 数据与边界

对话、截图和配置保存在本机；发起任务时，相关内容会交给 Codex 和所选模型服务。API Key 使用 Electron `safeStorage` 加密保存。具体数据位置、发送范围和清理方式见 [隐私说明](PRIVACY.md)。

当前不支持 Windows、移动端、跨设备同步或 PDF 编辑。Office 需要有本地路径的 DOCX/XLSX/PPTX；CSV/HTML 使用独立工作区。模型能力、账号权益和工具可用性由所选服务与 Codex 配置决定。

更多说明：[使用说明](docs/usage.md) · [架构与交互](UI_design.md) · [发布流程](docs/releasing.md) · [安全报告](SECURITY.md) · [历史验证记录](docs/project-history.md)。
