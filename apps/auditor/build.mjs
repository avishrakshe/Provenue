// Bundles the auditor (and the workspace TypeScript packages it imports) into one Node ESM function.
import { mkdirSync, writeFileSync } from 'node:fs'
import { build } from 'esbuild'

await build({
  entryPoints: ['src/vercel-entry.ts'],
  outfile: 'api/index.js',
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  sourcemap: false,
  // CJS dependencies (protobufjs, grpc) need require/__dirname inside an ESM bundle
  banner: {
    js: "import { createRequire as __cr } from 'module'; import { fileURLToPath as __fu } from 'url'; import { dirname as __dn } from 'path'; const require = __cr(import.meta.url); const __filename = __fu(import.meta.url); const __dirname = __dn(__filename);",
  },
  logLevel: 'info',
})

// static output dir required by the 'Other' framework preset (all routes rewrite to /api)
mkdirSync('public', { recursive: true })
writeFileSync('public/robots.txt', 'User-agent: *\nAllow: /\n')
