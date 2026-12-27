import { build } from 'vite';
import { cpus } from 'node:os';
import { performance } from 'node:perf_hooks';

const bundle = await build({
  configFile: false, mode: 'production', logLevel: 'error',
  build: {
    write: false, target: ['es2021', 'chrome100', 'safari13'], minify: 'esbuild',
    lib: { entry: 'src/utils/proceduralTheme.ts', formats: ['es'] },
  },
});
const { code } = bundle[0].output[0];
const { generateTheme } = await import('data:text/javascript;base64,' + Buffer.from(code).toString('base64'));
const samples = [];
let failures = 0;
const start = performance.now();
generateTheme(42);
const first = performance.now() - start;
for (let seed = 0; seed < 10500; seed++) {
  const before = performance.now();
  const theme = generateTheme(seed);
  const elapsed = performance.now() - before;
  if (theme.style === 'fallback') failures++;
  if (seed >= 500) samples.push(elapsed);
}
samples.sort((a, b) => a - b);
const p = percent => samples[Math.ceil(samples.length * percent / 100) - 1];
console.log(cpus()[0].model, process.version, 'production, ms', {
  first, n: samples.length, p50: p(50), p95: p(95), p99: p(99), failures,
});
if (p(95) > 5 || failures > 0) process.exitCode = 1;
