import assert from 'node:assert/strict'
import { execSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'

// Actions minutes (private repo, 3,000 included minutes/month): fewer and shorter runs, no guard weakened.
const dir = new URL('../../.github/workflows/', import.meta.url)
const workflows = readdirSync(dir).filter((name) => name.endsWith('.yml')).map((name) => ({ name, text: readFileSync(new URL(name, dir), 'utf8') }))
const byName = Object.fromEntries(workflows.map(({ name, text }) => [name, text]))
const jobBlocks = (text) => text.slice(text.indexOf('\njobs:\n')).split(/^(?=  [A-Za-z0-9_-]+:\n)/m).slice(1)

function pushPaths(text) {
  const push = /^  push:\n((?:    .*\n|      .*\n)*)/m.exec(text)?.[1] ?? ''
  const paths = /^    paths:\n((?:      - .*\n)+)/m.exec(push)?.[1] ?? ''
  return paths.split('\n').map((line) => line.replace(/^\s+- /, '').trim().replace(/^['"]|['"]$/g, '')).filter(Boolean)
}

test('every job is capped with timeout-minutes', () => {
  for (const { name, text } of workflows) {
    for (const job of jobBlocks(text)) {
      assert.match(job, /^    timeout-minutes: \d+$/m, `${name}: ${job.split('\n')[0].trim()} needs timeout-minutes`)
    }
  }
})

test('a plan (or discover) run is skipped when the push changed none of the runner\'s own scripts', () => {
  const gated = workflows.filter(({ text }) => /^  apply-gate:\n/m.test(text))
  assert.ok(gated.length >= 32, `expected the gated runners, found ${gated.length}`)
  for (const { name, text } of gated) {
    assert.match(text, /^      skip: \$\{\{ steps\.plan_scope\.outputs\.skip \}\}$/m, `${name}: apply-gate outputs skip`)
    assert.match(text, /id: plan_scope\n/, name)
    // Only push events with a read-only guard value can skip; armed runs and dispatches never do.
    assert.ok(text.includes('if [[ "$GITHUB_EVENT_NAME" == "push" && ( "$ACTION" == "plan" || "$ACTION" == "discover" ) ]]; then'), name)
    // Cost cut 7 (14 Nov): the changed files come from the compare API (exact for a pull request merge too); the
    // event's commit list is only the fallback, and any doubt runs the plan.
    assert.ok(text.includes('url = "%s/repos/%s/compare/%s...%s"'), name)
    assert.ok(text.includes('complete = bool(commits) and len(commits) < 2048 and bool(listed)'), name)
    assert.match(text, /id: plan_scope\n        env:\n          GH_TOKEN: \$\{\{ github\.token \}\}\n/, `${name}: the compare call has the token`)
    // Every job that waits on apply-gate honours the skip.
    const dependants = jobBlocks(text).filter((job) => job.includes("needs.apply-gate.result == 'success'"))
    assert.ok(dependants.length >= 1, name)
    for (const job of dependants) {
      assert.ok(job.includes("needs.apply-gate.result == 'success' && needs.apply-gate.outputs.skip != 'true'"), `${name}: ${job.split('\n')[0].trim()}`)
    }
    // RUNNER_FILES is exactly the trigger paths minus the guard file and this workflow.
    const guard = /GUARD_FILE: (scripts\/aws\/[a-z0-9-]+-action\.txt)/.exec(text)[1]
    const files = /RUNNER_FILES: "([^"]*)"/.exec(text)[1].split(' ').filter(Boolean)
    const expected = name === 'aws-onboarding-e2e.yml' ? [] : pushPaths(text).filter((p) => p !== guard && p !== `.github/workflows/${name}`)
    assert.deepEqual(files, expected, `${name}: RUNNER_FILES`)
    assert.ok(pushPaths(text).includes(guard), `${name}: the guard file still triggers the runner`)
  }
})

test('the onboarding E2E runs only when armed (probe / run-once), never automatically on a merge', () => {
  const text = byName['aws-onboarding-e2e.yml']
  assert.match(text, /RUNNER_FILES: ""/)
})

test('Infra CI: superseded runs cancel; heavy jobs follow the change scope; contract tests always run', () => {
  const text = byName['aws-infra-ci.yml']
  assert.match(text, /concurrency:\n  group: aws-infra-ci-\$\{\{ github\.ref \}\}\n  cancel-in-progress: true/)
  assert.match(text, /fetch-depth: 2\n/)
  assert.match(text, /run: bash scripts\/aws\/infra-ci-scope\.sh/)
  // Cost cut 2 (owner-approved 14 Nov): no separate scope job; the always-on contract job decides the scope first.
  assert.doesNotMatch(text, /^  scope:\n/m, 'no separate scope job')
  for (const job of ['terraform', 'container']) {
    assert.match(text, new RegExp(`^  ${job}:\\n    name: .*\\n    needs: remote-execution-contract\\n    if: needs\\.remote-execution-contract\\.outputs\\.${job} == 'true'\\n`, 'm'), job)
  }
  // Cost cut 1 (owner-approved 14 Nov): a draft pull request runs only the cheap jobs; Application verify runs on
  // "Ready for review" and every push after that, and the guard job covers the guard tests on a draft.
  assert.match(text, /^  pull_request:\n    branches: \[main, feat\/aws-native-phase-0-1\]\n(    #.*\n)?    types: \[opened, synchronize, reopened, ready_for_review\]\n/m)
  assert.match(text, /^  application:\n    name: Application verify\n    needs: remote-execution-contract\n(    #.*\n)?    if: needs\.remote-execution-contract\.outputs\.application == 'true' && !\(github\.event_name == 'pull_request' && github\.event\.pull_request\.draft\)\n/m)
  const contract = jobBlocks(text).find((job) => job.startsWith('  remote-execution-contract:'))
  assert.doesNotMatch(contract, /needs:|^    if:/m)
  for (const output of ['application', 'terraform', 'guard', 'container']) {
    assert.match(contract, new RegExp(`^      ${output}: \\$\\{\\{ steps\\.scope\\.outputs\\.${output} \\}\\}$`, 'm'), `contract job outputs ${output}`)
  }
  assert.ok(contract.indexOf('id: scope') > 0 && contract.indexOf('id: scope') < contract.indexOf('Verify edge recovery plan guard'), 'the scope is decided before the contract tests')
  // Cost cut 4: Application verify runs the plan guard tests when they are in scope; the guard job then runs only
  // when Application verify does not, so the same tests always run exactly once.
  const application = jobBlocks(text).find((job) => job.startsWith('  application:'))
  const guard = jobBlocks(text).find((job) => job.startsWith('  guard:'))
  assert.match(guard, /^    needs: remote-execution-contract\n(    #.*\n)*    if: needs\.remote-execution-contract\.outputs\.guard == 'true' && \(needs\.remote-execution-contract\.outputs\.application != 'true' \|\| \(github\.event_name == 'pull_request' && github\.event\.pull_request\.draft\)\)\n/m)
  // A draft says so in its checks: Application verify is skipped until Ready for review.
  assert.match(contract, /- name: Draft pull request \(Application verify waits for Ready for review\)\n        if: github\.event_name == 'pull_request' && github\.event\.pull_request\.draft\n/)
  const runs = (block, from) => [...block.slice(block.indexOf(from)).matchAll(/^        run: (.+)$/gm)].map((m) => m[1])
  const guardRuns = runs(guard, '- name: Run guard tests')
  assert.ok(guardRuns.length >= 6, 'the guard job runs its tests')
  assert.deepEqual(runs(application, '- name: Run guard tests'), guardRuns, 'Application verify runs the same guard tests')
  const gatedSteps = application.slice(application.indexOf('- name: Run guard tests')).split('      - name: ').filter(Boolean)
  for (const step of gatedSteps) assert.match(step, /\n        if: needs\.remote-execution-contract\.outputs\.guard == 'true'\n/, step.split('\n')[0])
  // Cost cut 3: ~/.npm cached in both jobs that install, keyed on package.json and this workflow (it pins npm).
  for (const block of [application, guard]) {
    assert.match(block, /          cache: npm\n          cache-dependency-path: \|\n            package\.json\n            \.github\/workflows\/aws-infra-ci\.yml\n/)
    assert.match(block, /run: npx -y npm@11\.6\.0 install --include=dev --no-audit --no-fund --package-lock=false\n/, 'same install command')
  }
  assert.match(contract, /node --test scripts\/aws\/apply-approval-gate\.test\.mjs/)
  assert.match(contract, /node --test scripts\/aws\/actions-minutes\.test\.mjs/)
})

// Behaviour of scripts/aws/infra-ci-scope.sh on real git history, with the GitHub API stubbed.
function scope({ event = 'push', ref, before, parentCi = 'success', parentEvent = 'push', api = true, setup }) {
  const root = mkdtempSync(join(tmpdir(), 'ci-scope-'))
  const repo = join(root, 'repo')
  const sh = (cmd) => execSync(cmd, { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
  mkdirSync(repo)
  sh('git init -q && git config user.email t@t && git config user.name t')
  const write = (file, body) => { mkdirSync(dirname(join(repo, file)), { recursive: true }); writeFileSync(join(repo, file), body) }
  for (const file of ['src/a.ts', 'scripts/aws/x.sh', 'scripts/aws/x-action.txt', 'infra/aws/app/main.tf', 'infra/aws/app/lambda/f.mjs', '.github/workflows/w.yml', 'package.json']) write(file, 'v1\n')
  sh('git add -A && git commit -qm base')
  const base = sh('git rev-parse HEAD')
  sh(`git remote add origin "${repo}"`)
  setup({ write, sh, base })
  const bin = join(root, 'bin')
  mkdirSync(bin)
  writeFileSync(join(bin, 'curl'), api
    ? `#!/bin/bash\ncat <<'J'\n{"workflow_runs":[{"name":"AWS Infrastructure CI","event":${JSON.stringify(parentEvent)},"conclusion":${JSON.stringify(parentCi)}}]}\nJ\n`
    : '#!/bin/bash\nexit 22\n', { mode: 0o755 })
  const out = join(root, 'out')
  writeFileSync(out, '')
  execSync(`bash "${join(process.cwd(), 'scripts/aws/infra-ci-scope.sh')}"`, {
    cwd: repo, stdio: 'ignore',
    env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, GITHUB_EVENT_NAME: event, GITHUB_SHA: sh('git rev-parse HEAD'), GITHUB_REPOSITORY: 'o/r', GH_TOKEN: 'x', BEFORE: before ?? base, GITHUB_OUTPUT: out, GITHUB_REF: ref ?? FEATURE },
  })
  const result = Object.fromEntries(readFileSync(out, 'utf8').trim().split('\n').map((line) => line.split('=')))
  rmSync(root, { recursive: true, force: true })
  return Object.fromEntries(['application', 'terraform', 'guard', 'container'].map((job) => [job, result[job] === 'true']))
}
const ALL = { application: true, terraform: true, guard: true, container: true }
const FEATURE = 'refs/heads/feat/aws-native-phase-0-1'
const NONE = { application: false, terraform: false, guard: false, container: false }

test('scope: rearms, workflow-only changes and merges of verified trees skip the heavy jobs', () => {
  assert.deepEqual(scope({ setup: ({ write, sh }) => { write('scripts/aws/x-action.txt', 'apply-once\n'); sh('git commit -qam arm') } }), NONE)
  assert.deepEqual(scope({ setup: ({ write, sh }) => { write('.github/workflows/w.yml', 'v2\n'); sh('git commit -qam wf') } }), NONE)
  // A merge reuses its PR branch's checks, but builds the image once if its inputs changed: PR branches no longer
  // build it.
  const merge = (file) => ({ write, sh, base }) => {
    sh('git checkout -qb pr'); write(file, 'v2\n'); sh('git commit -qam feature')
    sh(`git checkout -q ${base} && git checkout -qb main && git merge -q --no-ff pr -m merge`)
  }
  assert.deepEqual(scope({ before: undefined, ref: FEATURE, setup: merge('src/a.ts') }), { ...NONE, container: true })
  assert.deepEqual(scope({ before: undefined, ref: FEATURE, setup: merge('infra/aws/app/main.tf') }), NONE)
  assert.deepEqual(scope({ before: undefined, ref: FEATURE, parentCi: 'failure', setup: merge('infra/aws/app/main.tf') }), ALL)
})

// Round DB (Actions minutes, owner-approved 11 Nov): Infra CI runs on pushes to the feature branch and main and on
// pull requests into them. A PR run is scoped against its base branch tip and never builds the image; a merge reuses its
// PR's passing pull_request run.
test('Infra CI triggers: pushes to the feature branch and main, pull requests into them', () => {
  const text = byName['aws-infra-ci.yml']
  assert.match(text, /^  push:\n    branches:\n      - feat\/aws-native-phase-0-1\n      - main\n    paths:\n/m)
  assert.match(text, /^  pull_request:\n    branches: \[main, feat\/aws-native-phase-0-1\]\n(    #.*\n)?    types: \[[^\]]+\]\n    paths:\n/m)
  assert.match(text, /^  workflow_dispatch:\n/m)
  // The same files trigger both.
  const paths = (block) => [...block.matchAll(/^      - (.+)$/gm)].map((m) => m[1])
  const push = text.slice(text.indexOf('\n  push:\n'), text.indexOf('\n  pull_request:\n'))
  const pr = text.slice(text.indexOf('\n  pull_request:\n'), text.indexOf('\npermissions:'))
  assert.deepEqual(paths(push).filter((p) => !['feat/aws-native-phase-0-1', 'main'].includes(p)), paths(pr))
})

test('scope: a pull request is scoped against its base branch tip and never builds the image', () => {
  const pr = (file) => ({ write, sh }) => { write(file, 'v2\n'); sh(`git commit -qam ${file.replace(/\W/g, '')}`) }
  // An arm PR (a guard file only) skips the heavy jobs once the base tip passed; it never needs the image.
  assert.deepEqual(scope({ event: 'pull_request', ref: 'refs/pull/1/merge', setup: pr('scripts/aws/x-action.txt') }), NONE)
  assert.deepEqual(scope({ event: 'pull_request', ref: 'refs/pull/1/merge', setup: pr('src/a.ts') }), { application: true, terraform: false, guard: false, container: false })
  assert.deepEqual(scope({ event: 'pull_request', ref: 'refs/pull/1/merge', setup: pr('infra/aws/app/main.tf') }), { application: false, terraform: true, guard: true, container: false })
  // Its "before" is the test merge commit's first parent, never the event's own value.
  assert.deepEqual(scope({ event: 'pull_request', ref: 'refs/pull/1/merge', before: '0000000000000000000000000000000000000000', setup: pr('scripts/aws/x-action.txt') }), NONE)
  // A merge to the feature branch reuses its PR's passing pull_request run (and builds the image once).
  const merge = ({ write, sh, base }) => {
    sh('git checkout -qb pr'); write('src/a.ts', 'v2\n'); sh('git commit -qam feature')
    sh(`git checkout -q ${base} && git checkout -qb main && git merge -q --no-ff pr -m merge`)
  }
  assert.deepEqual(scope({ before: undefined, ref: FEATURE, parentEvent: 'pull_request', setup: merge }), { ...NONE, container: true })
  assert.deepEqual(scope({ before: undefined, ref: FEATURE, parentEvent: 'pull_request', parentCi: 'failure', setup: merge }), ALL)
})

test('scope: a push to any branch but the feature branch never builds the image', () => {
  const app = ({ write, sh }) => { write('src/a.ts', 'v2\n'); sh('git commit -qam app') }
  assert.deepEqual(scope({ ref: 'refs/heads/claude/new-session-x', setup: app }), { application: true, terraform: false, guard: false, container: false })
  assert.deepEqual(scope({ ref: 'refs/heads/claude/new-session-x', parentCi: 'failure', setup: app }), { ...ALL, container: false })
  assert.deepEqual(scope({ ref: FEATURE, setup: app }), { application: true, terraform: false, guard: false, container: true })
  // A manual run still builds everything.
  assert.deepEqual(scope({ event: 'workflow_dispatch', ref: 'refs/heads/claude/new-session-x', setup: app }), ALL)
})

test('scope: each heavy job still runs when its own inputs changed', () => {
  assert.deepEqual(scope({ setup: ({ write, sh }) => { write('src/a.ts', 'v2\n'); sh('git commit -qam app') } }), { application: true, terraform: false, guard: false, container: true })
  assert.deepEqual(scope({ setup: ({ write, sh }) => { write('scripts/aws/x.sh', 'v2\n'); sh('git commit -qam script') } }), { application: true, terraform: false, guard: true, container: true })
  assert.deepEqual(scope({ setup: ({ write, sh }) => { write('infra/aws/app/main.tf', 'v2\n'); sh('git commit -qam tf') } }), { application: false, terraform: true, guard: true, container: false })
  // A Lambda's code is linted and tested by Application verify.
  assert.deepEqual(scope({ setup: ({ write, sh }) => { write('infra/aws/app/lambda/f.mjs', 'v2\n'); sh('git commit -qam lambda') } }), ALL)
  assert.deepEqual(scope({ setup: ({ write, sh }) => { write('package.json', 'v2\n'); sh('git commit -qam deps') } }), { application: true, terraform: false, guard: true, container: true })
})

test('scope: any doubt runs everything', () => {
  const arm = ({ write, sh }) => { write('scripts/aws/x-action.txt', 'apply-once\n'); sh('git commit -qam arm') }
  for (const parentCi of ['failure', 'cancelled', null]) assert.deepEqual(scope({ parentCi, setup: arm }), ALL, String(parentCi))
  assert.deepEqual(scope({ api: false, setup: arm }), ALL, 'GitHub API unavailable')
  assert.deepEqual(scope({ event: 'workflow_dispatch', setup: arm }), ALL)
  // Round DB: a pull request is scoped against its base branch tip, so with any doubt about that tip it runs
  // everything but the image build (the merge builds the image).
  for (const parentCi of ['failure', 'cancelled', null]) assert.deepEqual(scope({ event: 'pull_request', parentCi, setup: arm }), { ...ALL, container: false }, `pull request, base ${parentCi}`)
  assert.deepEqual(scope({ event: 'pull_request', api: false, setup: arm }), { ...ALL, container: false }, 'pull request, GitHub API unavailable')
  // A run by some other workflow event on that commit is no evidence.
  assert.deepEqual(scope({ parentEvent: 'workflow_dispatch', setup: arm }), ALL)
  assert.deepEqual(scope({ before: '0000000000000000000000000000000000000000', setup: arm }), ALL)
  // A merge whose tree differs from the PR branch (the branch was behind) is verified in full.
  assert.deepEqual(scope({
    parentCi: 'failure',
    setup: ({ write, sh, base }) => {
      sh('git checkout -qb pr'); write('src/a.ts', 'v2\n'); sh('git commit -qam feature')
      sh(`git checkout -q ${base} && git checkout -qb main`); write('scripts/aws/x.sh', 'v3\n'); sh('git commit -qam other && git merge -q --no-ff pr -m merge')
    },
  }), ALL)
})

test('live checks run once per deploy, not on every push; read-only checks cancel superseded runs', () => {
  for (const name of ['aws-remote-verify.yml', 'aws-google-auth-live-verify.yml', 'aws-logo-browser-verify.yml']) {
    assert.doesNotMatch(byName[name], /^  push:/m, `${name} has no push trigger`)
    assert.match(byName[name], /^  workflow_dispatch:/m, name)
    assert.match(byName[name], /^concurrency:\n  group: .*\n  cancel-in-progress: true$/m, name)
  }
  const deploy = byName['aws-staging-deploy.yml']
  const job = jobBlocks(deploy).find((block) => block.startsWith('  deploy:'))
  assert.match(job, /    permissions:\n      id-token: write\n      contents: read\n      actions: write\n/)
  const verified = job.indexOf('- name: Verify exact ECS deployment')
  const start = job.indexOf('- name: Start the post-deploy checks')
  assert.ok(verified > 0 && start > verified, 'post-deploy checks start only after the rollout is verified')
  assert.match(job.slice(start), /if: env\.DEPLOY_TO_ECS == 'true'/)
  assert.match(job.slice(start), /for workflow in aws-remote-verify\.yml aws-google-auth-live-verify\.yml aws-logo-browser-verify\.yml; do/)
})

// Cost cut 8 (owner-approved 14 Nov): Application CI cancels superseded runs and caches ~/.npm; same install command.
test('Application CI: superseded runs cancel and ~/.npm is cached', () => {
  const text = byName['ci.yml']
  assert.match(text, /^concurrency:\n  group: application-ci-\$\{\{ github\.ref \}\}\n  cancel-in-progress: true$/m)
  assert.match(text, /          cache: npm\n          cache-dependency-path: \|\n            package\.json\n            package-lock\.json\n            \.github\/workflows\/ci\.yml\n/)
  assert.match(text, /run: npm install\n/, 'same install command')
})

// Cost cut 7 (owner-approved 14 Nov; proved on the P6 runner in run 43619379498, all tools present): every gate-only
// job runs on the runner named by the repository variable GATE_RUNNER, else ubuntu-latest. Set GATE_RUNNER=ubuntu-slim
// (the 1-vCPU runner, a third of the ubuntu-latest rate) while the repository is private; GitHub did not serve
// ubuntu-slim to it once public (17 Nov, run 44124039707: "not acquired by Runner of type hosted"), and ubuntu-latest
// is free there. Each apply-gate checks its tools first; all stay under the 15-minute ubuntu-slim limit.
const GATE_RUNS_ON = /^    runs-on: \$\{\{ vars\.GATE_RUNNER \|\| 'ubuntu-latest' \}\}$/m
test('cut 7: every apply-gate and apply-approval job runs on the gate runner; each gate checks its tools first', () => {
  let gates = 0
  let approvals = 0
  for (const { name, text } of workflows) {
    for (const job of jobBlocks(text)) {
      if (job.startsWith('  apply-gate:')) {
        gates += 1
        assert.match(job, GATE_RUNS_ON, `${name}: apply-gate`)
        const steps = job.split('      - name: ').slice(1)
        assert.ok(steps[0].startsWith("Check the gate's tools"), `${name}: the tool check is the first step`)
        assert.match(steps[0], /for tool in bash curl jq python3 git; do/, name)
        assert.match(job, /^    timeout-minutes: (?:[1-9]|1[0-4])$/m, `${name}: under the 15-minute ubuntu-slim limit`)
      } else if (job.startsWith('  apply-approval:')) {
        approvals += 1
        assert.match(job, GATE_RUNS_ON, `${name}: apply-approval`)
        assert.match(job, /^    timeout-minutes: (?:[1-9]|1[0-4])$/m, `${name}: under the 15-minute ubuntu-slim limit`)
      } else {
        assert.doesNotMatch(job, /runs-on: ubuntu-slim|vars\.GATE_RUNNER/, `${name}: ${job.split('\n')[0].trim()} is not a gate-only job`)
      }
    }
  }
  assert.ok(gates >= 78 && approvals >= 79, `gates=${gates} approvals=${approvals}`)
})

// Cost cut 7 (14 Nov): the plan-skip check itself, run against a stubbed GitHub API. A pull request merge that only
// touched this workflow skips (the event's commit list could not show that); a runner file, any doubt, or an API
// failure with no usable commit list runs the plan.
test('plan skip: decided from the compare API, and any doubt runs the plan', () => {
  const text = byName['aws-p6-job-extra-ranks-migration.yml']
  const code = text.slice(text.indexOf("SKIP=\"$(python3 -c '") + "SKIP=\"$(python3 -c '".length, text.indexOf("\n          ')\"", text.indexOf("SKIP=\"$(python3 -c '")))
    .split('\n').map((line) => line.slice(10)).join('\n')
  const runner = 'scripts/aws/p6-job-extra-ranks-migration.sh'
  const own = '.github/workflows/aws-p6-job-extra-ranks-migration.yml'
  const dir = mkdtempSync(join(tmpdir(), 'plan-skip-'))
  try {
    const decide = ({ compare, commits = [], before = 'a'.repeat(40) }) => {
      const event = join(dir, 'event.json')
      writeFileSync(event, JSON.stringify({ before, after: 'b'.repeat(40), commits }))
      const prelude = `import io, json, urllib.request
compare = json.loads(${JSON.stringify(JSON.stringify(compare ?? null))})
def fake(request, timeout=None):
    assert "/compare/" in request.full_url and request.headers.get("Authorization") == "Bearer t"
    if compare is None:
        raise OSError("api down")
    return io.BytesIO(json.dumps(compare).encode())
urllib.request.urlopen = fake
`
      const script = join(dir, 'skip.py')
      writeFileSync(script, prelude + code)
      return execSync(`python3 -I ${script}`, { encoding: 'utf8', env: { ...process.env, GITHUB_EVENT_PATH: event, GH_TOKEN: 't',
        GITHUB_API_URL: 'https://api.github.test', GITHUB_REPOSITORY: 'o/r', RUNNER_FILES: /RUNNER_FILES: "([^"]*)"/.exec(text)[1] } }).trim()
    }
    const files = (...names) => names.map((filename) => ({ filename }))
    // A pull request merge that changed only this workflow and a test: skip (the proof push of #492, 14 Nov).
    assert.equal(decide({ compare: { status: 'ahead', files: files(own, 'scripts/aws/actions-minutes.test.mjs') } }), 'true')
    // One of the runner's own files changed: run.
    assert.equal(decide({ compare: { status: 'ahead', files: files(own, runner) } }), 'false')
    // A renamed runner file counts under its old name too.
    assert.equal(decide({ compare: { status: 'ahead', files: [{ filename: 'x.sh', previous_filename: runner }] } }), 'false')
    // 300 files (the compare list may be cut), a force push (diverged) or an API failure fall back to the commit list.
    const many = Array.from({ length: 300 }, (_, i) => ({ filename: `docs/f${i}.md` }))
    assert.equal(decide({ compare: { status: 'ahead', files: many } }), 'false')
    assert.equal(decide({ compare: { status: 'diverged', files: files(own) } }), 'false')
    assert.equal(decide({ compare: null }), 'false', 'API down and no commit list: run')
    assert.equal(decide({ compare: null, commits: [{ modified: [own] }] }), 'true', 'API down: the commit list still decides')
    assert.equal(decide({ compare: null, commits: [{ modified: [runner] }] }), 'false')
    // A first push to a branch (no "before") never uses the compare API.
    assert.equal(decide({ before: '0'.repeat(40), compare: { status: 'ahead', files: files(own) } }), 'false')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})


// Cost cut 7 follow-up (14 Nov): each workflow's real plan-skip step, run through bash exactly as GitHub runs it. The
// python sits inside a single-quoted bash string, so a stray apostrophe breaks every gate (as it did once: run
// 43623542128). The compare API is unreachable here, so the event's commit list decides.
test('plan skip: every gated workflow\'s step runs under bash and decides from the commit list when the API is down', () => {
  const dir = mkdtempSync(join(tmpdir(), 'plan-skip-bash-'))
  try {
    let checked = 0
    for (const { name, text } of workflows) {
      const at = text.indexOf('id: plan_scope')
      if (at < 0) continue
      // The step runs to the next step or the next job, whichever comes first.
      const ends = [text.indexOf('\n      - name: ', at), text.slice(at).search(/\n  [a-z0-9-]+:\n/) + at].filter((i) => i > at)
      const step = text.slice(at, Math.min(...ends))
      const run = step.slice(step.indexOf('        run: |\n') + '        run: |\n'.length)
        .split('\n').map((line) => line.slice(10)).join('\n')
      const script = join(dir, 'step.sh')
      writeFileSync(script, run)
      const guard = /GUARD_FILE: (\S+)/.exec(step)[1]
      const runnerFiles = /RUNNER_FILES: "([^"]*)"/.exec(step)[1]
      mkdirSync(join(dir, dirname(guard)), { recursive: true })
      writeFileSync(join(dir, guard), 'plan\n')
      const decide = (files) => {
        const event = join(dir, 'event.json')
        const output = join(dir, 'output')
        writeFileSync(event, JSON.stringify({ before: 'a'.repeat(40), after: 'b'.repeat(40), commits: [{ modified: files }] }))
        writeFileSync(output, '')
        execSync(`bash -e -o pipefail ${script}`, { cwd: dir, encoding: 'utf8', env: { ...process.env,
          GITHUB_EVENT_NAME: 'push', GITHUB_EVENT_PATH: event, GITHUB_OUTPUT: output, GUARD_FILE: guard, RUNNER_FILES: runnerFiles,
          GH_TOKEN: 't', GITHUB_API_URL: 'http://127.0.0.1:9', GITHUB_REPOSITORY: 'o/r' } })
        return readFileSync(output, 'utf8').trim()
      }
      assert.equal(decide([`.github/workflows/${name}`]), 'skip=true', `${name}: only this workflow changed`)
      const own = runnerFiles.split(' ').filter(Boolean).find((p) => !p.includes('*'))
      if (own) assert.equal(decide([own]), 'skip=false', `${name}: one of its own files changed`)
      checked += 1
    }
    assert.ok(checked >= 78, `checked ${checked}`)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

// Owner (7 Dec): the exact-head AWS Infrastructure CI wait allows 25 minutes (150 × 10 s), not 15: on the #690 merge
// Infrastructure CI took 16m38s and two plan runs timed out a minute short. Each job holding the wait keeps room for it.
test('the exact-head Infrastructure CI wait allows 25 minutes and its job has room for it', () => {
  let waits = 0
  const template = readFileSync(new URL('../aws/templates/guarded-migration/workflow.yml.tmpl', import.meta.url), 'utf8')
  const sources = [...workflows, { name: 'guarded-migration template', text: template }]
  for (const { name, text } of sources) {
    const jobs = text.slice(text.indexOf('\njobs:\n')).split(/^(?=  (?:[A-Za-z0-9_-]+|@@NAME@@):\n)/m).slice(1)
    for (const job of jobs) {
      const at = job.indexOf('      - name: Wait for exact-head AWS Infrastructure CI\n')
      if (at < 0) continue
      waits += 1
      const next = job.indexOf('\n      - name: ', at + 1)
      const step = job.slice(at, next < 0 ? job.length : next)
      assert.match(step, /for attempt in \$\(seq 1 150\); do/, `${name}: 150 attempts`)
      assert.match(step, /sleep 10\n/, `${name}: 10 s apart`)
      const minutes = Number(/^    timeout-minutes: (\d+)$/m.exec(job)?.[1])
      assert.ok(minutes >= 30, `${name}: ${job.split('\n')[0].trim()} timeout-minutes ${minutes} leaves room for the 25-minute wait`)
    }
  }
  assert.ok(waits >= 113, `expected the exact-head waits, found ${waits}`)
})
