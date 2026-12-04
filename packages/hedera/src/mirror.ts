import type { MirrorAccount, MirrorLike, MirrorTx } from '@provenue/analysis'
import { type ChainTx } from '@provenue/ledger'
import { type HederaNetwork, MIRROR_URL, toMirrorTxId } from './ids'

export interface TopicMessage {
  readonly sequence: number
  readonly consensusTimestamp: string
  readonly payer: string
  /** Full message (chunks reassembled), UTF-8. */
  readonly text: string
}

interface RawTopicMessage {
  consensus_timestamp: string
  sequence_number: number
  message: string
  payer_account_id: string
  chunk_info?: { initial_transaction_id?: { account_id: string; transaction_valid_start: string }; number: number; total: number } | null
}

/** Hedera mirror-node REST client (read-only, no keys). */
export class MirrorClient implements MirrorLike {
  readonly base: string
  constructor(
    readonly network: HederaNetwork,
    base?: string,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {
    this.base = base ?? MIRROR_URL[network]
  }

  async get<T>(path: string): Promise<T | null> {
    const url = path.startsWith('http') ? path : `${this.base}${path}`
    for (let attempt = 0; attempt < 4; attempt++) {
      const res = await this.fetchImpl(url, { headers: { accept: 'application/json' } })
      if (res.status === 404 || res.status === 400) return null
      if (res.status === 429 || res.status >= 500) {
        await new Promise((r) => setTimeout(r, 400 * 2 ** attempt))
        continue
      }
      if (!res.ok) throw new Error(`mirror ${res.status} for ${path}`)
      return (await res.json()) as T
    }
    throw new Error(`mirror unavailable for ${path}`)
  }

  async transactions(
    account: string,
    opts: { fromTs?: number; toTs?: number; order: 'asc' | 'desc'; limit: number; maxPages?: number },
  ): Promise<MirrorTx[]> {
    const q = new URLSearchParams({ 'account.id': account, order: opts.order, limit: String(Math.min(100, opts.limit)) })
    let path = `/api/v1/transactions?${q}`
    if (opts.fromTs !== undefined) path += `&timestamp=gte:${Math.max(0, Math.floor(opts.fromTs))}`
    if (opts.toTs !== undefined) path += `&timestamp=lte:${Math.ceil(opts.toTs)}`
    const out: MirrorTx[] = []
    for (let page = 0; page < (opts.maxPages ?? 1) && path; page++) {
      const r = await this.get<{ transactions: MirrorTx[]; links?: { next?: string | null } }>(path)
      if (!r) break
      out.push(...r.transactions)
      path = r.links?.next ? r.links.next : ''
    }
    return out
  }

  account(id: string): Promise<MirrorAccount | null> {
    return this.get<MirrorAccount>(`/api/v1/accounts/${id}?transactions=false`)
  }

  async exchangeRate(): Promise<{ cent_equivalent: number; hbar_equivalent: number }> {
    const r = await this.get<{ current_rate: { cent_equivalent: number; hbar_equivalent: number } }>(
      '/api/v1/network/exchangerate',
    )
    if (!r) throw new Error('no exchange rate')
    return r.current_rate
  }

  /** EVM address (or alias) -> `0.0.x`. */
  async accountIdFor(evmOrId: string): Promise<string | null> {
    if (/^\d+\.\d+\.\d+$/.test(evmOrId)) return evmOrId
    const r = await this.account(evmOrId)
    return r?.account ?? null
  }

  async transaction(txId: string): Promise<(MirrorTx & { transfers?: MirrorTx['transfers'] }) | null> {
    const r = await this.get<{ transactions: MirrorTx[] }>(`/api/v1/transactions/${toMirrorTxId(txId)}`)
    return r?.transactions.find((t) => !('nonce' in t) || (t as { nonce?: number }).nonce === 0) ?? r?.transactions[0] ?? null
  }

  /** Net movements of a transaction for reconciliation (fee removed from the fee payer). */
  async chainTx(txId: string): Promise<ChainTx | null> {
    const tx = await this.transaction(txId)
    if (!tx) return null
    const payer = toMirrorTxId(txId).split('-')[0]
    const fee = BigInt(tx.charged_tx_fee ?? 0)
    const movements = [
      ...(tx.transfers ?? []).map((t) => ({
        account: t.account,
        asset: 'HBAR',
        amount: BigInt(t.amount) + (t.account === payer && BigInt(t.amount) < 0n ? fee : 0n),
      })),
      ...(tx.token_transfers ?? []).map((t) => ({ account: t.account, asset: t.token_id, amount: BigInt(t.amount) })),
    ]
    return { result: tx.result, movements }
  }

  /** All messages of a topic from `fromSeq`, with HCS chunks reassembled. */
  async topicMessages(topicId: string, fromSeq = 1, max = 2000): Promise<TopicMessage[]> {
    let path: string = `/api/v1/topics/${topicId}/messages?order=asc&limit=100&sequencenumber=gte:${fromSeq}`
    const raw: RawTopicMessage[] = []
    while (path && raw.length < max) {
      const r = await this.get<{ messages: RawTopicMessage[]; links?: { next?: string | null } }>(path)
      if (!r) break
      raw.push(...r.messages)
      path = r.links?.next ?? ''
    }
    const out: TopicMessage[] = []
    const pending = new Map<string, RawTopicMessage[]>()
    for (const m of raw) {
      const ci = m.chunk_info
      if (!ci || ci.total <= 1) {
        out.push({
          sequence: m.sequence_number,
          consensusTimestamp: m.consensus_timestamp,
          payer: m.payer_account_id,
          text: Buffer.from(m.message, 'base64').toString('utf8'),
        })
        continue
      }
      const key = `${ci.initial_transaction_id?.account_id}-${ci.initial_transaction_id?.transaction_valid_start}`
      const list = pending.get(key) ?? []
      list.push(m)
      pending.set(key, list)
      if (list.length === ci.total) {
        list.sort((a, b) => (a.chunk_info!.number - b.chunk_info!.number))
        const text = Buffer.concat(list.map((x) => Buffer.from(x.message, 'base64'))).toString('utf8')
        const first = list[0]!
        out.push({ sequence: first.sequence_number, consensusTimestamp: first.consensus_timestamp, payer: first.payer_account_id, text })
        pending.delete(key)
      }
    }
    return out
  }

  async topicMessage(topicId: string, seq: number): Promise<TopicMessage | null> {
    const msgs = await this.topicMessages(topicId, seq, 40)
    return msgs.find((m) => m.sequence === seq) ?? null
  }
}
