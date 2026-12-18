import { defineConfig } from 'vitest/config';

export default defineConfig({
  // 相對路徑：可直接部署到 GitHub Pages 的子路徑
  base: './',
  build: {
    target: 'es2022',
    chunkSizeWarningLimit: 800,
    rollupOptions: {
      output: {
        manualChunks: { three: ['three'] },
      },
    },
  },
  server: { host: '127.0.0.1', port: 5173 },
  test: { include: ['tests/**/*.test.ts'] },
});
