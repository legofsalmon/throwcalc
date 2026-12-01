import { defineConfig } from 'vite';

// Relative base so the build can be hosted from any path (GitHub Pages, a
// sub-folder on a show laptop, etc.).
export default defineConfig({
  base: './',
  build: { target: 'es2022', chunkSizeWarningLimit: 1200 },
  test: { include: ['tests/**/*.test.ts'] },
} as any);
