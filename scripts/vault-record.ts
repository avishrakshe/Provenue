/** Writes the live Deed Vault results (Sepolia) into deployments/vault-sepolia.json. */
import { readFileSync, writeFileSync } from 'node:fs'
import { createPublicClient, http, type PublicClient } from 'viem'
import { sepolia } from 'viem/chains'
import { EnsReader } from './ens-helpers'
import { loadEnv } from './env'

loadEnv()
const path = new URL('../deployments/vault-sepolia.json', import.meta.url)
const j = JSON.parse(readFileSync(path, 'utf8'))
const ens = new EnsReader(createPublicClient({ chain: sepolia, transport: http(process.env.SEPOLIA_RPC_URL) }) as PublicClient)
const tx = (h: string) => `https://sepolia.etherscan.io/tx/${h}`
j.links.guardBatch = j.links.guardBatch.endsWith('0x') ? 'configured in an earlier attempt of the same run (see vault txs on Etherscan)' : j.links.guardBatch
j.links.roleBatch = tx('0xf8250fb48c2c7eb4a18e688717475e423ed4796b581cc9724f1184c0a60b0885')
j.allowed = { request: 'holdco setText(agent-context) on the acquired name', tx: j.links.allowedSetText, agentContextNow: await ens.text(j.name, 'agent-context') }
j.rejectedOnChain = {
  holdcoNameTransfer: { tx: tx('0xc96d9b787c8fb8a175696693111b6834b2a8a1174a80572822f69ae8e2872d68'), status: 'reverted', error: 'NoPermission(0xa700c403865Bb980C89165d6eD9282928709164D)' },
  nonAllowlistedTarget: { tx: tx('0x1847d2006a84debde0bc63801b83898ffec03360a1827cc3ca6a8f8f8a279e67'), status: 'reverted', error: 'TargetNotWhitelisted(0xdC4a563d00F5c3012b699794eB9e13A561Be386F, 0xc7279f88)' },
}
j.delayedRelease = { tx: j.links.delayedRelease, status: j.pendingTimeLock?.status ?? 'PENDING', releaseTime: j.pendingTimeLock?.releaseTime }
writeFileSync(path, JSON.stringify(j, null, 2))
console.log(JSON.stringify({ allowed: j.allowed, rejectedOnChain: j.rejectedOnChain, delayedRelease: j.delayedRelease }, null, 2))
