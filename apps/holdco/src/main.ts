import { AccountId, Client, PrivateKey } from '@hashgraph/sdk'
import { PluginRegistry, type Plugin } from 'hedera-agent-kit'
import { holdcoClient } from './chain'
import { loadConfig } from './config'
import { cycle } from './loop'
import { makeCapabilities, provenuePlugin } from './plugin'

const cfg = loadConfig()
const hiero = holdcoClient(cfg)
const caps = makeCapabilities(cfg, hiero)

// Agent Kit: the provenue plugin is registered in the kit's PluginRegistry and its tools run through it.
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

const once = process.argv.includes('--once')
const everySec = Number(process.env.HOLDCO_CYCLE_SECONDS ?? 120)
console.log(`[holdco] ${cfg.name} on ${cfg.network} as ${cfg.accountId}; plugin "${plugin.name}" with ${tools.length} tools`)
do {
  await cycle(caps, hiero, run).catch((e) => console.error('[holdco] cycle failed', e))
  if (!once) await new Promise((r) => setTimeout(r, everySec * 1000))
} while (!once)
hiero.close()
kitClient.close()
