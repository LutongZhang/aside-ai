# 贡献指南 / Contributing

欢迎提交可复现的问题、使用体验与范围明确的改进。可使用中文或英文，请遵守 [社区协作约定](CODE_OF_CONDUCT.md)。

先阅读 [README](README.md) 和 [架构与交互约束](UI_design.md)。涉及架构、交互或模型协议的较大变化，建议先开 Issue 说明用户场景和方案；小修复可以直接提交 PR。

## 开发与验证

在 Apple Silicon macOS 14+ 上准备 Node.js 22+、Xcode Command Line Tools 和 uv：

```bash
npm ci
npm run desktop:dev
```

开发数据位于 `.aside-dev-data/`。Codex 的登录与配置由 Codex 管理；涉及真实账号、Office 或系统权限的测试，请使用自己的隔离样例。

提交前运行：

```bash
npm run build
npm run test:integration
```

涉及打包、内置 Python、Swift 桥或第三方依赖时，还需：

```bash
npm run package
npm run verify:package
```

测试应验证用户可见行为和必要的失败路径。集成测试使用 Codex 替身；真实模型/Office 的验证结果请单独注明服务版本、操作步骤与实际结果。

## 变更范围与材料

保持改动聚焦，说明问题、修改后的行为和验证方法。行为或使用方式变化时同步文档；依赖变化时更新 lockfile 和第三方声明。

临时脚本、日志、截图、评测报告放在已忽略的 `exports/` 或 `ai-artifacts/`。不要提交登录文件、API Key、个人数据目录、私人 Office 文档或含敏感内容的截图。公开演示材料放在 `docs/`，先检查画面与权利归属。

安全问题按 [SECURITY.md](SECURITY.md) 处理，不在普通 Issue 中公开利用细节。

## 许可

提交贡献表示你有权提供这些内容，并同意以项目的 Apache-2.0 许可发布原创贡献。引入第三方代码时保留原版权与许可，并明确来源。无需另行签署 CLA。

The project accepts focused pull requests in Chinese or English. Run the build
and integration tests before submitting, and package verification when changing
distribution code. Contributions are provided under Apache-2.0; preserve
upstream notices for third-party material.
