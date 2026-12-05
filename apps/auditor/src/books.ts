/**
 * The Auditor's books live on HCS. Each revenue/cost row is one canonical message on the books topic;
 * every 20 rows of an agent, a Merkle root anchor message follows. Anyone can rebuild the books, the
 * P&L and the roots from the mirror node alone (the web Verify page does exactly that).
 */
import type { Client } from '@hiero-ledger/sdk'
import { type MirrorClient, publish } from '@provenue/hedera'
import { anchorMessage, BATCH_SIZE, batches, canonical, canonicalEntry, type LedgerEntry } from '@provenue/ledger'

export interface BookMessage {
  readonly type: 'provenue.books.entry'
  readonly v: 1
  readonly entry: LedgerEntry
}

export interface AnchorMsg {
  readonly type: 'provenue.books.batch'
  readonly agent: string
  readonly index: number
  readonly fromSeq: number
  readonly toSeq: number
  readonly root: string
  readonly count: number
}

export interface BooksState {
  entries: LedgerEntry[]
  anchors: (AnchorMsg & { hcsSequence: number })[]
  entryHcs: Map<number, number>
}

export async function readBooks(mirror: MirrorClient, topic: string, agent?: string): Promise<BooksState> {
  const msgs = await mirror.topicMessages(topic)
  const entries: LedgerEntry[] = []
  const anchors: BooksState['anchors'] = []
  const entryHcs = new Map<number, number>()
  for (const m of msgs) {
    let j: { type?: string } & Record<string, unknown>
    try {
      j = JSON.parse(m.text)
    } catch {
      continue
    }
    if (j.type === 'provenue.books.entry') {
      const e = (j as unknown as BookMessage).entry
      if (agent && e.agent !== agent) continue
      entries.push(e)
      entryHcs.set(e.seq, m.sequence)
    } else if (j.type === 'provenue.books.batch') {
      const a = j as unknown as AnchorMsg
      if (agent && a.agent !== agent) continue
      anchors.push({ ...a, hcsSequence: m.sequence })
    }
  }
  return { entries, anchors, entryHcs }
}

/** Serialised writer: assigns seq numbers and anchors full batches. */
export class BookKeeper {
  private queue: Promise<unknown> = Promise.resolve()
  private state: BooksState | null = null

  constructor(
    private readonly client: Client,
    private readonly mirror: MirrorClient,
    private readonly topic: string,
    readonly agent: string,
  ) {}

  async load(): Promise<BooksState> {
    this.state = await readBooks(this.mirror, this.topic, this.agent)
    return this.state
  }

  /** Publishes a non-ledger marker (e.g. a claim lock) to the books topic; readBooks ignores it. */
  async mark(msg: Record<string, unknown>): Promise<number> {
    return (await publish(this.client, this.topic, canonical(msg))).sequence
  }

  entries(): readonly LedgerEntry[] {
    return this.state?.entries ?? []
  }

  /** Records one row; returns the HCS sequence it landed at. Rows with the same tx id are not duplicated. */
  record(e: Omit<LedgerEntry, 'seq' | 'agent'>): Promise<{ entry: LedgerEntry; hcsSequence: number } | null> {
    const run = async () => {
      const st = this.state ?? (await this.load())
      if (st.entries.some((x) => x.hederaTxId === e.hederaTxId && x.kind === e.kind)) return null
      const seq = (st.entries.at(-1)?.seq ?? 0) + 1
      const entry = canonicalEntry({ ...e, seq, agent: this.agent })
      const msg = canonical({ type: 'provenue.books.entry', v: 1, entry })
      const p = await publish(this.client, this.topic, msg)
      st.entries.push(entry)
      st.entryHcs.set(seq, p.sequence)
      if (seq % BATCH_SIZE === 0) {
        const b = batches(st.entries, this.agent).at(-1)
        if (b && !st.anchors.some((a) => a.index === b.index)) {
          const ap = await publish(this.client, this.topic, anchorMessage(b))
          st.anchors.push({ type: 'provenue.books.batch', ...b, hcsSequence: ap.sequence })
        }
      }
      return { entry, hcsSequence: p.sequence }
    }
    const next = this.queue.then(run, run)
    this.queue = next.catch(() => undefined)
    return next
  }
}
