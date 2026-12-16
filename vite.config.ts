import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// One id per build. It is compiled into the app and also published as version.json, so open tabs can tell
// that a newer version has been deployed.
const buildId = String(Date.now());

// Shown in the side menu. Bumped with every release (see CLAUDE.md).
const appVersion: string = JSON.parse(readFileSync(path.join(__dirname, 'package.json'), 'utf8')).version;

// Builds older than this must refresh on their own. Set with `npm run urgent`.
const urgentSince: number = JSON.parse(readFileSync(path.join(__dirname, 'urgent-update.json'), 'utf8')).since;

export default defineConfig({
  // Vercel serves the app at the root; GitHub Pages serves it at https://<user>.github.io/LoanTracker/
  base: process.env.VERCEL ? '/' : '/LoanTracker/',
  define: { __BUILD_ID__: JSON.stringify(buildId), __APP_VERSION__: JSON.stringify(appVersion) },
  plugins: [
    react(),
    {
      name: 'version-file',
      apply: 'build',
      generateBundle() {
        this.emitFile({ type: 'asset', fileName: 'version.json', source: JSON.stringify({ id: buildId, urgentSince }) });
      },
    },
  ],
  resolve: {
    alias: { '@': path.resolve(__dirname, 'src') },
  },
});
