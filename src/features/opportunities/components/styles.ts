/** Shared looks of the section, the same as the site's other cards and fields. */
export const cardClass = 'rounded-2xl border border-mist-100 bg-white p-4 shadow-[var(--shadow-card)] sm:p-5'
export const fieldClass = 'min-h-11 w-full min-w-0 rounded-xl border border-mist-200 bg-white px-3.5 text-base text-ink placeholder:text-muted focus:border-ocean-600 focus:outline-none focus:ring-2 focus:ring-ocean-200 aria-[invalid=true]:border-red-500'
export const textareaClass = 'w-full min-w-0 resize-y rounded-xl border border-mist-200 bg-white px-3.5 py-2.5 text-base text-ink placeholder:text-muted focus:border-ocean-600 focus:outline-none focus:ring-2 focus:ring-ocean-200 aria-[invalid=true]:border-red-500'

export function shortDate(value: string | null) {
  return value ? new Date(value).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata' }) : null
}

export function fileSize(bytes: number) {
  return bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`
}
