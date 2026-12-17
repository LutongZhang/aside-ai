import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
if (process.platform === 'darwin') {
  mkdirSync('dist-desktop/native', { recursive: true });
  const cache = mkdtempSync(join(tmpdir(), 'aside-swift-'));
  try {
    const result = spawnSync('/usr/bin/swiftc', [
      '-O', '-module-cache-path', cache,
      '-target', `${process.arch === 'arm64' ? 'arm64' : 'x86_64'}-apple-macosx14.0`,
      'desktop/native/main.swift', 'desktop/native/Assistant.swift', 'desktop/native/Office.swift', 'desktop/native/Window.swift', '-o', 'dist-desktop/native/aside-assistant',
      '-framework', 'AppKit', '-framework', 'ApplicationServices', '-framework', 'ScreenCaptureKit'
    ], { stdio: 'inherit' });
    if (result.status !== 0) process.exitCode = result.status ?? 1;
  } finally { rmSync(cache, { recursive: true, force: true }); }
}
