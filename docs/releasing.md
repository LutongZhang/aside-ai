# 发布流程

当前 ZIP 是 Apple Silicon macOS 14+ 的开发分发包，使用临时签名，没有 Developer ID 签名或 Apple 公证。普通分支 push 不发布安装包；版本标签或手动 Release workflow 只创建 **草稿 Release**。

## 本机准备

更新 `package.json` 与 lockfile 的版本、`CHANGELOG.md` 和 `docs/release-notes.md`，再验证：

```bash
npm ci
npm run package
npm run test:integration
npm run verify:package
cd release
shasum -a 256 ./*.zip > SHA256SUMS.txt
```

`verify:package` 检查 Apache 许可、第三方文本、PRO 排除、内置 Python 的可迁移性、lxml 系统库依赖和 App 签名。它不会启动 Office 或调用模型，不能代替用户流程验收。

使用隔离数据和公开样例核对首次打开、Codex 登录复用、一次实际模型请求、快捷键与 Office 编辑。不要将开发机器上的账号、密钥、应用数据或测试文档打进安装包。

CI 固定使用 uv 0.11.7，匹配当前 Python standalone 构建与许可文件。Python 或 uv 升级时，核对 `python/BUILD` 与 `third-party/python/provenance.json`，更新匹配的 python-build-standalone 原始许可文件。xlwings 或 lxml 升级时，重新检查模块排除与二进制依赖。完整许可集合位于 App 的 `Contents/Resources/app.asar` 内。

## GitHub 草稿

确认要发布的 commit 后，创建并推送与版本一致的标签，例如：

```bash
git tag v0.5.35
git push origin v0.5.35
```

这是发布者主动执行的操作。也可在 Actions 的 “Draft macOS release” 输入一个已存在的版本标签。workflow 会在 `macos-15` arm64 上构建、测试、生成 SHA256，并创建包含 ZIP、校验和与许可的草稿。审阅版本说明与附件后，再在 GitHub 手动发布。

仓库管理员需启用 Actions，并按需设置 main 分支保护及 CI 必须通过。安全报告入口需在仓库安全设置中启用 Private vulnerability reporting。

当前历史提交的作者/提交者元数据中包含公司邮箱。后续提交建议使用 GitHub 提供的公开 `noreply` 地址；改变 Git 配置不会移除旧历史。重写已公开历史会改变 commit 哈希并影响已有克隆，需由仓库拥有者另行决定。本次整理没有改写历史。

运行时 npm 依赖审计无已报告告警；打包工具链的 semver 范围解析告警通过限定 `app-builder-lib` 使用修复版本处理。开发工具链仍有 glob 路径忽略相关的中等告警及传递项；glob 跨主版本升级会改变旧打包器使用的 API，需跟踪兼容修复。这些开发工具不进入 App 的生产 npm 依赖。发布前应重新执行 `npm audit` 并核对当时的结果。

仓库 About 可使用：

> macOS Agent assistant for paragraph discussions, Office editing, and annotated screenshots.

建议 topics：`macos`、`electron`、`react`、`ai-assistant`、`codex`、`office`、`xlwings`。

## 正式 Apple 分发

正式签名需要发布者自己的 Apple Developer 账号和 Developer ID Application 证书，不能由开源代码自动提供。当前 workflow 不读取 Apple 凭据，也不会声称已经公证。

准备正式分发时，配置合适的 entitlements 与 hardened runtime，为 App、Swift 桥、Python 及扩展模块签名，再用 `xcrun notarytool` 提交并用 `xcrun stapler` 附加公证票据。通过独立 Mac 的 Gatekeeper 与系统权限验证后再发布。证书与公证凭据应放在 GitHub Secrets 或发布机钥匙串，不能提交到仓库。

官方参考：[GitHub runner 架构](https://docs.github.com/en/actions/reference/runners/github-hosted-runners) · [Apple 公证](https://developer.apple.com/documentation/security/notarizing-macos-software-before-distribution)。
