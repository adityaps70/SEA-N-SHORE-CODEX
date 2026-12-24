import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * No-cookie-session contract (owner, 22 Dec) for batch 5's My jobs routes: saved jobs, applications and withdrawing,
 * and job alerts. The website's own versions (features/jobs/actions.ts saveJob, unsaveJob, withdrawJobApplication,
 * createJobAlert, deleteJobAlert; features/jobs/queries.ts getSavedJobs, getMyJobApplications, getJobAlerts) find the
 * member from the cookie session; the app's must use only code that takes the bearer member's id.
 */
const FILES = [
  'src/features/mobile-api/my-jobs.ts',
  'src/features/mobile-api/production-my-jobs.ts',
  'src/app/api/mobile/v1/jobs/saved/route.ts',
  'src/app/api/mobile/v1/jobs/[id]/save/route.ts',
  'src/app/api/mobile/v1/jobs/applications/route.ts',
  'src/app/api/mobile/v1/jobs/applications/[id]/withdraw/route.ts',
  'src/app/api/mobile/v1/jobs/alerts/route.ts',
]

/** Value imports (not `import type`) of a file: the module specifiers. */
function valueImports(source: string) {
  return [...source.matchAll(/^import\s+(?!type\s)[^'\n]*from\s+'([^']+)'/gm)].map((match) => match[1]!)
}

/** The source file an "@/…" or "./…" import resolves to, if it is one of ours. */
function resolve(fromFile: string, specifier: string) {
  const base = specifier.startsWith('@/') ? join('src', specifier.slice(2)) : specifier.startsWith('.') ? join(fromFile, '..', specifier) : null
  if (!base) return null
  return [`${base}.ts`, `${base}.tsx`, join(base, 'index.ts')].find((path) => existsSync(path)) ?? null
}

const isServerActionModule = (path: string) => /^\s*['"]use server['"]/.test(readFileSync(path, 'utf8'))

describe('My jobs never uses the website cookie session', () => {
  it('imports no server-action module and no cookie-bound read', () => {
    const offending = FILES.flatMap((file) => {
      const source = readFileSync(file, 'utf8')
      const imports = valueImports(source)
      expect(imports.length).toBeGreaterThan(0)
      return [
        ...imports.flatMap((specifier) => {
          const target = resolve(file, specifier)
          return target && isServerActionModule(target) ? [`${file}: ${specifier} is a server-action module`] : []
        }),
        ...(imports.includes('@/features/jobs/queries') ? [`${file}: imports the cookie-bound jobs queries`] : []),
        ...(/\b(requireAwsUser|getAwsVerifiedUser|getSavedJobs|getMyJobApplications|getJobAlerts|withdrawJobApplication)\b/.test(source.replace(/^\s*(\/\/|\*).*$/gm, ''))
          ? [`${file}: names a cookie-bound function`] : []),
      ]
    })
    expect(offending).toEqual([])
  })

  it('the rule spots the website’s own actions', () => {
    expect(isServerActionModule('src/features/jobs/actions.ts')).toBe(true)
    expect(isServerActionModule('src/features/jobs/repository.ts')).toBe(false)
  })

  it('wires the website’s repository, and every call is for the member the route was given', () => {
    const wiring = readFileSync('src/features/mobile-api/production-my-jobs.ts', 'utf8')
    expect(wiring).toMatch(/^import \{ jobsRepository \} from '@\/features\/jobs\/repository'$/m)
    const source = readFileSync('src/features/mobile-api/my-jobs.ts', 'utf8')
    const calls = [...source.matchAll(/deps\.repository\.(\w+)\(([^)]*)\)/g)].map(([, name, args]) => ({ name, args: args! }))
    const memberScoped = calls.filter((call) => call.name !== 'getPublishedJob')
    expect(memberScoped.length).toBeGreaterThanOrEqual(9)
    expect(memberScoped.every((call) => /\buser\.id\b/.test(call.args))).toBe(true)
  })
})
