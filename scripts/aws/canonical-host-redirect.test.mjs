import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'

const templateUrl = new URL('../../infra/aws/app/cloudfront/canonical-host-redirect.js.tftpl', import.meta.url)

const EDGE_HOST = 'd3prih0q6jofyr.cloudfront.net'
// Phase 1 of the domain move (seanshore.in canonical, seanshore.net beside it): also the rollback configuration of
// Phase 2. The tests below without a config use it.
const PHASE_1 = { canonical: 'seanshore.in', aliases: ['seanshore.net'], redirects: [] }
// Phase 2 (owner-approved 12 Dec): seanshore.net canonical; seanshore.in stays on the distribution and its pages
// redirect to seanshore.net, except /api/* on its apex (edge.tf: site_alias_hosts, site_redirect_hosts).
const PHASE_2 = { canonical: 'seanshore.net', aliases: ['seanshore.in'], redirects: ['seanshore.in'] }

async function loadHandler({ redirectEdgeHost, config = PHASE_1 }) {
  const template = await readFile(templateUrl, 'utf8')
  const placeholders = template.match(/\$\{[^}]+\}/g) ?? []
  assert.deepEqual(
    [...new Set(placeholders)].sort(),
    ['${alias_hosts}', '${canonical_host}', '${edge_host}', '${redirect_edge_host}', '${redirect_hosts}'],
    'the template must expose exactly the placeholders edge.tf renders',
  )
  const code = template
    .replaceAll('${canonical_host}', config.canonical)
    // edge.tf renders jsonencode(local.site_alias_hosts) and jsonencode(local.site_redirect_hosts).
    .replaceAll('${alias_hosts}', JSON.stringify(config.aliases))
    .replaceAll('${redirect_hosts}', JSON.stringify(config.redirects))
    .replaceAll('${edge_host}', EDGE_HOST)
    .replaceAll('${redirect_edge_host}', String(redirectEdgeHost))
  // CloudFront Functions expose a global `handler`; evaluate the rendered script the same way.
  return new Function(`${code}\nreturn handler;`)()
}

function event(host, uri, querystring = {}) {
  return {
    version: '1.0',
    context: { eventType: 'viewer-request' },
    viewer: { ip: '198.51.100.1' },
    request: {
      method: 'GET',
      uri,
      querystring,
      headers: host ? { host: { value: host } } : {},
      cookies: {},
    },
  }
}

test('www.seanshore.in is redirected to the apex with path and query kept', async () => {
  const handler = await loadHandler({ redirectEdgeHost: false })
  const result = handler(event('www.seanshore.in', '/jobs', { search: { value: 'Chief Engineer' }, page: { value: '2' } }))
  assert.equal(result.statusCode, 301)
  assert.equal(result.statusDescription, 'Moved Permanently')
  assert.equal(result.headers.location.value, 'https://seanshore.in/jobs?search=Chief%20Engineer&page=2')
  assert.equal(result.headers['cache-control'].value, 'public, max-age=3600')
})

test('www redirects apply to every path, including /api and the root', async () => {
  const handler = await loadHandler({ redirectEdgeHost: false })
  assert.equal(handler(event('www.seanshore.in', '/')).headers.location.value, 'https://seanshore.in/')
  assert.equal(handler(event('WWW.SEANSHORE.IN', '/api/health/phase4')).headers.location.value, 'https://seanshore.in/api/health/phase4')
  assert.equal(handler(event('www.seanshore.in:443', '/help')).headers.location.value, 'https://seanshore.in/help')
})

test('the canonical host and unknown hosts pass through untouched', async () => {
  const handler = await loadHandler({ redirectEdgeHost: false })
  for (const host of ['seanshore.in', 'SEANSHORE.IN', 'example.com', undefined]) {
    const incoming = event(host, '/profile', { tab: { value: 'passport' } })
    assert.equal(handler(incoming), incoming.request)
  }
})

test('the cloudfront.net host keeps working while the edge redirect is disabled', async () => {
  const handler = await loadHandler({ redirectEdgeHost: false })
  for (const uri of ['/', '/home', '/api/payments/cashfree/webhook', '/api/billing/cashfree/webhook']) {
    const incoming = event(EDGE_HOST, uri)
    assert.equal(handler(incoming), incoming.request)
  }
})

