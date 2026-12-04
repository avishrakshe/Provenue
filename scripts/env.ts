import { existsSync, readFileSync } from 'node:fs'

/** Minimal .env loader (repo root). Does not override variables already set. */
export function loadEnv(path = new URL('../.env', import.meta.url)): void {
  if (!existsSync(path)) return
  for (const line of readFileSync(path, 'utf8').split(/\r?\n/)) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/.exec(line)
    if (!m || line.trimStart().startsWith('#')) continue
    const v = m[2]!.replace(/^['"]|['"]$/g, '')
    if (process.env[m[1]!] === undefined) process.env[m[1]!] = v
  }
}
