import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// One id per build. It is compiled into the app and also published as version.json, so open tabs can tell
// that a newer version has been deployed.
const buildId = String(Date.now());

export default defineConfig({
  // Required for GitHub Pages: app is served at https://<user>.github.io/LoanTracker/
  base: '/LoanTracker/',
  define: { __BUILD_ID__: JSON.stringify(buildId) },
  plugins: [
    react(),
    {
      name: 'version-file',
      apply: 'build',
      generateBundle() {
        this.emitFile({ type: 'asset', fileName: 'version.json', source: JSON.stringify({ id: buildId }) });
      },
    },
  ],
  resolve: {
    alias: { '@': path.resolve(__dirname, 'src') },
  },
});
