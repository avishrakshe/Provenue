import { afterEach, describe, expect, it } from 'vitest'
import { INFERENCE_FALLBACK_MODELS, loadConfig } from '../src/config'

const base = { AUDITOR_ACCOUNT_ID: '0.0.1', AUDITOR_PRIVATE_KEY: '0x01', HCS_BOOKS_TOPIC: '0.0.2', HCS_ATTEST_TOPIC: '0.0.3' }
const saved = { ...process.env }
afterEach(() => {
  process.env = { ...saved }
})

describe('inference models', () => {
  it('tries the configured models first, then the fallbacks, without duplicates', () => {
    Object.assign(process.env, base, { INFERENCE_MODEL: 'a/x, nvidia/nemotron-3-super-120b' })
    const m = loadConfig().inferenceModels
    expect(m.slice(0, 2)).toEqual(['a/x', 'nvidia/nemotron-3-super-120b'])
    expect(new Set(m).size).toBe(m.length)
    for (const f of INFERENCE_FALLBACK_MODELS) expect(m).toContain(f)
  })

  it('uses the fallbacks when nothing is configured', () => {
    Object.assign(process.env, base)
    delete process.env.INFERENCE_MODEL
    expect(loadConfig().inferenceModels).toEqual(INFERENCE_FALLBACK_MODELS)
  })
})
