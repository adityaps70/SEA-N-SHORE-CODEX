import { describe, expect, it, vi } from 'vitest'
import { taxDocumentEmail } from './tax-document-email'
import { sampleCreditNote, sampleInvoice } from './tax-test-fixtures'

vi.mock('@/lib/db/client', () => ({ query: vi.fn(), withTransaction: vi.fn() }))

/** Owner (2 Jan 2027): GST invoice and credit note emails in the approved shared frame (tax_course, tax_found, tax_note). */
const SITE = 'https://seanshore.example'
const LOGO = `src="${SITE}/brand/email/email-logo-white-on-navy.png"`

describe('tax document emails in the approved frame', () => {
  it('a course invoice: the course, the invoice number and the total, the GSTIN from the invoice', () => {
    const invoice = sampleInvoice()
    const email = taxDocumentEmail({ invoice, courseTitle: 'Engine Room Basics', siteUrl: SITE })
    expect(email.html).toContain(LOGO)
    expect(email.html).toContain('Thank you for your purchase</h1>')
    expect(email.html).toContain('>Engine Room Basics</div>')
    expect(email.html).toContain(`>${invoice.invoiceNumber}</td>`)
    expect(email.html).toContain('>INR 4,999.00</td>')
    expect(email.html).toContain(`GSTIN ${invoice.supplier.gstin}`)
    expect(email.html).toContain(`href="${SITE}/learn/my-learning?tab=purchases"`)
    expect(email.html).toContain('>My purchases</a>')
  })

  it('escapes the course title and wraps a long one', () => {
    const long = 'Advanced Dynamic Positioning Operations for Offshore Support Vessels and Shuttle Tankers <b>x</b>'
    const email = taxDocumentEmail({ invoice: sampleInvoice(), courseTitle: long, siteUrl: SITE })
    expect(email.html).not.toContain('<b>x</b>')
    expect(email.html).toContain('&lt;b&gt;x&lt;/b&gt;')
    expect(email.html).toContain('word-break:break-word')
  })

  it('a Founding Member invoice: gold, the plan, and Plan & billing', () => {
    const email = taxDocumentEmail({ invoice: sampleInvoice({ orderId: null, lifetimeOrderId: '44444444-4444-4444-8444-444444444444' }), courseTitle: '', siteUrl: SITE })
    expect(email.html).toContain('Welcome aboard, Founding Member</h1>')
    expect(email.html).toContain('>Creator Pro for life</td>')
    expect(email.html).toContain('background:#c99a3b')
    expect(email.html).toContain(`href="${SITE}/settings/billing"`)
    expect(email.html).not.toContain('COURSE')
  })

  it('a credit note: the refund, the note, the invoice and its date; the new subject', () => {
    const invoice = sampleInvoice()
    const note = sampleCreditNote(invoice)
    const email = taxDocumentEmail({ invoice, note, courseTitle: 'Engine Room Basics', siteUrl: SITE })
    expect(email.subject).toBe(`Your refund: credit note ${note.creditNoteNumber}`)
    expect(email.html).toContain('Your purchase was refunded</h1>')
    expect(email.html).toContain(`>${note.creditNoteNumber}</td>`)
    expect(email.html).toContain(`>${invoice.invoiceNumber}, 05 Oct 2026</td>`)
    expect(email.html).toContain('The credit note is attached as a PDF.')
  })
})
