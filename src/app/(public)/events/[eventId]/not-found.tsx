import { NOT_FOUND_METADATA, NotFoundView } from '@/components/feedback/not-found-view'

// Round H (H5): "Page not found · Sea N Shore", noindex.
export const metadata = NOT_FOUND_METADATA

/** An event that was removed, is not published, or never existed: signed in or not. */
export default function EventNotFound() {
  return (
    <NotFoundView
      eyebrow="Not available"
      title="This event is not available."
      body="Its host may not have published it yet or may have removed it, or the link may be out of date."
      primary={{ href: '/events', label: 'Browse events' }}
      links={[{ href: '/', label: 'Go to Sea N Shore' }]}
    />
  )
}
