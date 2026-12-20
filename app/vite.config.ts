import { defineConfig } from 'vite';

export default defineConfig({
  clearScreen: false,
  server: { port: 47842, strictPort: true, watch: { ignored: ['**/src-tauri/**'] } },
  build: { target: 'chrome120', assetsInlineLimit: 0 },
});
