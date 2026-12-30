import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';
import { viteSingleFile } from 'vite-plugin-singlefile';

/**
 * Builds the workbench into one self-contained `dist/panel.html`, which `dist/server.js` serves as is.
 * `npm run dev` proxies `/api` to a running server on 127.0.0.1:47700.
 */
export default defineConfig({
  plugins: [react(), viteSingleFile()],
  build: {
    outDir: '../dist',
    emptyOutDir: false,
    rollupOptions: { input: 'panel.html' },
  },
  server: {
    proxy: { '/api': 'http://127.0.0.1:47700' },
  },
});
