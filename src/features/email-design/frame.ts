/**
 * The shared frame and blocks for every member email (owner-approved design, 2 Jan 2027; the design pack's new.mjs,
 * ported as is). Table layouts only, so Outlook renders them; inline styles; a light colour scheme; every image has
 * a text fallback, so the email still reads with images blocked. Callers pass plain text: everything is escaped here,
 * except `raw` paragraphs and the `body` a caller builds from these blocks.
 */
import { BUSINESS } from '@/config/business'
import { SOCIAL_LINKS } from '@/components/navigation/social-links'

export type Tone = 'ocean' | 'green' | 'amber' | 'red' | 'gold'

const F = 'font-family:Arial,Helvetica,sans-serif;'
const TONE: Record<Tone, [background: string, text: string]> = {
  ocean: ['#e6f2f7', '#075e82'],
  green: ['#e5f5ee', '#0b6b4f'],
  amber: ['#fdf3df', '#8a5a00'],
  red: ['#fdeaea', '#a12b2b'],
  gold: ['#f8efd8', '#7a5a12'],
}

/** The registered office town, as in the approved footer (the GST invoice address is in Panvel). */
export const EMAIL_FOOTER_PLACE = 'Panvel, Maharashtra, India'

export function escapeEmailHtml(value: unknown): string {
  return String(value).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;')
}
const esc = escapeEmailHtml

/** Where the two email images are served: <site>/brand/email (public/brand/email). */
export function emailImageBase(siteUrl: string) {
  return `${siteUrl.replace(/\/+$/, '')}/brand/email`
}

export const pill = (text: string, tone: Tone = 'ocean') =>
  `<table role="presentation" cellpadding="0" cellspacing="0"><tr><td style="background:${TONE[tone][0]};color:${TONE[tone][1]};${F}font-size:12px;font-weight:bold;padding:6px 12px;border-radius:999px">${esc(text)}</td></tr></table>`

export const paragraph = (text: string, o: { mb?: number; size?: number; color?: string; raw?: boolean } = {}) =>
  `<p style="margin:0 0 ${o.mb ?? 16}px;${F}font-size:${o.size ?? 16}px;line-height:1.6;color:${o.color ?? '#24404f'}">${o.raw ? text : esc(text)}</p>`

export type FactRow = [label: string, value: string, strong?: boolean]

export const facts = (rows: FactRow[]) =>
  `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f3f8fa;border-radius:12px;margin:4px 0 20px">${rows.map(([a, b, strong], i) => `<tr><td style="${F}font-size:14px;color:#5a7180;padding:${i ? 10 : 16}px 8px ${i === rows.length - 1 ? 16 : 10}px 18px;vertical-align:top;${i ? 'border-top:1px solid #dfeaef;' : ''}">${esc(a)}</td><td align="right" style="${F}font-size:${strong ? 18 : 14}px;font-weight:bold;color:#071b2d;padding:${i ? 10 : 16}px 18px ${i === rows.length - 1 ? 16 : 10}px 8px;vertical-align:top;${i ? 'border-top:1px solid #dfeaef;' : ''}">${esc(b)}</td></tr>`).join('')}</table>`

export const codeBox = (label: string, value: string, sub: string, small = false) =>
  `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f3f8fa;border:1px solid #cfe1e9;border-radius:14px;margin:4px 0 20px"><tr><td align="center" style="padding:22px 16px"><div style="${F}font-size:12px;font-weight:bold;letter-spacing:.08em;color:#5a7180;text-transform:uppercase">${esc(label)}</div><div style="font-family:'Courier New',Courier,monospace;font-size:${small ? 24 : 38}px;font-weight:bold;letter-spacing:${small ? '.04em' : '.22em'};color:#071b2d;padding:8px 0 6px ${small ? 0 : '.22em'}">${esc(value)}</div><div style="${F}font-size:13px;color:#5a7180">${esc(sub)}</div></td></tr></table>`

export const note = (text: string, tone: Tone = 'ocean', title?: string) =>
  `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:4px 0 20px"><tr><td width="4" style="background:${TONE[tone][1]};border-radius:4px 0 0 4px;font-size:0">&nbsp;</td><td style="background:${TONE[tone][0]};border-radius:0 10px 10px 0;padding:14px 16px;${F}font-size:14px;line-height:1.55;color:#24404f">${title ? `<strong style="color:${TONE[tone][1]}">${esc(title)}</strong><br>` : ''}${esc(text).replaceAll('\n\n', '<br><br>')}</td></tr></table>`

