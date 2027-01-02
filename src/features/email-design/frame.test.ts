import { describe, expect, it } from 'vitest'
import { BUSINESS } from '@/config/business'
import { codeBox, facts, initials, note, person, renderEmailFrame } from './frame'

const base = { siteUrl: 'https://seanshore.net/', area: 'Billing', preheader: 'Preview line', title: 'Title', body: '<p>Body</p>', why: 'Why you get this.' }

describe('shared email frame (approved design, 2 Jan 2027)', () => {
  it('uses tables only, a light scheme, the logo with a text fallback and the footer links', () => {
    const html = renderEmailFrame(base)
    expect(html).toMatch(/^<!doctype html>/)
    expect(html).toContain('<meta name="color-scheme" content="light">')
    expect(html).not.toMatch(/<div style="display:flex|display:grid/)
    expect(html).toContain('src="https://seanshore.net/brand/email/email-logo-white-on-navy.png" width="168" alt="Sea N Shore"')
    expect(html).toContain('src="https://seanshore.net/brand/email/email-mark-teal.png" width="32" alt=""')
    expect(html).toContain('href="https://seanshore.net/help"')
    expect(html).toContain('https://www.facebook.com/seanshore.in')
    expect(html).toContain(`${BUSINESS.legalName}, Panvel, Maharashtra, India`)
    expect(html).toContain('<div style="display:none;max-height:0;overflow:hidden;opacity:0">Preview line</div>')
  })

  it('escapes every text value, so names cannot inject markup', () => {
    const html = renderEmailFrame({ ...base, title: '<script>x</script>', preheader: '"q" & <b>', why: '<i>' }) + person('<img src=x>', 'did <b>') + facts([['<a>', '&']]) + note('<u>\n\nnext', 'red', '<t>')
    expect(html).not.toMatch(/<script>|<img src=x>|<b>|<i>|<u>|<t>|<a>/)
    expect(html).toContain('&lt;script&gt;')
  })

  it('shows the per-kind unsubscribe links or the newsletter links only when given', () => {
    expect(renderEmailFrame(base)).not.toContain('Turn off')
    const kind = renderEmailFrame({ ...base, unsubscribe: { label: 'comment emails', url: 'https://u/1', settingsUrl: 'https://u/s' } })
    expect(kind).toContain('<a href="https://u/1" style="color:#4f6472;text-decoration:underline">Turn off comment emails</a>')
    expect(kind).toContain('>Email settings</a>')
    const news = renderEmailFrame({ ...base, newsletter: { unsubscribeUrl: 'https://n/u', manageUrl: 'https://n/m' } })
    expect(news).toContain('>Unsubscribe</a>')
    expect(news).toContain('>Manage topics</a>')
  })

  it('wraps long names and titles, and makes initials from any name', () => {
    const long = 'Captain Venkataraghavan Subramaniam Ramachandran-Iyer'
    expect(person(long, 'commented')).toContain('word-break:break-word')
    expect(renderEmailFrame({ ...base, title: long })).toContain('word-break:break-word')
    expect(initials('Meera Nair')).toBe('MN')
    expect(initials('  ')).toBe('?')
    expect(initials('élodie')).toBe('É')
  })

  it('uses the gold accent for Founding Member and certificate emails', () => {
    const html = renderEmailFrame({ ...base, gold: true, cta: ['Go', 'https://x'] })
    expect(html).toContain('background:#c99a3b')
    expect(html).toContain('background:#8a6416')
    expect(codeBox('Your code', '482913', 'Expires')).toContain('482913')
  })
})
