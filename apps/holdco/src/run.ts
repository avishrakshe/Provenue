/**
 * holdco wired up through the Hedera Agent Kit: the provenue plugin is registered in the kit's
 * PluginRegistry and every action runs as one of its tools. Used by main.ts (local loop) and by the
 * scheduled cloud runner (apps/agents), which calls `once()` per tick.
 */
import { AccountId, Client, PrivateKey } from '@hashgraph/sdk'
import { PluginRegistry, type Plugin } from 'hedera-agent-kit'
import { holdcoClient } from './chain'
import { loadConfig } from './config'
import { deedsConfig, governDeeds } from './deeds'
import { cycle } from './loop'
import { makeCapabilities, provenuePlugin } from './plugin'
import { makeX402Llm } from './llm'
import { makeTreasury } from './treasury'

export function makeHoldco(log: (...a: unknown[]) => void = console.log) {
  const cfg = loadConfig()
  const hiero = holdcoClient(cfg)
  const caps = makeCapabilities(cfg, hiero)

  const k = cfg.privateKey.replace(/^0x/, '')
  const kitClient = (cfg.network === 'hedera:mainnet' ? Client.forMainnet() : Client.forTestnet()).setOperator(
    AccountId.fromString(cfg.accountId),
    /^[0-9a-f]{64}$/i.test(k) ? PrivateKey.fromStringECDSA(k) : PrivateKey.fromStringDer(k),
  )
  const plugin = provenuePlugin(caps)
  const registry = new PluginRegistry()
  registry.register(plugin as unknown as Plugin)
  const context = { accountId: cfg.accountId }
  const tools = registry.getTools(context).filter((t) => plugin.tools().some((p) => p.method === t.method))
  const run = async (method: string, args: unknown) => {
    const t = tools.find((x) => x.method === method)
    if (!t) throw new Error(`no tool ${method}`)
    return (await t.execute(kitClient, context, t.parameters.parse(args))) as { raw: unknown }
  }
  // holdco's own paid inference (x402), used when the AI Gateway is not configured or refuses the call
  const x402Llm = makeX402Llm(cfg)
  caps.x402Llm = x402Llm
  const treasury = makeTreasury(cfg, hiero, cfg.network === 'hedera:mainnet' ? 'https://mainnet.mirrornode.hedera.com' : 'https://testnet.mirrornode.hedera.com', x402Llm)
  const deeds = deedsConfig(process.env, cfg)
  log(`[holdco] ${cfg.name} on ${cfg.network} as ${cfg.accountId}; plugin "${plugin.name}" with ${tools.length} tools`)

  return {
    /** One acquisition cycle, then one treasury check. Throws on failure (the caller decides whether to keep going). */
    async once() {
      await cycle(caps, hiero, run, log)
      // the treasury is independent of acquisitions: its failure is logged, never fatal to the cycle
      await treasury.once(log).catch((e) => log(`[treasury] failed: ${(e as Error).message.split('\n')[0]}`))
      // the portfolio on Ethereum: holdco may only ASK its Bloxchain Deed Vault; a person approves
      await governDeeds(deeds, { hiero, mirror: caps.mirror, ens: caps.ens, relayerTopic: process.env.HCS_RELAYER_TOPIC?.trim() ?? '', marketTopic: cfg.marketTopic }, log).catch((e) =>
        log(`[deeds] failed: ${(e as Error).message.split('\n')[0]}`),
      )
    },
    treasury,
    close() {
      hiero.close()
      kitClient.close()
    },
  }
}