test('with the edge redirect enabled, cloudfront.net pages redirect but /api/* keeps answering', async () => {
  const handler = await loadHandler({ redirectEdgeHost: true })
  assert.equal(handler(event(EDGE_HOST, '/home', { q: { value: 'x' } })).headers.location.value, 'https://seanshore.in/home?q=x')
  assert.equal(handler(event(EDGE_HOST, '/')).headers.location.value, 'https://seanshore.in/')
  for (const uri of ['/api', '/api/', '/api/payments/cashfree/webhook', '/api/billing/cashfree/webhook', '/api/realtime/ticket']) {
    const incoming = event(EDGE_HOST, uri)
    assert.equal(handler(incoming), incoming.request, `${uri} must not be redirected`)
  }
  // Only the exact /api segment is exempt; look-alike paths redirect.
  assert.equal(handler(event(EDGE_HOST, '/apiary')).statusCode, 301)
  // www keeps redirecting in this mode too.
  assert.equal(handler(event('www.seanshore.in', '/api/x')).statusCode, 301)
})

test('query strings survive: repeated keys, empty values, encoded octets and plus signs', async () => {
  const handler = await loadHandler({ redirectEdgeHost: false })
  const result = handler(event('www.seanshore.in', '/search', {
    tag: { value: 'a', multiValue: [{ value: 'a' }, { value: 'b c' }] },
    empty: { value: '' },
    encoded: { value: 'x%20y' },
    plus: { value: 'a+b' },
    'odd key': { value: 'v=1&w=2' },
  }))
  assert.equal(
    result.headers.location.value,
    'https://seanshore.in/search?tag=a&tag=b%20c&empty=&encoded=x%20y&plus=a+b&odd%20key=v%3D1%26w%3D2',
  )
  assert.equal(handler(event('www.seanshore.in', '/x', {})).headers.location.value, 'https://seanshore.in/x')
})

// Domain move (21 Nov live check after #562): the app picks the origin to send a visitor back to from
// x-sns-viewer-host (src/lib/site-url.ts), so the edge must never pass on what a browser sent in it.
test('x-sns-viewer-host is always the Host CloudFront answered on, never what the client sent', async () => {
  for (const redirectEdgeHost of [false, true]) {
    const handler = await loadHandler({ redirectEdgeHost })
    const faked = event('seanshore.in', '/auth/session-ended')
    faked.request.headers['x-sns-viewer-host'] = { value: 'seanshore.net' }
    assert.deepEqual(handler(faked).headers['x-sns-viewer-host'], { value: 'seanshore.in' })
    const plain = event('SEANSHORE.IN:443', '/home')
    assert.deepEqual(handler(plain).headers['x-sns-viewer-host'], { value: 'seanshore.in' })
    const api = event(EDGE_HOST, '/api/payments/cashfree/webhook')
    api.request.headers['x-sns-viewer-host'] = { value: 'seanshore.net' }
    assert.deepEqual(handler(api).headers['x-sns-viewer-host'], { value: EDGE_HOST })
    // No Host at all: the header is removed, never kept from the client.
    const hostless = event(undefined, '/home')
    hostless.request.headers['x-sns-viewer-host'] = { value: 'seanshore.net' }
    assert.equal(handler(hostless).headers['x-sns-viewer-host'], undefined)
    assert.ok(!('x-sns-viewer-host' in hostless.request.headers))
    // Redirects are unchanged and carry no such header.
    const www = event('www.seanshore.in', '/jobs')
    www.request.headers['x-sns-viewer-host'] = { value: 'seanshore.net' }
    const redirected = handler(www)
    assert.equal(redirected.statusCode, 301)
    assert.equal(redirected.headers.location.value, 'https://seanshore.in/jobs')
    assert.equal(redirected.headers['x-sns-viewer-host'], undefined)
  }
})

// Domain move, Phase 1 serve step: seanshore.net is served by the same distribution; www.seanshore.net goes to its
// own apex (not to seanshore.in), and the apex passes through with x-sns-viewer-host: seanshore.net.
test('www.seanshore.net is redirected to https://seanshore.net with path and query kept, for every path', async () => {
  for (const redirectEdgeHost of [false, true]) {
    const handler = await loadHandler({ redirectEdgeHost })
    const result = handler(event('www.seanshore.net', '/jobs', { search: { value: 'Chief Engineer' } }))
    assert.equal(result.statusCode, 301)
    assert.equal(result.headers.location.value, 'https://seanshore.net/jobs?search=Chief%20Engineer')
    assert.equal(result.headers['cache-control'].value, 'public, max-age=3600')
    assert.equal(handler(event('WWW.SEANSHORE.NET:443', '/')).headers.location.value, 'https://seanshore.net/')
    assert.equal(handler(event('www.seanshore.net', '/api/health/live')).headers.location.value, 'https://seanshore.net/api/health/live')
    // www.seanshore.in still goes to seanshore.in.
    assert.equal(handler(event('www.seanshore.in', '/x')).headers.location.value, 'https://seanshore.in/x')
  }
})

