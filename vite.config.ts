import { defineConfig } from 'vite';

export default defineConfig({
  esbuild: { include: /\.[cm]?[jt]sx?$/ },
  server: {
    watch: {
      ignored: [
        '**/.aside-*/**', '**/release/**', '**/dist/**',
        '**/dist-desktop/**', '**/ui-preview.html'
      ]
    },
    fs: {
      deny: ['.env', '.env.*', '*.{crt,pem}', '**/.git/**', '**/.aside-*/**']
    }
  }
});
