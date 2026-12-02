import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { defineConfig } from 'vite';

/**
 * Writes sw.js with the full list of built files and a version made from their names and contents,
 * so every deploy is saved for offline use as one complete set.
 */
function offlinePlugin() {
  return {
    name: 'throwcalc-offline',
    apply: 'build' as const,
    generateBundle(_opts: unknown, bundle: Record<string, { type: string; fileName: string; code?: string; source?: string | Uint8Array }>) {
      const hash = createHash('sha256');
      const files = ['./'];
      for (const f of Object.values(bundle).sort((a, b) => a.fileName.localeCompare(b.fileName))) {
        if (f.fileName.endsWith('.map')) continue;
        files.push('./' + f.fileName);
        hash.update(f.fileName).update(f.type === 'chunk' ? f.code ?? '' : f.source ?? '');
      }
      for (const name of readdirSync('public').sort()) {
        files.push('./' + name);
        hash.update(name).update(readFileSync('public/' + name));
      }
      hash.update(readFileSync('index.html'));
      const source = readFileSync('src/sw.js', 'utf8')
        .replace('__VERSION__', hash.digest('hex').slice(0, 12))
        .replace('__FILES__', JSON.stringify(files));
      (this as any).emitFile({ type: 'asset', fileName: 'sw.js', source });
    },
  };
}

// Relative base so the build can be hosted from any path (GitHub Pages, a
// sub-folder on a show laptop, etc.).
export default defineConfig({
  base: './',
  plugins: [offlinePlugin()],
  build: { target: 'es2022', chunkSizeWarningLimit: 1200 },
  test: { include: ['tests/**/*.test.ts'] },
} as any);
