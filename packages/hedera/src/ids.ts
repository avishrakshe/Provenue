export type HederaNetwork = 'hedera:mainnet' | 'hedera:testnet'

export const MIRROR_URL: Record<HederaNetwork, string> = {
  'hedera:mainnet': 'https://mainnet.mirrornode.hedera.com',
  'hedera:testnet': 'https://testnet.mirrornode.hedera.com',
}

export const HASHSCAN: Record<HederaNetwork, string> = {
  'hedera:mainnet': 'https://hashscan.io/mainnet',
  'hedera:testnet': 'https://hashscan.io/testnet',
}

/** `0.0.123@1700000000.000000001` (SDK) or `0.0.123-1700000000-000000001` (mirror) -> mirror form. */
export function toMirrorTxId(id: string): string {
  const at = /^(\d+\.\d+\.\d+)@(\d+)\.(\d+)$/.exec(id.trim())
  if (at) return `${at[1]}-${at[2]}-${at[3]!.padStart(9, '0')}`
  return id.trim()
}

/** Mirror form -> SDK form. */
export function toSdkTxId(id: string): string {
  const m = /^(\d+\.\d+\.\d+)-(\d+)-(\d+)$/.exec(id.trim())
  return m ? `${m[1]}@${m[2]}.${m[3]}` : id.trim()
}

export const hashscanTx = (network: HederaNetwork, txId: string) =>
  `${HASHSCAN[network]}/transaction/${toSdkTxId(txId)}`
export const hashscanTopic = (network: HederaNetwork, topicId: string, seq?: number) =>
  seq === undefined ? `${HASHSCAN[network]}/topic/${topicId}` : `${HASHSCAN[network]}/topic/${topicId}/message/${seq}`
export const hashscanAccount = (network: HederaNetwork, id: string) => `${HASHSCAN[network]}/account/${id}`
export const hashscanContract = (network: HederaNetwork, id: string) => `${HASHSCAN[network]}/contract/${id}`
