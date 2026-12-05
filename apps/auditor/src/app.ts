import { HTTPFacilitatorClient } from '@x402/core/server'
import { ExactHederaScheme } from '@x402/hedera/exact/server'
import { bazaarResourceServerExtension, declareDiscoveryExtension } from '@x402/extensions/bazaar'
import { paymentMiddleware, x402ResourceServer } from '@x402/hono'
import { type Context, Hono } from 'hono'
import { cors } from 'hono/cors'
import { pnl } from '@provenue/ledger'
import { DEFAULT_CONFIG, toJson } from '@provenue/analysis'
import { hashscanTopic, type MirrorClient } from '@provenue/hedera'
import { microsToUsd } from '@provenue/policy'
import { type Auditor, AuditError } from './audit'
import { type BookKeeper, readBooks } from './books'
import type { AuditorConfig } from './config'

const json = (c: { body: (b: string, s?: number, h?: Record<string, string>) => Response }, v: unknown, status = 200) =>
  c.body(toJson(v), status as 200, { 'content-type': 'application/json' })

export function buildApp(d: {
  cfg: AuditorConfig
  auditor: Auditor
  books: BookKeeper
  mirror: MirrorClient
  hbarUsdMicros: () => Promise<bigint>
}) {
  const { cfg, auditor, books, mirror } = d
  const app = new Hono()
  app.use('*', cors({ origin: '*', exposeHeaders: ['PAYMENT-REQUIRED', 'PAYMENT-RESPONSE', 'X-PAYMENT-RESPONSE'] }))

  const facilitator = new HTTPFacilitatorClient({ url: cfg.facilitatorUrl })
  const server = new x402ResourceServer(facilitator).register(
    cfg.network,
    new ExactHederaScheme({ defaultAssets: { [cfg.network]: { asset: cfg.usdc, decimals: 6 } } }),
  )
  // Bazaar: Blocky402 catalogs our paid endpoints so other agents can discover and buy audits.
  server.registerExtension(bazaarResourceServerExtension)

  // Book every settled payment as revenue. Our own wallets are booked as TEST (excluded from P&L).
  server.onAfterSettle(async (ctx) => {
    const r = ctx.result
    if (!r.success) return
    const req = ctx.requirements
    const payer = r.payer ?? 'unknown'
    const asset = req.asset === '0.0.0' ? 'HBAR' : req.asset
    const usd = asset === cfg.usdc ? BigInt(req.amount) : (BigInt(req.amount) * (await d.hbarUsdMicros())) / 100_000_000n
    const test = cfg.ownAccounts.includes(payer)
    await books
      .record({
        kind: 'revenue',
        network: cfg.network,
        hederaTxId: r.transaction,
        asset,
        amount: req.amount,
        usdMicros: usd.toString(),
        counterparty: payer,
        from: payer,
        to: req.payTo,
        memo: `${test ? 'TEST: ' : ''}x402 ${ctx.paymentPayload.resource?.url ?? 'audit'}`,
        ts: Math.floor(Date.now() / 1000),
        test,
      })
      .catch((e) => console.error('[auditor] could not book revenue', e))
  })

  const usdToUnits = (usd: number) => String(Math.round(usd * 1_000_000))
  const hbarPrice = (usd: number) => async () => {
    const per = await d.hbarUsdMicros()
    const tinybars = (BigInt(Math.round(usd * 1_000_000)) * 100_000_000n) / per
    return { asset: '0.0.0', amount: tinybars.toString() }
  }
  const accepts = (usd: number) => [
    { scheme: 'exact', network: cfg.network, payTo: cfg.accountId, price: { asset: cfg.usdc, amount: usdToUnits(usd) }, maxTimeoutSeconds: 180 },
    { scheme: 'exact', network: cfg.network, payTo: cfg.accountId, price: hbarPrice(usd), maxTimeoutSeconds: 180 },
  ]

  app.use(
    paymentMiddleware(
      {
        'GET /v1/audit/quick': {
          accepts: accepts(cfg.priceQuickUsd),
          description:
            'Provenue Proof-of-Real-Revenue audit: is your agent revenue real? Traces where every payer got its money, flags self-funded / related / round-trip / bot payers, returns verified external revenue + score, attested on HCS. 30-day window.',
          mimeType: 'application/json',
          serviceName: 'Provenue Auditor',
          tags: ['ai-agents', 'audit', 'revenue', 'x402', 'hcs', 'ens'],
          extensions: declareDiscoveryExtension({
            input: { account: '0.0.1234567' },
            inputSchema: {
              properties: {
                account: { type: 'string', description: 'Hedera account id 0.0.x or EVM address' },
                name: { type: 'string', description: 'ENS name of the agent (resolved live on ENSv2)' },
              },
            },
            output: { example: { report: { result: { verdict: 'REAL', authenticityScore: 91, verifiedShareBps: 9600 } }, hcs: { topic: '0.0.x', sequence: 1 } } },
          }),
        },
        'POST /v1/audit/deep': {
          accepts: accepts(cfg.priceDeepUsd),
          description:
            'Provenue Proof-of-Real-Revenue deep audit: up to 90 days and a wider funding graph. Returns verified external revenue, flags and score, attested on HCS.',
          mimeType: 'application/json',
          serviceName: 'Provenue Auditor',
          tags: ['ai-agents', 'audit', 'revenue', 'x402', 'hcs', 'ens'],
          extensions: declareDiscoveryExtension({
            bodyType: 'json',
            input: { account: '0.0.1234567', days: 90 },
            inputSchema: {
              properties: {
                account: { type: 'string' },
                name: { type: 'string' },
                days: { type: 'number', minimum: 1, maximum: 90 },
              },
            },
            output: { example: { report: { result: { verdict: 'FAKE', verifiedShareBps: 800 } } } },
          }),
        },
      } as never,
      server,
    ),
  )

  const handle = async (c: Context, body: { account?: string; name?: string; days?: number }, tier: 'quick' | 'deep') => {
    try {
      const days = tier === 'quick' ? 30 : Math.min(90, Math.max(1, Number(body.days ?? 90)))
      const out = await auditor.run({ account: body.account, name: body.name, days, tier })
      return json(c, out)
    } catch (e) {
      const status = e instanceof AuditError ? e.status : 502
      return json(c, { error: (e as Error).message }, status)
    }
  }

  app.get('/v1/audit/quick', (c) => handle(c, { account: c.req.query('account'), name: c.req.query('name') }, 'quick'))
  app.post('/v1/audit/deep', async (c) => handle(c, await c.req.json().catch(() => ({})), 'deep'))

  // Free: a stored report, straight from HCS.
  app.get('/v1/audit/:seq', async (c) => {
    const seq = Number(c.req.param('seq'))
    if (!Number.isInteger(seq) || seq < 1) return json(c, { error: 'id is the HCS sequence number' }, 400)
    const m = await mirror.topicMessage(cfg.attestTopic, seq)
    if (!m) return json(c, { error: 'not found' }, 404)
    return c.body(m.text, 200, { 'content-type': 'application/json', 'x-hcs-sequence': String(seq), 'x-hashscan': hashscanTopic(cfg.network, cfg.attestTopic, seq) })
  })

  app.get('/v1/books', async (c) => {
    const st = await readBooks(mirror, cfg.booksTopic, cfg.name)
    const p = pnl(st.entries)
    return json(c, {
      agent: cfg.name,
      topic: cfg.booksTopic,
      hashscan: hashscanTopic(cfg.network, cfg.booksTopic),
      pnl: { ...p, revenueUsd: microsToUsd(p.revenueUsdMicros), costUsd: microsToUsd(p.costUsdMicros), profitUsd: microsToUsd(p.profitUsdMicros) },
      entries: st.entries,
      anchors: st.anchors,
    })
  })

  app.get('/.well-known/agent.json', (c) =>
    c.json({
      name: cfg.name,
      description: 'Provenue Auditor: Proof-of-Real-Revenue audits for AI agent businesses on Hedera.',
      url: cfg.publicUrl,
      network: cfg.network,
      payTo: cfg.accountId,
      attestationSigner: auditor.signerAddress,
      /** Version of the audit method. A buyer holding a verdict from another version may want a fresh audit. */
      methodology: DEFAULT_CONFIG.version,
      topics: { books: cfg.booksTopic, attestations: cfg.attestTopic },
      skills: [
        { id: 'audit_quick', method: 'GET', path: '/v1/audit/quick?account=0.0.x|name=foo.eth', priceUsd: cfg.priceQuickUsd, payment: 'x402 exact (USDC or HBAR)' },
        { id: 'audit_deep', method: 'POST', path: '/v1/audit/deep', body: { account: '0.0.x', name: 'foo.eth', days: 90 }, priceUsd: cfg.priceDeepUsd, payment: 'x402 exact (USDC or HBAR)' },
        { id: 'report', method: 'GET', path: '/v1/audit/{hcsSequence}', priceUsd: 0 },
        { id: 'books', method: 'GET', path: '/v1/books', priceUsd: 0 },
      ],
      ens: cfg.name,
      directory: 'Blocky402 bazaar (x402 discovery)',
    }),
  )

  app.get('/health', (c) => c.json({ ok: true, network: cfg.network, account: cfg.accountId }))

  // The root is what a person reaches by clicking the ENS agent-endpoint[x402] record: say what this is.
  app.get('/', (c) => {
    const esc = (s: string) => s.replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[ch]!)
    const row = (call: string, price: string) => `<tr><td><code>${esc(call)}</code></td><td>${price}</td></tr>`
    return c.html(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(cfg.name)}: x402 audit API</title>
<style>body{font:16px/1.5 system-ui,sans-serif;max-width:720px;margin:48px auto;padding:0 20px;color:#222;background:#f3efe6}code{font-size:14px}td{padding:6px 12px 6px 0;vertical-align:top}a{color:#2f45c5}</style></head><body>
<h1>${esc(cfg.name)}</h1>
<p>Proof-of-Real-Revenue audits for AI agent businesses on Hedera. This is an <b>x402 API</b>: calls are paid per request (USDC or HBAR on ${esc(cfg.network)}), so it is meant for agents rather than browsers.</p>
<table>${row(`GET /v1/audit/quick?account=0.0.x | name=foo.eth`, `$${cfg.priceQuickUsd.toFixed(2)}`)}${row('POST /v1/audit/deep {account|name, days ≤ 90}', `$${cfg.priceDeepUsd.toFixed(2)}`)}${row('GET /v1/audit/{hcsSequence}', 'free')}${row('GET /v1/books', 'free')}</table>
<p>Machine-readable card: <a href="/.well-known/agent.json">/.well-known/agent.json</a> · Health: <a href="/health">/health</a> · Books and recent audits: <a href="https://hashscan.io/${cfg.network.split(':')[1]}/topic/${esc(cfg.booksTopic)}">HCS ${esc(cfg.booksTopic)}</a></p>
</body></html>`)
  })
  return app
}
