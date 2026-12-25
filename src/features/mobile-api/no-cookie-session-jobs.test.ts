import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * No-cookie-session contract (owner) for parity part A (jobs): the Jobs list with the website's filters, Not interested,
 * the job page's similar jobs and the applications' recruiter contact. The website's own versions find the member from
 * the cookie session (features/jobs/queries.ts getJobsDiscovery, features/signals/actions.ts dismissSuggestionAction,
 * features/network/queries.ts getRelationshipState); the app's use only code that takes the bearer member.
 */
const FILES = [
  'src/features/mobile-api/jobs.ts',
  'src/features/mobile-api/production-jobs.ts',
  'src/features/mobile-api/my-jobs.ts',
  'src/features/mobile-api/production-my-jobs.ts',
  'src/app/api/mobile/v1/jobs/route.ts',
  'src/app/api/mobile/v1/jobs/[id]/route.ts',
  'src/app/api/mobile/v1/jobs/[id]/not-interested/route.ts',
  'src/app/api/mobile/v1/jobs/filters/route.ts',
  'src/app/api/mobile/v1/jobs/applications/route.ts',
]

/** Value imports (not `import type`) of a file: the imported names and module specifier. */
function valueImports(source: string) {
  return [...source.matchAll(/^import\s+(?!type\s)([^'\n]*)from\s+'([^']+)'/gm)].map((match) => ({ names: match[1]!, specifier: match[2]! }))
}

function resolve(fromFile: string, specifier: string) {
  const base = specifier.startsWith('@/') ? join('src', specifier.slice(2)) : specifier.startsWith('.') ? join(fromFile, '..', specifier) : null
  if (!base) return null
  return [`${base}.ts`, `${base}.tsx`, join(base, 'index.ts')].find((path) => existsSync(path)) ?? null
}

const isServerActionModule = (path: string) => /^\s*['"]use server['"]/.test(readFileSync(path, 'utf8'))
const code = (source: string) => source.replace(/^\s*(\/\/|\*|\/\*\*).*$/gm, '')

describe('Jobs (parity part A) never uses the website cookie session', () => {
  it('imports no server-action module and names no cookie-bound function', () => {
    const offending = FILES.flatMap((file) => {
      const source = readFileSync(file, 'utf8')
      const imports = valueImports(source)
      expect(imports.length).toBeGreaterThan(0)
      return [
        ...imports.flatMap(({ specifier }) => {
          const target = resolve(file, specifier)
          return target && isServerActionModule(target) ? [`${file}: ${specifier} is a server-action module`] : []
        }),
        // From the website's jobs queries, only the member-taking jobsQueriesFor may be imported.
        ...imports.filter(({ specifier, names }) => specifier === '@/features/jobs/queries' && names.replace(/[{}\s]/g, '') !== 'jobsQueriesFor')
          .map(({ names }) => `${file}: imports ${names.trim()} from the cookie-bound jobs queries`),
        ...(/\b(requireAwsUser|getAwsVerifiedUser|getVerifiedUser|getRelationshipState|dismissSuggestionAction|undoDismissSuggestionAction|cookies)\b/.test(code(source))
          ? [`${file}: names a cookie-bound function`] : []),
        // The wiring calls getJobsDiscovery only as a method of the member's own queries.
        ...(file.includes('/production-') && /\bgetJobsDiscovery\b/.test(code(source).replaceAll('jobsQueriesFor(user).getJobsDiscovery', ''))
          ? [`${file}: calls the cookie-bound getJobsDiscovery`] : []),
      ]
    })
    expect(offending).toEqual([])
  })

  it('the rule spots the website’s own actions', () => {
    expect(isServerActionModule('src/features/signals/actions.ts')).toBe(true)
    expect(isServerActionModule('src/features/signals/repository.ts')).toBe(false)
  })

  it('wires the member-taking reads: jobsQueriesFor(user), the signals repository and getRelationshipStateFor', () => {
    const jobs = readFileSync('src/features/mobile-api/production-jobs.ts', 'utf8')
    expect(jobs).toMatch(/^import \{ jobsQueriesFor \} from '@\/features\/jobs\/queries'$/m)
    expect(jobs).toContain('discover: (user, params) => jobsQueriesFor(user).getJobsDiscovery(params)')
    expect(jobs).toContain("signalsRepository.dismissSuggestion(viewerId, 'job', jobId)")
    expect(jobs).toContain("signalsRepository.undoDismissSuggestion(viewerId, 'job', jobId)")
    const myJobs = readFileSync('src/features/mobile-api/production-my-jobs.ts', 'utf8')
    expect(myJobs).toMatch(/getRelationshipStateFor\(user, profileId\)/)
    const queries = readFileSync('src/features/jobs/queries.ts', 'utf8')
    expect(queries).toMatch(/export function jobsQueriesFor\(user: AwsVerifiedUser\) \{\n\s+return createJobsQueries\(\{ requireUser: async \(\) => user, repository: jobsRepository \}\)/)
  })
})
