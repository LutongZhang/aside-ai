# Aside

[中文](README.md) · [Contributing](CONTRIBUTING.md) · [Privacy](PRIVACY.md) · [Changelog](CHANGELOG.md)

A macOS desktop Agent assistant for conversations alongside your work. Ask about
a selected paragraph, edit an open Word/Excel/PowerPoint file, or annotate a
window screenshot and discuss it.

While the assistant is open, stable webpage and Office selections automatically
update the next message's reference. Sending freezes that turn's context;
selection changes affect the next turn, and added instructions keep the running
turn's reference. Following never starts a model task. Screenshots and red boxes
stay fixed until you capture again.

Aside connects to your locally installed `codex app-server` over stdio JSON-RPC.
It reuses Codex authentication, tools and approval handling, and supports Codex,
DeepSeek, Qwen, GLM, Kimi and custom Responses API providers.

Original code: [Apache-2.0](LICENSE). See [NOTICE](NOTICE) and
[third-party notices](THIRD_PARTY_NOTICES.md).

## Install

Requires **Apple Silicon and macOS 14+**. Download an available ZIP from
[Releases](https://github.com/LutongZhang/aside-ai/releases), extract it and move
`Aside.app` to Applications. If no release is available, build from source.
Packages currently use ad-hoc signing and are not Apple notarized.

Codex CLI is installed separately. The default login flow is in your terminal:

```bash
npm install -g @openai/codex
codex login
codex login status
```

The npm installation requires Node.js 22+. Existing Codex users can skip these
steps. Aside reuses your local login; its “Login with ChatGPT” button is an
alternative entry point.

Open settings and save/connect. If Codex is outside `/opt/homebrew/bin/codex`
or `/usr/local/bin/codex`, enter the absolute path from `command -v codex`.
Use the same `CODEX_HOME` as your terminal if you customize it.

Other providers need an API key and a Responses-compatible endpoint. They still
use Codex CLI but do not require a ChatGPT login. “Test model” makes a real request.

## Use

- Select text in another app or Office and press `⌘⇧Enter`; choose an existing
  discussion or a new one, then enter your request.
- Press `⌘⇧2` to capture the target window, optionally draw red boxes, and send
  with `⌘Enter`. The selected model must support images.
- Select part of an Aside answer to open a discussion beside it. Applying a
  rewrite preserves the original answer and version history.

Shortcuts are configurable. Office editing requires Microsoft Office and macOS
Automation permission; screenshots require Screen Recording permission. Ordinary
chat does not need these permissions.

## Build

Requires macOS, Apple Silicon, Node.js 22+, Xcode Command Line Tools and
[uv](https://docs.astral.sh/uv/getting-started/installation/):

```bash
git clone https://github.com/LutongZhang/aside-ai.git
cd aside-ai
npm ci
npm run desktop:dev
```

```bash
npm run build
npm run test:integration
npm run package
npm run verify:package
```

The package contains the Swift bridge, portable Python and xlwings core, with PRO
excluded. lxml is compiled against macOS system libraries. Output is in `release/`;
packaging does not publish a release. Development data uses `.aside-dev-data/`.

Conversations and screenshots are stored locally; task context is sent through
Codex to your chosen provider. See [Privacy](PRIVACY.md) for details. Integration
tests use a Codex test double and do not establish real-model or Office compatibility.

Windows, mobile apps, cross-device sync and PDF editing are not implemented.
The UI and detailed [usage guide](docs/usage.md) are currently in Chinese.
