import { describe, expect, it, vi } from 'vitest'
import { taxDocumentEmail } from './tax-document-email'
import { getInvoiceForViewer } from './tax-document-queries'
import { sampleInvoice } from './tax-test-fixtures'

vi.mock('@/lib/db/client', () => ({ query: vi.fn(), withTransaction: vi.fn() }))

/** Founding Member: lifetime plan invoices in the email and the viewer check (no course order behind them). */

const LIFETIME_ORDER = '44444444-4444-4444-8444-444444444444'
const lifetimeInvoice = () => sampleInvoice({ orderId: null, lifetimeOrderId: LIFETIME_ORDER, orderReference: 'pln_44444444444444448444444444444444' })

describe('lifetime plan invoice email', () => {
  it('thanks a Founding Member and points to Plan & billing, not My Learning', () => {
    const email = taxDocumentEmail({ invoice: lifetimeInvoice(), courseTitle: '', siteUrl: 'https://www.example.invalid' })
    expect(email.text).toContain('Thank you for becoming a Founding Member.')
    expect(email.text).toContain('Settings, under Plan & billing')
    expect(email.text).toContain('Plan & billing: https://www.example.invalid/settings/billing')
    expect(email.text).not.toContain('course')
    expect(email.html).toContain('>Plan &amp; billing</a>')
  })

  it('names the plan on a credit note', () => {
    const email = taxDocumentEmail({
      invoice: lifetimeInvoice(),
      note: { id: 'n', creditNoteNumber: 'SNC/26-27/000001', invoiceId: 'i', noteDate: '2027-01-07', issuedAt: '2027-01-07T00:00:00.000Z', reason: 'Refund', taxableMinor: 1, cgstMinor: 0, sgstMinor: 0, igstMinor: 0, totalMinor: 5_000_000 } as never,
      courseTitle: '',
    })
    expect(email.text).toContain('Your purchase of the Founding Member plan was refunded.')
  })

  it('keeps the course wording for course invoices', () => {
    const email = taxDocumentEmail({ invoice: sampleInvoice(), courseTitle: 'Engine Room Basics' })
    expect(email.text).toContain('Thank you for buying "Engine Room Basics".')
    expect(email.text).toContain('My purchases:')
  })
})

describe('who may open a lifetime plan invoice', () => {
  const query = vi.fn(async (text: string) => {
    if (text.includes('from public.tax_invoices')) return [{ ...rowOf(lifetimeInvoice()) }]
    throw new Error(`no other query expected: ${text.slice(0, 40)}`)
  })

  it('the buyer, and an administrator; nobody else, and no course-order lookup with an empty id', async () => {
    const invoice = lifetimeInvoice()
    await expect(getInvoiceForViewer(invoice.id, { profileId: invoice.buyerProfileId!, canViewAll: async () => false }, query)).resolves.toMatchObject({ lifetimeOrderId: LIFETIME_ORDER, orderId: null })
    await expect(getInvoiceForViewer(invoice.id, { profileId: '55555555-5555-4555-8555-555555555555', canViewAll: async () => false }, query)).resolves.toBeNull()
    await expect(getInvoiceForViewer(invoice.id, { profileId: '55555555-5555-4555-8555-555555555555', canViewAll: async () => true }, query)).resolves.not.toBeNull()
  })
})

function rowOf(invoice: ReturnType<typeof sampleInvoice>) {
  return {
    id: invoice.id, invoice_number: invoice.invoiceNumber, financial_year: invoice.financialYear, order_id: invoice.orderId,
    lifetime_order_id: invoice.lifetimeOrderId, buyer_profile_id: invoice.buyerProfileId, invoice_date: invoice.invoiceDate,
    issued_at: invoice.issuedAt, supplier: invoice.supplier, buyer_name: invoice.buyerName, buyer_company: invoice.buyerCompany,
    buyer_gstin: invoice.buyerGstin, place_of_supply_code: invoice.placeOfSupplyCode, place_of_supply_name: invoice.placeOfSupplyName,
    supply_type: invoice.supplyType, lut_arn: invoice.lutArn, sac: invoice.sac, description: invoice.description, currency: invoice.currency,
    gst_rate_basis_points: invoice.gstRateBasisPoints, taxable_minor: invoice.taxableMinor, cgst_minor: invoice.cgstMinor,
    sgst_minor: invoice.sgstMinor, igst_minor: invoice.igstMinor, total_minor: invoice.totalMinor, order_reference: invoice.orderReference,
  }
}