test('seanshore.net passes through and is named in x-sns-viewer-host, whatever the client sent', async () => {
  const handler = await loadHandler({ redirectEdgeHost: true })
  const incoming = event('seanshore.net', '/home')
  incoming.request.headers['x-sns-viewer-host'] = { value: 'seanshore.in' }
  const result = handler(incoming)
  assert.equal(result, incoming.request)
  assert.deepEqual(result.headers['x-sns-viewer-host'], { value: 'seanshore.net' })
  // Look-alike hosts are neither redirected nor treated as an alias.
  for (const host of ['wwwseanshore.net', 'www.seanshore.net.example.com', 'mail.seanshore.net']) {
    const other = event(host, '/home')
    assert.equal(handler(other), other.request, host)
  }
})

test('Phase 2: seanshore.in pages (www too) go to the same path and query on seanshore.net, in one hop', async () => {
  for (const redirectEdgeHost of [true, false]) {
    const handler = await loadHandler({ redirectEdgeHost, config: PHASE_2 })
    const page = handler(event('seanshore.in', '/jobs', { search: { value: 'Chief Engineer' }, page: { value: '2' } }))
    assert.equal(page.statusCode, 301)
    assert.equal(page.headers.location.value, 'https://seanshore.net/jobs?search=Chief%20Engineer&page=2')
    assert.equal(page.headers['cache-control'].value, 'public, max-age=3600')
    assert.equal(handler(event('seanshore.in', '/')).headers.location.value, 'https://seanshore.net/')
    assert.equal(handler(event('SEANSHORE.IN:443', '/help')).headers.location.value, 'https://seanshore.net/help')
    assert.equal(handler(event('seanshore.in', '/sitemap.xml')).headers.location.value, 'https://seanshore.net/sitemap.xml')
    assert.equal(handler(event('seanshore.in', '/apis')).headers.location.value, 'https://seanshore.net/apis')
    // www.seanshore.in goes straight to seanshore.net, never through seanshore.in; every path, /api included.
    assert.equal(handler(event('www.seanshore.in', '/jobs')).headers.location.value, 'https://seanshore.net/jobs')
    assert.equal(handler(event('www.seanshore.in', '/api/health/live')).headers.location.value, 'https://seanshore.net/api/health/live')
  }
})

test('Phase 2: /api/* on seanshore.in still answers there (payment webhooks), named in x-sns-viewer-host', async () => {
  const handler = await loadHandler({ redirectEdgeHost: true, config: PHASE_2 })
  for (const uri of ['/api', '/api/billing/cashfree/webhook', '/api/payments/razorpay/webhook', '/api/health/live']) {
    const request = handler(event('seanshore.in', uri))
    assert.equal(request.statusCode, undefined, uri)
    assert.equal(request.uri, uri)
    assert.equal(request.headers['x-sns-viewer-host'].value, 'seanshore.in')
  }
  const faked = event('seanshore.in', '/api/billing/cashfree/webhook')
  faked.request.headers['x-sns-viewer-host'] = { value: 'seanshore.net' }
  assert.equal(handler(faked).headers['x-sns-viewer-host'].value, 'seanshore.in')
})

test('Phase 2: seanshore.net is the main site; www.seanshore.net and cloudfront.net go to it', async () => {
  const handler = await loadHandler({ redirectEdgeHost: true, config: PHASE_2 })
  const page = handler(event('seanshore.net', '/jobs'))
  assert.equal(page.statusCode, undefined)
  assert.equal(page.headers['x-sns-viewer-host'].value, 'seanshore.net')
  assert.equal(handler(event('www.seanshore.net', '/help', { a: { value: '1' } })).headers.location.value, 'https://seanshore.net/help?a=1')
  assert.equal(handler(event(EDGE_HOST, '/help')).headers.location.value, 'https://seanshore.net/help')
  assert.equal(handler(event(EDGE_HOST, '/api/payments/cashfree/webhook')).statusCode, undefined)
  // Unknown hosts are left alone.
  assert.equal(handler(event('example.com', '/')).statusCode, undefined)
})

test('Phase 1 (the rollback): nothing redirects to seanshore.net and seanshore.in serves every page', async () => {
  const handler = await loadHandler({ redirectEdgeHost: true })
  assert.equal(handler(event('seanshore.in', '/jobs')).statusCode, undefined)
  assert.equal(handler(event('www.seanshore.in', '/jobs')).headers.location.value, 'https://seanshore.in/jobs')
  assert.equal(handler(event('seanshore.net', '/jobs')).statusCode, undefined)
})

