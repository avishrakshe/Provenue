// Bundles the scheduled runner (and the holdco / relayer / auditor code plus workspace packages it
// imports) into one self-contained Node ESM function, then lays out a deployable folder:
//   .deploy/api/tick.js  +  .deploy/vercel.json  ->  `vercel deploy --prod` from .deploy
import { copyFileSync, mkdirSync, writeFileSync } from 'node:fs'
import { build } from 'esbuild'

mkdirSync('.deploy/api', { recursive: true })
mkdirSync('.deploy/public', { recursive: true })
await build({
  entryPoints: ['src/tick.ts'],
  outfile: '.deploy/api/tick.js',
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
copyFileSync('vercel.json', '.deploy/vercel.json')
writeFileSync('.deploy/package.json', JSON.stringify({ name: 'provenue-agents', private: true, type: 'module', engines: { node: '22.x' } }, null, 2))
writeFileSync('.deploy/public/robots.txt', 'User-agent: *\nDisallow: /\n')
