import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * Batch 6 contract (DG profile document): the routes run inside withMobileAuth for the member behind the bearer token
 * and never touch the website cookie session. The website's server actions for the same buttons
 * (features/profiles/profile-document-actions.ts) read that session, so the app calls the document service they wrap
 * (features/profiles/profile-document-service.ts), whose functions take the member's id.
 */
const ADAPTER = 'src/features/mobile-api/production-dg-profile.ts'
const FACTORY = 'src/features/mobile-api/dg-profile.ts'
const ROUTES: Record<string, string[]> = {
  'src/app/api/mobile/v1/profile/dg-profile/route.ts': ['mobileDgProfile.get(user)', 'mobileDgProfile.confirmUpload(user, request)', 'mobileDgProfile.remove(user)'],
  'src/app/api/mobile/v1/profile/dg-profile/upload/route.ts': ['mobileDgProfile.prepareUpload(user, request)'],
  'src/app/api/mobile/v1/profile/dg-profile/download/route.ts': ['mobileDgProfile.download(user)'],
}

function valueImports(source: string) {
  return [...source.matchAll(/import\s+(?!type\s)[^'"]*?from\s+'([^']+)'/g)].map((match) => match[1]!)
}

function resolveImport(specifier: string, fromFile: string) {
  const base = specifier.startsWith('@/') ? join('src', specifier.slice(2)) : specifier.startsWith('.') ? join(fromFile, '..', specifier) : null
  if (!base) return null
  return [`${base}.ts`, `${base}.tsx`, join(base, 'index.ts')].find((path) => existsSync(path)) ?? null
}

function isServerActionModule(path: string) {
  return /^\s*['"]use server['"]/.test(readFileSync(path, 'utf8'))
}

describe('DG profile document: no website cookie session', () => {
  it('every route is behind withMobileAuth and calls the document routes with the bearer member', () => {
    for (const [file, calls] of Object.entries(ROUTES)) {
      const source = readFileSync(file, 'utf8')
      const handlers = source.match(/withMobileAuth(<.+?>)?\(verifyMobileRequest, async \(\{ user/g) ?? []
      expect(handlers.length, file).toBe(calls.length)
      for (const call of calls) expect(source, file).toContain(call)
    }
  })

  it('imports no server-action module from the factory, the adapter or the routes', () => {
    const files = [FACTORY, ADAPTER, ...Object.keys(ROUTES)]
    const offending = files.flatMap((file) => valueImports(readFileSync(file, 'utf8'))
      .flatMap((specifier) => {
        const path = resolveImport(specifier, file)
        return path && isServerActionModule(path) ? [`${file}: ${specifier}`] : []
      }))
    expect(offending).toEqual([])
    expect(isServerActionModule(resolveImport('@/features/profiles/profile-document-actions', ADAPTER)!)).toBe(true)
  })

  it('wires the website’s document service, whose functions take the member id, and opens only the member’s own file', () => {
    const wiring = readFileSync(ADAPTER, 'utf8')
    expect(wiring).toMatch(/from '@\/features\/profiles\/profile-document-service'/)
    expect(wiring).toMatch(/^  download: createDgProfileDownloadForViewer,$/m)
    expect(readFileSync(FACTORY, 'utf8')).toContain('deps.download(user.id, user.id)')
    for (const file of [ADAPTER, FACTORY]) expect(readFileSync(file, 'utf8'), file).not.toMatch(/requireAwsUser|getAwsVerifiedUser|getVerifiedUser/)
  })
})
