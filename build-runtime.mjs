import { writeFileSync } from 'node:fs'

// TypeScript currently emits CommonJS while the source package is ESM for tsx development.
// Mark only the generated dist subtree as CommonJS so `node dist/server.js` runs consistently.
writeFileSync(new URL('./dist/package.json', import.meta.url), `${JSON.stringify({ type: 'commonjs' }, null, 2)}\n`)
