import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { build } from 'vite';

// Single file for local inspection without a dev server or a Tauri build.
const result = await build({
  configFile: false,
  build: {
    write: false,
    lib: { entry: 'scripts/glass-lab/main.ts', formats: ['iife'], name: 'GlassLab' },
  },
});
const chunk = result[0].output.find(part => part.type === 'chunk' && part.isEntry);
const html = await readFile('scripts/glass-lab/index.html', 'utf8');
await mkdir('out/glass-lab', {recursive: true});
await writeFile('out/glass-lab/index.html', html.replace('<!-- bundle -->', () => '<script>' + chunk.code + '</script>'));
console.log('out/glass-lab/index.html');
