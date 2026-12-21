import { rmSync, writeFileSync } from 'node:fs'

const distDirectory = new URL('./dist', import.meta.url)

// `npm run build` starts with `--clean` so stale artifacts (including compiled
// test files from older builds) can never be picked up by test auto-discovery.
if (process.argv.includes('--clean')) {
  rmSync(distDirectory, { recursive: true, force: true })
} else {
  // TypeScript currently emits CommonJS while the source package is ESM for tsx development.
  // Mark only the generated dist subtree as CommonJS so `node dist/server.js` runs consistently.
  writeFileSync(new URL('./dist/package.json', import.meta.url), `${JSON.stringify({ type: 'commonjs' }, null, 2)}\n`)
}
