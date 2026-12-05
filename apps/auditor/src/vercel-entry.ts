// Vercel Node function: wraps the Hono app for the Node runtime. Bundled by build.mjs into api/index.js.
// Inside the function the request URL arrives as http://; x402 advertises the resource URL to the
// facilitator and the bazaar, so restore the public scheme (x-forwarded-proto) first.
import { handle } from '@hono/node-server/vercel'
import { Hono } from 'hono'
import app from './index'

const front = new Hono()
front.all('*', (c) => {
  const proto = c.req.header('x-forwarded-proto') ?? 'https'
  const url = new URL(c.req.url)
  if (url.protocol !== `${proto}:`) url.protocol = `${proto}:`
  const raw = c.req.raw
  const hasBody = raw.method !== 'GET' && raw.method !== 'HEAD'
  const init: RequestInit & { duplex?: 'half' } = {
    method: raw.method,
    headers: raw.headers,
    ...(hasBody ? { body: raw.body, duplex: 'half' } : {}),
  }
  return app.fetch(new Request(url, init), c.env)
})

export default handle(front)