/** Up to two initials from the name, e.g. "Meera Nair" → "MN". */
export function initials(name: string) {
  return name.trim().split(/\s+/).filter(Boolean).map((part) => [...part][0]).slice(0, 2).join('').toUpperCase() || '?'
}

export const person = (name: string, did: string) =>
  `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f3f8fa;border-radius:14px;margin:4px 0 22px"><tr><td width="56" style="padding:18px 0 18px 18px"><table role="presentation" cellpadding="0" cellspacing="0"><tr><td align="center" width="52" height="52" style="background:#075e82;border-radius:26px;${F}font-size:19px;font-weight:bold;color:#ffffff">${esc(initials(name))}</td></tr></table></td><td style="padding:18px 18px 18px 14px"><div style="${F}font-size:17px;font-weight:bold;color:#071b2d;word-break:break-word">${esc(name)}</div><div style="${F}font-size:14px;color:#5a7180;padding-top:3px">${esc(did)}</div></td></tr></table>`

export const course = (name: string, line?: string, right?: [big: string, small: string]) =>
  `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#0b3a53;border-radius:14px;margin:4px 0 22px"><tr><td style="padding:20px"><div style="${F}font-size:11px;font-weight:bold;letter-spacing:.1em;color:#8fd0e6">COURSE</div><div style="${F}font-size:19px;font-weight:bold;color:#ffffff;padding-top:4px;line-height:1.3;word-break:break-word">${esc(name)}</div>${line ? `<div style="${F}font-size:14px;color:#cfe3ec;padding-top:6px;line-height:1.5">${esc(line)}</div>` : ''}</td>${right ? `<td align="center" width="110" style="padding:20px 20px 20px 0"><div style="${F}font-size:30px;font-weight:bold;color:#ffffff">${esc(right[0])}</div><div style="${F}font-size:12px;font-weight:bold;color:#9fe0c4">${esc(right[1])}</div></td>` : ''}</tr></table>`

export const steps = (list: string[]) =>
  `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:0 0 18px">${list.map((text, i) => `<tr><td width="34" valign="top" style="padding:0 0 12px"><table role="presentation" cellpadding="0" cellspacing="0"><tr><td align="center" width="24" height="24" style="background:#e6f2f7;border-radius:12px;${F}font-size:12px;font-weight:bold;color:#075e82">${i + 1}</td></tr></table></td><td style="${F}font-size:15px;line-height:1.55;color:#24404f;padding:0 0 12px">${esc(text)}</td></tr>`).join('')}</table>`

export const section = (text: string) =>
  `<div style="${F}font-size:12px;font-weight:bold;letter-spacing:.08em;color:#075e82;text-transform:uppercase;padding:14px 0 8px">${esc(text)}</div>`

export const item = (text: string, url: string, meta?: string, tag?: string) =>
  `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border:1px solid #dfeaef;border-radius:12px;margin:0 0 10px"><tr><td style="padding:14px 16px"><a href="${esc(url)}" style="${F}font-size:16px;font-weight:bold;color:#071b2d;text-decoration:none;line-height:1.35;word-break:break-word">${esc(text)}</a>${meta ? `<div style="${F}font-size:13px;color:#5a7180;padding-top:4px">${esc(meta)}</div>` : ''}${tag ? `<div style="${F}font-size:12px;font-weight:bold;color:#0b6b4f;padding-top:6px">${esc(tag)}</div>` : ''}</td><td align="right" width="30" style="padding-right:16px;${F}font-size:20px;color:#075e82">&rsaquo;</td></tr></table>`

const button = (label: string, url: string, gold?: boolean) =>
  `<table role="presentation" cellpadding="0" cellspacing="0" style="margin:4px 0 6px"><tr><td style="background:${gold ? '#8a6416' : '#075e82'};border-radius:10px"><a href="${esc(url)}" style="display:inline-block;${F}font-size:16px;font-weight:bold;color:#ffffff;text-decoration:none;padding:14px 26px">${esc(label)}</a></td></tr></table>`

