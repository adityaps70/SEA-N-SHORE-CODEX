import { describe, expect, it, vi } from 'vitest'
import { createMobileCertificates, type MobileCertificatesDependencies } from './certificates'

const viewer = { id: '0a1b2c3d-0000-4000-8000-000000000001', cognitoSub: 'sub-1', email: 'member@example.com' }
const CERT = '11111111-1111-4111-8111-111111111111'
const ENROL = '22222222-2222-4222-8222-222222222222'
const CODE = '33333333-3333-4333-8333-333333333333'

function setup(overrides: Partial<MobileCertificatesDependencies> = {}) {
  const deps: MobileCertificatesDependencies = {
    listForLearner: vi.fn(async () => [{ certificateId: CERT, enrollmentId: ENROL, courseTitle: 'Ballast basics', issuedAt: '2026-12-01T00:00:00.000Z', expiresAt: null, verificationCode: CODE, expired: false }]),
    listForProfile: vi.fn(async () => [{ certificateId: CERT, courseTitle: 'Ballast basics', issuer: 'Placeholder Academy', number: 'SNS-1', issuedAt: '2026-12-01T00:00:00.000Z', expiresAt: null, verificationCode: CODE, hidden: true, expired: false, selfIssued: false }]),
    pdf: vi.fn(async () => ({ bytes: new Uint8Array([37, 80, 68, 70]), fileName: 'SNS-1.pdf' })),
    setHidden: vi.fn(async () => true),
    siteOrigin: () => 'https://seanshore.example',
    ...overrides,
  }
  return { certificates: createMobileCertificates(deps), deps }
}

const post = (body: unknown) => new Request('https://seanshore.example/x', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })

describe('mobile Learn: certificates', () => {
  it('lists the member’s own certificates with the profile’s details and the public check link', async () => {
    const { certificates, deps } = setup()
    expect(await (await certificates.list(viewer)).json()).toEqual({ certificates: [{
      certificateId: CERT, enrollmentId: ENROL, courseTitle: 'Ballast basics', issuer: 'Placeholder Academy', number: 'SNS-1',
      issuedAt: '2026-12-01T00:00:00.000Z', expiresAt: null, expired: false, selfIssued: false, hiddenFromProfile: true,
      verifyUrl: `https://seanshore.example/certificates/${CODE}`,
    }] })
    expect(deps.listForLearner).toHaveBeenCalledWith(viewer.id)
    expect(deps.listForProfile).toHaveBeenCalledWith(viewer.id)
  })

  it('downloads the PDF for the member’s own enrolment, and 404s when there is none yet or it is not theirs', async () => {
    const { certificates, deps } = setup()
    const response = await certificates.pdf(viewer, ENROL)
    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toBe('application/pdf')
    expect(response.headers.get('content-disposition')).toBe('attachment; filename="SNS-1.pdf"')
    expect(response.headers.get('cache-control')).toBe('private, no-store')
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(new Uint8Array([37, 80, 68, 70]))
    expect(deps.pdf).toHaveBeenCalledWith(viewer.id, ENROL)
    expect((await setup({ pdf: vi.fn(async () => null) }).certificates.pdf(viewer, ENROL)).status).toBe(404)
    const other = await setup({ pdf: vi.fn(async () => { throw new Error('certificate_enrollment_not_accessible') }) }).certificates.pdf(viewer, ENROL)
    expect(other.status).toBe(404)
    expect((await certificates.pdf(viewer, 'nope')).status).toBe(404)
  })

  it('shows or hides a certificate on the member’s profile', async () => {
    const { certificates, deps } = setup()
    expect(await (await certificates.visibility(viewer, CERT, post({ hidden: false }))).json()).toEqual({ certificateId: CERT, hidden: false })
    expect(deps.setHidden).toHaveBeenCalledWith(viewer.id, CERT, false)
    expect((await certificates.visibility(viewer, CERT, post({ hidden: 'yes' }))).status).toBe(400)
    const missing = await setup({ setHidden: vi.fn(async () => { throw new Error('certificate_not_found') }) }).certificates.visibility(viewer, CERT, post({ hidden: true }))
    expect(missing.status).toBe(404)
    const broken = await setup({ setHidden: vi.fn(async () => { throw new Error('db') }) }).certificates.visibility(viewer, CERT, post({ hidden: true }))
    expect((await broken.json()).error.message).toBe('We could not update this certificate. Please try again.')
  })
})
