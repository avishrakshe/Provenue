// Checks that the AI Gateway is reachable (API key or Vercel OIDC token) and which model id works.
import { readFileSync } from 'node:fs'
import { generateText, Output } from 'ai'
import { z } from 'zod/v4'

for (const f of ['../../../.env', '../../../.env.local']) {
  try {
    for (const line of readFileSync(new URL(f, import.meta.url), 'utf8').split(/\r?\n/)) {
      const m = /^\s*([A-Z0-9_]+)\s*=\s*"?(.*?)"?\s*$/.exec(line)
      if (m && !line.trimStart().startsWith('#') && m[2] && process.env[m[1]!] === undefined) process.env[m[1]!] = m[2]
    }
  } catch {}
}
const candidates = (process.argv[2] ?? 'anthropic/claude-sonnet-5.5,anthropic/claude-sonnet-5,anthropic/claude-sonnet-4.5').split(',')
for (const model of candidates) {
  try {
    const { output } = await generateText({
      model,
      prompt: 'Return action "wait" and confidence 0.5.',
      output: Output.object({ schema: z.object({ action: z.string(), confidence: z.number() }) }),
    })
    console.log(`OK ${model}: ${JSON.stringify(output)}`)
    break
  } catch (e) {
    console.log(`FAIL ${model}: ${((e as Error).message.split('\n')[0] ?? '').slice(0, 200)}`)
  }
}