const footerLink = (label: string, url: string) => `<a href="${esc(url)}" style="color:#4f6472;text-decoration:underline">${esc(label)}</a>`

export type EmailFrame = {
  siteUrl: string
  /** Top-right label in the header, e.g. "Billing". */
  area: string
  /** Hidden preview line shown by inboxes after the subject. */
  preheader: string
  tag?: [text: string, tone: Tone]
  title: string
  /** Built from the blocks above (already escaped). */
  body: string
  cta?: [label: string, url: string]
  second?: [label: string, url: string]
  /** Why the member gets this email. */
  why: string
  /** "Turn off <label>" and "Email settings" links, for emails with a per-kind switch. */
  unsubscribe?: { label: string; url: string; settingsUrl: string }
  /** Newsletter "Unsubscribe" and "Manage topics" links. */
  newsletter?: { unsubscribeUrl: string; manageUrl: string }
  gold?: boolean
}

export function renderEmailFrame(o: EmailFrame): string {
  const site = o.siteUrl.replace(/\/+$/, '')
  const img = emailImageBase(site)
  const line = o.gold ? '#c99a3b' : '#1793b8'
  const socials = ([['LinkedIn', SOCIAL_LINKS.linkedin], ['Instagram', SOCIAL_LINKS.instagram], ['Facebook', SOCIAL_LINKS.facebook]] as const)
    .filter(([, url]) => url)
    .map(([label, url]) => footerLink(label, url))
  const footerLinks = [footerLink('Help', `${site}/help`), ...socials].join(' &nbsp;·&nbsp; ')
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="color-scheme" content="light"><title>${esc(o.title)}</title></head>
<body style="margin:0;padding:0;background:#eef4f7">
<div style="display:none;max-height:0;overflow:hidden;opacity:0">${esc(o.preheader)}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#eef4f7"><tr><td align="center" style="padding:24px 12px">
<table role="presentation" width="600" cellpadding="0" cellspacing="0" style="width:100%;max-width:600px">
<tr><td style="background:#071b2d;border-radius:16px 16px 0 0;padding:20px 28px"><table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td><a href="${esc(site)}"><img src="${esc(img)}/email-logo-white-on-navy.png" width="168" alt="Sea N Shore" style="display:block;border:0;width:168px;height:auto;${F}font-size:20px;font-weight:bold;color:#ffffff"></a></td><td align="right" style="${F}font-size:13px;color:#a9c3d1">${esc(o.area)}</td></tr></table></td></tr>
<tr><td style="background:${line};height:4px;font-size:0;line-height:0">&nbsp;</td></tr>
<tr><td style="background:#ffffff;border-radius:0 0 16px 16px;padding:30px 28px 28px">
${o.tag ? pill(o.tag[0], o.tag[1]) + '<div style="height:14px;font-size:0">&nbsp;</div>' : ''}<h1 style="margin:0 0 12px;${F}font-size:25px;line-height:1.25;color:#071b2d;word-break:break-word">${esc(o.title)}</h1>
${o.body}
${o.cta ? button(o.cta[0], o.cta[1], o.gold) : ''}${o.second ? `<p style="margin:14px 0 0;${F}font-size:14px"><a href="${esc(o.second[1])}" style="color:#075e82;font-weight:bold">${esc(o.second[0])}</a></p>` : ''}
</td></tr>
<tr><td style="padding:22px 28px 8px"><table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td width="44" valign="top"><img src="${esc(img)}/email-mark-teal.png" width="32" alt="" style="display:block;border:0;width:32px;height:auto"></td><td style="${F}font-size:12px;line-height:1.65;color:#4f6472">${esc(o.why)}${o.newsletter ? `<br>${footerLink('Unsubscribe', o.newsletter.unsubscribeUrl)} &nbsp;·&nbsp; ${footerLink('Manage topics', o.newsletter.manageUrl)}` : ''}${o.unsubscribe ? `<br>${footerLink('Turn off ' + o.unsubscribe.label, o.unsubscribe.url)} &nbsp;·&nbsp; ${footerLink('Email settings', o.unsubscribe.settingsUrl)}` : ''}<br>${footerLinks}<br>${esc(BUSINESS.legalName)}, ${esc(EMAIL_FOOTER_PLACE)}</td></tr></table></td></tr>
</table></td></tr></table></body></html>`
}
