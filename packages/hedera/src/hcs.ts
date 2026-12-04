import {
  AccountId,
  Client,
  PrivateKey,
  TopicCreateTransaction,
  TopicMessageSubmitTransaction,
} from '@hiero-ledger/sdk'
import { type HederaNetwork, toMirrorTxId } from './ids'

export interface Operator {
  readonly network: HederaNetwork
  readonly accountId: string
  /** Hex ECDSA (0x...) or DER-encoded key string. */
  readonly privateKey: string
}

export function parseKey(k: string): PrivateKey {
  const s = k.trim()
  if (/^(0x)?[0-9a-f]{64}$/i.test(s)) return PrivateKey.fromStringECDSA(s.replace(/^0x/, ''))
  return PrivateKey.fromStringDer(s)
}

export function hederaClient(op: Operator): Client {
  const c = op.network === 'hedera:mainnet' ? Client.forMainnet() : Client.forTestnet()
  c.setOperator(AccountId.fromString(op.accountId), parseKey(op.privateKey))
  return c
}

export interface Published {
  readonly topicId: string
  readonly sequence: number
  readonly txId: string
}

/** Submits a message (auto-chunked up to 20 x 1 KB) and waits for consensus. */
export async function publish(client: Client, topicId: string, message: string): Promise<Published> {
  const tx = new TopicMessageSubmitTransaction().setTopicId(topicId).setMessage(message).setMaxChunks(40)
  const responses = await tx.executeAll(client)
  const first = responses[0]!
  const receipt = await first.getReceipt(client)
  return {
    topicId,
    sequence: Number(receipt.topicSequenceNumber?.toString() ?? '0'),
    txId: toMirrorTxId(first.transactionId.toString()),
  }
}

export async function createTopic(client: Client, memo: string, submitKey?: PrivateKey): Promise<string> {
  const tx = new TopicCreateTransaction().setTopicMemo(memo)
  if (submitKey) tx.setSubmitKey(submitKey.publicKey)
  const r = await (await tx.execute(client)).getReceipt(client)
  return r.topicId!.toString()
}
