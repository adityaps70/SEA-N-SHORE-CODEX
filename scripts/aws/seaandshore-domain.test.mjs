import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import { guardAction } from './guard-value.mjs'

const read = (path) => readFile(new URL(path, import.meta.url), 'utf8')

test('seaandshore.in has a guarded two-stage release path that copies the legacy zone exactly', async () => {
  const tf = await read('../../infra/aws/app/seaandshore_domain.tf')
  const script = await read('./seaandshore-domain.sh')
  const workflow = await read('../../.github/workflows/aws-seaandshore-domain.yml')
  const action = guardAction(await read('./seaandshore-domain-action.txt'))

  assert.ok(['plan', 'apply-once', 'one-hop-once'].includes(action), `Unexpected seaandshore domain action: ${action}`)

  // Stage switch defaults to off; stage B is a deliberate repository change.
  assert.match(tf, /variable "seaandshore_redirect_live" \{[\s\S]*?default\s*=\s*(true|false)/)

  // Every record observed on the old name servers (2026-09-29) is present with the same TTL/values.
  assert.match(tf, /seaandshore_legacy_ip\s*=\s*"216\.10\.253\.21"/)
  assert.match(tf, /seaandshore_legacy_ttl\s*=\s*21600/)
  assert.match(tf, /"seaandshore_mx"[\s\S]*?records = \["1 smtp\.google\.com\."\]/)
  assert.match(tf, /"seaandshore_txt"[\s\S]*?"v=spf1 include:_spf\.google\.com ~all",\s*"google-site-verification=bg3lvB1nw4ODMIG7ExwNWTI5t8zW8AkR0DexUVLD1H4",/)
  for (const record of ['seaandshore_mail_a', 'seaandshore_webmail_a', 'seaandshore_ns1_a', 'seaandshore_ns2_a']) {
    assert.match(tf, new RegExp(`"${record}"[\\s\\S]*?type\\s*=\\s*"A"[\\s\\S]*?records = \\[local\\.seaandshore_legacy_ip\\]`))
  }
  assert.match(tf, /"seaandshore_ftp_cname"[\s\S]*?type\s*=\s*"CNAME"[\s\S]*?records = \[local\.seaandshore_domain\]/)
  assert.match(tf, /"seaandshore_acme_challenge_txt"[\s\S]*?records = \["coLRxfhIhhYaWhwZE_BBLN8nw1jEVxQpbXTphW4vU1A"\]/)
  assert.match(tf, /"seaandshore_apex_a"[\s\S]*?records = var\.seaandshore_redirect_live \? null : \[local\.seaandshore_legacy_ip\]/)
  assert.match(tf, /"seaandshore_www"[\s\S]*?type\s*=\s*var\.seaandshore_redirect_live \? "A" : "CNAME"/)
  assert.match(tf, /"seaandshore_www_aaaa"[\s\S]*?depends_on = \[aws_route53_record\.seaandshore_www\]/)

  // Certificate + redirect-only distribution; no origin traffic beyond what CloudFront requires.
  assert.match(tf, /aws_acm_certificate" "seaandshore_edge"[\s\S]*?provider\s*=\s*aws\.us_east_1[\s\S]*?validation_method\s*=\s*"DNS"/)
  assert.match(tf, /aws_cloudfront_function" "legacy_domain_redirect"[\s\S]*?runtime = "cloudfront-js-2\.0"/)
  assert.match(tf, /legacy-domain-redirect\.js\.tftpl/)
  assert.match(tf, /aws_cloudfront_distribution" "seaandshore_redirect"/)
  assert.match(tf, /viewer_protocol_policy\s*=\s*"allow-all"/)
  assert.match(tf, /aws_acm_certificate\.seaandshore_edge\.status == "ISSUED"/)
  assert.doesNotMatch(tf, /web_acl_id/)

  // The guard: exact legacy snapshot, bounded stage transitions, saved-plan apply only.
  assert.match(script, /SEAANDSHORE_DOMAIN_EXPECTED_SHA/)
  assert.match(script, /plan\|apply-once/)
  assert.match(script, /LEGACY_IP="216\.10\.253\.21"/)
  assert.match(script, /Untracked public Route53 zone already exists/)
  for (const target of [
    'aws_route53_zone.seaandshore', 'aws_route53_record.seaandshore_mx', 'aws_route53_record.seaandshore_txt',
    'aws_route53_record.seaandshore_apex_a', 'aws_route53_record.seaandshore_www',
    'aws_acm_certificate.seaandshore_edge', 'aws_cloudfront_function.legacy_domain_redirect',
    'aws_cloudfront_distribution.seaandshore_redirect',
  ]) {
    assert.ok(script.includes(`  ${target}\n`), `missing target ${target}`)
  }
  assert.match(script, /differs from the legacy snapshot/)
  assert.ok(script.includes("actions in (['update'],['delete','create'],['create','delete'])"))
  assert.match(script, /unexpected seaandshore change/)
  assert.match(script, /DNS_PARITY_VERIFIED=true/)
  assert.match(script, /ROUTE53_NAME_SERVER=/)
  assert.match(script, /ACM_CERTIFICATE_STATUS=/)
  assert.match(script, /REDIRECT_PROBE=/)
  assert.match(script, /SEAANDSHORE_REDIRECT_LIVE_VERIFIED=true/)
  assert.match(script, /SEAANDSHORE_DOMAIN_PLAN_VERIFIED=true/)
  assert.match(script, /SEAANDSHORE_DOMAIN_PLAN_ONLY_NO_APPLY/)
  assert.match(script, /SEAANDSHORE_DOMAIN_APPLY_VERIFIED=true/)
  assert.doesNotMatch(script, /change-resource-record-sets/)
  assert.doesNotMatch(script, /update-distribution/)
  assert.doesNotMatch(script, /seanshore_domain\.tf/)

  assert.match(workflow, /name: AWS seaandshore\.in Legacy Domain/)
  assert.match(workflow, /Wait for exact-head AWS Infrastructure CI/)
  assert.match(workflow, /Guard legacy domain release against a moved branch/)
  assert.match(workflow, /environment:\s*staging/)
  assert.match(workflow, /SEAANDSHORE_DOMAIN_EXPECTED_SHA/)
  assert.match(workflow, /bash scripts\/aws\/seaandshore-domain\.sh/)
  assert.match(workflow, /apply-once is allowed only from an exact branch push/)
})

// --- One hop: seaandshore.in -> https://seanshore.net directly (one-hop-once) ----------------------------------------

const scriptText = readFileSync(new URL('./seaandshore-domain.sh', import.meta.url), 'utf8')
const templatePath = fileURLToPath(new URL('../../infra/aws/app/cloudfront/legacy-domain-redirect.js.tftpl', import.meta.url))
const rawTemplate = readFileSync(templatePath, 'utf8')
const render = (host) => rawTemplate.replaceAll('${canonical_host}', host)
const FUNCTION = 'aws_cloudfront_function.legacy_domain_redirect'

// The plan checker is the script's inline Python; run it exactly as the script does.
function checkerSource() {
  const start = scriptText.indexOf('python3 - "$WORK_DIR/plan.json" "$REDIRECT_LIVE"')
  assert.ok(start > 0, 'plan checker not found')
  const body = scriptText.indexOf("<<'PY'\n", start) + "<<'PY'\n".length
  return scriptText.slice(body, scriptText.indexOf('\nPY\n', body) + 1)
}

function functionState(host) {
  return {
    arn: 'arn:aws:cloudfront::310356785722:function/sea-n-shore-staging-legacy-domain-redirect',
    code: render(host),
    comment: 'seaandshore.in -> https://seanshore.in (301, old pages mapped, query kept)',
    etag: 'ETVPDKIKX0DER',
    id: 'sea-n-shore-staging-legacy-domain-redirect',
    key_value_store_associations: [],
    live_stage_etag: 'ETVPDKIKX0DER',
    name: 'sea-n-shore-staging-legacy-domain-redirect',
    publish: true,
    runtime: 'cloudfront-js-2.0',
    status: 'UNPUBLISHED',
  }
}

function oneHopChange({ before = {}, after = {}, actions = ['update'] } = {}) {
  const was = { ...functionState('seanshore.in'), ...before }
  const next = { ...functionState('seanshore.net'), ...after }
  delete next.etag
  delete next.live_stage_etag
  return { address: FUNCTION, mode: 'managed', type: 'aws_cloudfront_function', name: 'legacy_domain_redirect',
    change: { actions, before: was, after: next, after_unknown: { etag: true, live_stage_etag: true } } }
}

function runChecker(changes, action, live = 'true') {
  const dir = mkdtempSync(join(tmpdir(), 'seaandshore-plan-'))
  try {
    const planPath = join(dir, 'plan.json')
    writeFileSync(planPath, JSON.stringify({ resource_changes: changes }))
    return spawnSync('python3', ['-I', '-', planPath, live, templatePath, action, 'seanshore.net', 'seanshore.in'],
      { input: checkerSource(), encoding: 'utf8' })
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

function accepted(changes, action, live) {
  const result = runChecker(changes, action, live)
  assert.equal(result.status, 0, result.stderr)
  return result.stdout
}

function refused(changes, action, why, live) {
  const result = runChecker(changes, action, live)
  assert.notEqual(result.status, 0, `accepted ${why}`)
  assert.match(result.stderr, /SEAANDSHORE_DOMAIN_GUARD_REFUSED=/, why)
}

test('one hop: the function sends seaandshore.in straight to the canonical domain; nothing else in the config moves', async () => {
  const tf = await read('../../infra/aws/app/seaandshore_domain.tf')
  const edge = await read('../../infra/aws/app/edge.tf')
  assert.match(edge, /canonical_site_host = "seanshore\.net"/)
  assert.match(tf, /seaandshore_redirect_host = local\.canonical_site_host/)
  const fn = tf.slice(tf.indexOf('resource "aws_cloudfront_function" "legacy_domain_redirect"'))
  const fnBlock = fn.slice(0, fn.indexOf('\n}\n'))
  assert.match(fnBlock, /canonical_host = local\.seaandshore_redirect_host/)
  // The comment attribute is left as it was, so the plan changes only the code.
  assert.match(fnBlock, /comment = "seaandshore\.in -> https:\/\/seanshore\.in \(301, old pages mapped, query kept\)"/)
  assert.match(fnBlock, /publish = true/)
  // The distribution is untouched: same comment, same (unused) origin.
  const dist = tf.slice(tf.indexOf('resource "aws_cloudfront_distribution" "seaandshore_redirect"'))
  const distBlock = dist.slice(0, dist.indexOf('\n}\n'))
  assert.match(distBlock, /comment\s+= "Sea N Shore legacy domain redirect \(seaandshore\.in -> seanshore\.in\)"/)
  assert.match(distBlock, /domain_name = local\.old_domains_redirect_host/)
  // seanshore.in itself, the console redirect domains and the old-page map are not part of this change.
  assert.match(edge, /old_domains_redirect_host = "seanshore\.in"/)
  assert.match(edge, /site_redirect_hosts = \["seanshore\.in"\]/)
  assert.equal(render('seanshore.net').replace("'seanshore.net'", "'seanshore.in'"), render('seanshore.in'))
})

test('one hop: the plan checker accepts exactly the function code update, and only under plan or one-hop-once', () => {
  const planned = accepted([oneHopChange()], 'plan')
  assert.match(planned, /^SEAANDSHORE_ONE_HOP_PLANNED=seanshore\.in->seanshore\.net$/m)
  assert.match(planned, /^SEAANDSHORE_DOMAIN_CHANGE=aws_cloudfront_function\.legacy_domain_redirect\|update$/m)
  assert.match(planned, /^SEAANDSHORE_DOMAIN_CHANGE_COUNT=1$/m)
  assert.match(accepted([oneHopChange()], 'one-hop-once'), /^SEAANDSHORE_DOMAIN_CHANGE_COUNT=1$/m)
  // apply-once (the stage A/B path) may not apply it.
  refused([oneHopChange()], 'apply-once', 'the one-hop update under apply-once')
})

test('one hop: one-hop-once refuses anything but that single code update', () => {
  const distribution = { address: 'aws_cloudfront_distribution.seaandshore_redirect', mode: 'managed', change: { actions: ['update'], before: {}, after: {} } }
  const record = { address: 'aws_route53_record.seaandshore_mx', mode: 'managed', change: { actions: ['create'], before: null, after: {} } }
  refused([], 'one-hop-once', 'an empty plan')
  refused([oneHopChange(), distribution], 'one-hop-once', 'a distribution change next to it')
  refused([oneHopChange(), record], 'one-hop-once', 'a record next to it')
  refused([distribution], 'one-hop-once', 'a distribution change alone')
  refused([oneHopChange()], 'one-hop-once', 'stage A', 'false')
  refused([oneHopChange({ actions: ['delete', 'create'] })], 'one-hop-once', 'a replaced function')
  refused([oneHopChange({ after: { comment: 'seaandshore.in -> https://seanshore.net' } })], 'one-hop-once', 'a comment change')
  refused([oneHopChange({ after: { publish: false } })], 'one-hop-once', 'an unpublished update')
  refused([oneHopChange({ before: { publish: false } })], 'one-hop-once', 'a function that was not published')
  refused([oneHopChange({ after: { runtime: 'cloudfront-js-1.0' } })], 'one-hop-once', 'another runtime')
  refused([oneHopChange({ after: { key_value_store_associations: ['arn:aws:cloudfront::310356785722:key-value-store/x'] } })], 'one-hop-once', 'a key value store')
  refused([oneHopChange({ before: { code: render('seanshore.in').replace("'/faqs': '/help'", "'/faqs': '/'") } })], 'one-hop-once', 'live code that is not the seanshore.in template')
  refused([oneHopChange({ before: { code: render('seanshore.net') } })], 'one-hop-once', 'an update that is not from seanshore.in')
  refused([oneHopChange({ after: { code: render('seanshore.org') } })], 'one-hop-once', 'another target')
  refused([oneHopChange({ after: { code: render('seanshore.in') } })], 'one-hop-once', 'no code change')
  refused([{ ...oneHopChange(), address: 'aws_cloudfront_function.canonical_host_redirect' }], 'one-hop-once', 'another function')
})

test('one hop: the runner checks the live function, the unchanged distribution and the redirect end to end', async () => {
  const workflow = await read('../../.github/workflows/aws-seaandshore-domain.yml')
  assert.match(scriptText, /case "\$ACTION" in plan\|apply-once\|one-hop-once\) ;;/)
  assert.match(scriptText, /^REDIRECT_HOST="seanshore\.net"$/m)
  assert.match(scriptText, /^PREVIOUS_REDIRECT_HOST="seanshore\.in"$/m)
  // Stage B must already be in state, before anything is planned.
  const precondition = scriptText.indexOf('one-hop-once needs stage B in state')
  assert.ok(precondition > 0 && precondition < scriptText.indexOf('terraform -chdir="$APP_DIR" plan'))
  // The saved plan the checker passed is what is applied, from the exact branch head, with a state backup.
  const apply = scriptText.indexOf('terraform -chdir="$APP_DIR" apply -input=false -no-color "$WORK_DIR/seaandshore.tfplan"')
  assert.ok(apply > scriptText.indexOf('branch-head.sh refs/heads/feat/aws-native-phase-0-1') && apply > scriptText.indexOf('STATE_BACKUP_VERSION='))
  const block = scriptText.slice(scriptText.indexOf('if [[ "$ACTION" == one-hop-once ]]; then\n  python3'), scriptText.indexOf('ZONE_ID="$(jq'))
  assert.ok(block.length > 0 && scriptText.indexOf('ZONE_ID="$(jq') > apply)
  assert.match(block, /aws cloudfront get-function --name "\$FUNCTION_NAME" --stage LIVE/)
  assert.match(block, /cmp -s "\$WORK_DIR\/function-expected\.js" "\$WORK_DIR\/function-live\.js"/)
  assert.match(block, /\.Origins\.Items\[0\]\.DomainName == "seanshore\.in"/)
  assert.match(block, /\(\(\.Aliases\.Items \/\/ \[\]\) \| sort\) == \["seaandshore\.in","www\.seaandshore\.in"\]/)
  assert.match(block, /"https:\/\/\$DOMAIN\/faqs\?one_hop=\$STAMP"\)" == "301 https:\/\/\$REDIRECT_HOST\/help\?one_hop=\$STAMP"/)
  assert.match(block, /for host in "\$DOMAIN" "www\.\$DOMAIN"; do\n    for scheme in http https; do/)
  assert.match(block, /https:\/\/seanshore\.in\/help\?one_hop=\$STAMP"\)" == "301 https:\/\/\$REDIRECT_HOST\/help\?one_hop=\$STAMP"/)
  assert.match(block, /SEAANDSHORE_ONE_HOP_VERIFIED=true/)
  assert.doesNotMatch(block, /update-function|publish-function|update-distribution|change-resource-record-sets/)
  // The stage A/B checks now expect the new target too.
  assert.match(scriptText, /"\/FAQs\/index\.html\|https:\/\/\$REDIRECT_HOST\/help"/)
  assert.match(workflow, /case "\$ACTION" in plan\|apply-once\|one-hop-once\) ;;/)
  assert.match(workflow, /one-hop-once is allowed only from an exact branch push/)
  assert.match(workflow, /grep -q 'SEAANDSHORE_ONE_HOP_VERIFIED=true'/)
})
