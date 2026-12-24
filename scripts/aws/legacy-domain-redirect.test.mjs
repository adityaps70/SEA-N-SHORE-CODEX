import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'

const templateUrl = new URL('../../infra/aws/app/cloudfront/legacy-domain-redirect.js.tftpl', import.meta.url)
// One hop (seaandshore_domain.tf: local.seaandshore_redirect_host = local.canonical_site_host): straight to the
// canonical domain, no longer via seanshore.in.
const HOST = 'seanshore.net'

async function loadHandler(host = HOST) {
  const template = await readFile(templateUrl, 'utf8')
  assert.deepEqual([...new Set(template.match(/\$\{[^}]+\}/g) ?? [])], ['${canonical_host}'])
  const code = template.replaceAll('${canonical_host}', host)
  return new Function(`${code}\nreturn handler;`)()
}

function event(host, uri, querystring = {}) {
  return {
    version: '1.0',
    context: { eventType: 'viewer-request' },
    viewer: { ip: '198.51.100.1' },
    request: { method: 'GET', uri, querystring, headers: host ? { host: { value: host } } : {}, cookies: {} },
  }
}

function location(result) {
  assert.equal(result.statusCode, 301)
  assert.equal(result.statusDescription, 'Moved Permanently')
  return result.headers.location.value
}

test('apex and www of the old domain both land on the new site home page', async () => {
  const handler = await loadHandler()
  assert.equal(location(handler(event('seaandshore.in', '/'))), `https://${HOST}/`)
  assert.equal(location(handler(event('www.seaandshore.in', '/'))), `https://${HOST}/`)
  assert.equal(location(handler(event('WWW.SEAANDSHORE.IN', '/index.php'))), `https://${HOST}/`)
  assert.equal(location(handler(event(undefined, '/index.html'))), `https://${HOST}/`)
})

test('the old FAQ location and its sub-pages go to the new help page', async () => {
  const handler = await loadHandler()
  for (const uri of ['/FAQs', '/FAQs/', '/FAQs/index.html', '/faqs/index.html', '/FAQs/membership.html']) {
    assert.equal(location(handler(event('seaandshore.in', uri))), `https://${HOST}/help`, uri)
  }
})

test('known old pages map to their new locations', async () => {
  const handler = await loadHandler()
  const expected = {
    '/about.php': '/about',
    '/contact.php': '/contact',
    '/help.php': '/help',
    '/help.html': '/help',
    '/legal.php': '/terms',
    '/terms-and-conditions.php': '/terms',
    '/privacy-policy.php': '/privacy',
    '/mentor.php': '/',
    '/photo-gallery.php': '/',
    '/pages/Jobs/JobListing.php': '/jobs',
    '/pages/CandidateSearch/CandidateListing.php': '/network',
    '/pages/CommunityMember/CommunityMembers.php': '/community',
    '/pages/Login/ClientLogin.php': '/auth/sign-in',
  }
  for (const [oldPath, newPath] of Object.entries(expected)) {
    assert.equal(location(handler(event('seaandshore.in', oldPath))), `https://${HOST}${newPath}`, oldPath)
  }
})

test('unknown paths keep the same path so the new site can answer or 404 nicely', async () => {
  const handler = await loadHandler()
  assert.equal(location(handler(event('seaandshore.in', '/help'))), `https://${HOST}/help`)
  assert.equal(location(handler(event('seaandshore.in', '/people/captain-jane'))), `https://${HOST}/people/captain-jane`)
  assert.equal(location(handler(event('seaandshore.in', '/Some/Old/Page.php'))), `https://${HOST}/Some/Old/Page.php`)
})

test('query strings are preserved on every redirect', async () => {
  const handler = await loadHandler()
  assert.equal(
    location(handler(event('seaandshore.in', '/pages/Jobs/JobListing.php', { search: { value: 'Chief Engineers' }, company: { value: 'AZA Shipping' } }))),
    `https://${HOST}/jobs?search=Chief%20Engineers&company=AZA%20Shipping`,
  )
  assert.equal(location(handler(event('seaandshore.in', '/', { ref: { value: 'a', multiValue: [{ value: 'a' }, { value: 'b' }] } }))), `https://${HOST}/?ref=a&ref=b`)
})

test('one hop: the old domain goes straight to the canonical domain, never through seanshore.in', async () => {
  const handler = await loadHandler()
  for (const host of ['seaandshore.in', 'www.seaandshore.in']) {
    const target = location(handler(event(host, '/faqs', { q: { value: '1' } })))
    assert.equal(target, 'https://seanshore.net/help?q=1')
    assert.ok(!target.startsWith('https://seanshore.in'), target)
  }
})
