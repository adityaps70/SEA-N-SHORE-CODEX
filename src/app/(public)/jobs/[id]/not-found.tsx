import { NOT_FOUND_METADATA, NotFoundView } from '@/components/feedback/not-found-view'

// Round H (H5): "Page not found · Sea N Shore", noindex.
export const metadata = NOT_FOUND_METADATA

/** A job that closed, was removed, or never existed (closed and deleted jobs are not found for everyone). */
export default function JobNotFound() {
  return (
    <NotFoundView
      eyebrow="Not available"
      title="This job is no longer available."
      body="Applications may have closed, the poster may have removed it, or the link may be out of date."
      primary={{ href: '/jobs', label: 'Browse jobs' }}
      links={[{ href: '/', label: 'Go to Sea N Shore' }]}
    />
  )
}
