# Aside

一款面向长回答阅读的 Mac 桌面 Agent 客户端。选中回答中的一句、一段或代码，在原文旁展开独立讨论。

Aside 使用 Electron + React，通过 stdin/stdout JSON-RPC 连接本机 `codex app-server`，沿用 Codex 登录、模型配置和 Agent 运行层。界面中的回答来自 Codex；浏览器独立预览不提供模拟 AI 回复。

## 启动

要求 macOS Apple Silicon、Node.js 22+、已安装并登录的 Codex CLI。本版按 **Codex 0.174.0** 的实际协议适配；其他版本需要重新验证。

```bash
npm install
codex login
npm run desktop
```

App 首次打开即可在普通对话中提问；「新对话」和 `⌘ N` 直接新建普通对话。需要处理项目文件时，点击「添加工作目录」，或在已有目录旁点击加号。默认查找 `/opt/homebrew/bin/codex` 和 `/usr/local/bin/codex`，其他位置可在左下角设置中填写绝对路径。版本检查和进程启动共用 PATH，支持从 Finder 打开 npm 安装的 Codex。

开发运行：

```bash
npm run desktop:dev
```

开发模式使用 `127.0.0.1:4174` 和项目内 `.aside-dev-data/`，正式 App 的 Aside 数据位于 `~/Library/Application Support/Aside/`。Codex 自己的会话、认证和配置仍由 Codex 管理。

## 工作方式

- 左侧分别显示普通对话和本地工作目录中的对话；顶部选择模型和推理强度。普通对话使用 App 数据目录下的专用空目录，无需先选择项目。
- 中间阅读主对话，底部固定输入。选中文本后可「问 AI」「解释一下」「举例」。
- 右侧每条讨论独立多轮、草稿和历史分别保存；原文高亮与边缘标记可重开。
- 讨论每次发送时取主对话已完成历史的固定快照，同步新增内容，并附上固定版本的完整回答与选文。评论自身历史由独立 Codex thread 延续。
- 主对话生成期间，评论只继承此前已完成的轮次。后续更新到下一次追问才同步。
- 重新生成主回答时保留旧版本和未发送草稿；旧评论继续引用旧版，可主动定位。旧回答的展开状态随阅读位置保存，正常退出再打开仍可继续阅读。没有隐式回写主回答的操作。
- 展开或收起辅助栏不改变桌面正文宽度；回复流式生成不自动滚动正文。「回到最新」由用户主动点击。
- 默认「只读」使用禁写且禁止 Shell 网络的沙箱，并关闭 MCP、Apps、插件、Hooks、浏览器和桌面操作。选择「执行」后允许写入工作目录；扩大权限的请求显示在相应对话中。
- Aside 启动 Codex 时设置 `thread_unload_delay_secs=0`。只读与执行切换时先释放当前 thread，等待 Codex 确认会话关闭，再由另一进程恢复同一 thread；对话历史保留，其他讨论继续运行。
- 同一个工作目录只允许一个修改任务。独立 thread 共享当前工作目录，不会复制或恢复文件。
- 文件栏预览当前目录的文本；Diff 显示 Agent 的文件差异；终端和工具详情使用覆盖面板。
- 回答中的链接可点击：网页链接在浏览器打开，本地文件链接弹出「保存文件」窗口，可将 PPT 等产物另存到指定位置。支持绝对路径、相对路径和 `file://`，源文件须位于对应工作目录内；选中文字不会触发下载。
- 支持停止任务、图片输入、审批与询问卡片、登录入口、Markdown 导出、深色外观。

## 构建和验证

```bash
npm run build
npm run test:integration
npm run package
```

`build` 生成 `dist/`、`dist-desktop/` 和独立界面预览 `ui-preview.html`。`package` 生成 Mac arm64 App / ZIP，输出到 `release/`；`package:dmg` 可另行生成 DMG。打包命令明确禁用自动发布。这是本地开发版本，未做 Apple 开发者签名或公证。

`test:integration` 使用显式测试替身验证 RPC、上下文、持久化、版本和权限，不调用模型。真实 Codex 验证脚本为 `scripts/verify-live.mjs`；先用 `scripts/probe-codex.mjs` 创建工作区内的隔离测试数据目录。测试目录和认证文件均已加入 `.gitignore`，不会进入应用包。

Mac 分发包位于 `release/Aside-0.2.7-arm64-mac.zip`，解压后打开 `Aside.app`，也可将它拖到「应用程序」。

## 本版边界

- 不承诺与官方 Codex 客户端的所有界面功能一致。快捷命令、Skills/MCP 管理界面、语音、实时会话、跨设备同步尚未实现。
- 当前 Markdown 转成结构化可选文本；代码和表格保留等宽内容。图片输入传递文件，回答中的图片暂不渲染。
- 只读模式关闭可能产生外部副作用的集成；执行模式沿用用户 Codex 配置。MCP 信息请求支持问答及 JSON 表单，未支持的服务端请求明确返回错误。
- Aside 保存完整对话文本，工具输出每项最多 1 MB。送给模型的有效历史仍受 Codex 上下文窗口和压缩影响。
- 原文引用、会话映射采用串行原子 JSON 存储并保留上一份备份；草稿、外观、阅读位置和旧回答展开状态由主进程接收，正常退出时写入 `ui-state.json`，重开时优先恢复。已有本地网页存储自动迁入这条保存路径。
- 不内置 Codex 二进制或登录凭据。分发后的 App 需要目标机器上可用的 Codex 登录。

实现结构与交互约束见 [UI_design.md](UI_design.md)。
# aside-ai
