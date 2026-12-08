import { defineConfig } from 'vite';

// GitHub Pages 以 Repository 子路徑提供網站（https://<user>.github.io/<repo>/）。
// CI 會以 BASE_PATH=/<repo>/ 建置；本機未指定時使用相對路徑 './'，
// 讓 dist/ 放在任何子路徑下都能正確載入資源。
const base = process.env.BASE_PATH || './';

export default defineConfig({
  base,
  build: {
    target: 'es2022',
    sourcemap: false,
    chunkSizeWarningLimit: 900,
  },
  server: { host: true },
  preview: { host: true },
});
