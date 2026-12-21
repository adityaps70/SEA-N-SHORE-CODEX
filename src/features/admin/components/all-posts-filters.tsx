import Link from 'next/link'
import { primaryButtonClass, secondaryButtonClass } from '@/components/ui/interactive-styles'
import { COUNTRY_OPTIONS, countryName } from '@/features/countries/catalog'
import {
  ALL_POSTS_PLACE_LABELS,
  ALL_POSTS_PLACES,
  ALL_POSTS_POST_TYPE_LABELS,
  ALL_POSTS_POST_TYPES,
  allPostsPlaceValue,
  hasAllPostsFilters,
  type AllPostsFilters,
} from '../all-posts/filters'
import type { AllPostsPlaceOptions } from '../all-posts/repository'

const fieldClass = 'mt-1 block min-h-10 w-full rounded-lg border border-mist-200 bg-white px-2.5 text-sm font-medium text-ink outline-none focus:border-ocean-500'
const labelClass = 'block text-xs font-bold uppercase tracking-[0.08em] text-muted'

/**
 * Admin › All posts filters: a plain GET form, so every filter is in the address (shareable, and the browser's back
 * button works). Applying filters starts again from the newest post.
 */
export function AllPostsFiltersForm({
  filters,
  places,
  countries,
}: {
  filters: AllPostsFilters
  places: AllPostsPlaceOptions
  /** The countries to offer; null offers every country (platform administrators). */
  countries: readonly string[] | null
}) {
  const countryOptions = countries
    ? countries.map((code) => ({ code, name: countryName(code) ?? code }))
    : COUNTRY_OPTIONS
  return (
    <form method="get" action="/admin/posts" aria-label="Filter posts" className="rounded-xl border border-mist-100 bg-white p-4">
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <label className={labelClass}>
          From (IST)
          <input type="date" name="from" defaultValue={filters.from ?? ''} className={fieldClass} />
        </label>
        <label className={labelClass}>
          To (IST)
          <input type="date" name="to" defaultValue={filters.to ?? ''} className={fieldClass} />
        </label>
        <label className={labelClass}>
          Post type
          <select name="type" defaultValue={filters.postType ?? ''} className={fieldClass}>
            <option value="">All types</option>
            {ALL_POSTS_POST_TYPES.map((type) => <option key={type} value={type}>{ALL_POSTS_POST_TYPE_LABELS[type]}</option>)}
          </select>
        </label>
        <label className={labelClass}>
          Posted in
          <select name="in" defaultValue={filters.postedIn ?? ''} className={fieldClass}>
            <option value="">Anywhere</option>
            {ALL_POSTS_PLACES.map((place) => <option key={place} value={place}>{ALL_POSTS_PLACE_LABELS[place]}</option>)}
          </select>
        </label>
        <label className={labelClass}>
          Community or organization
          <select name="place" defaultValue={allPostsPlaceValue(filters)} className={fieldClass}>
            <option value="">Any</option>
            {places.communities.length ? (
              <optgroup label="Communities">
                {places.communities.map((community) => (
                  <option key={community.id} value={`community:${community.id}`}>
                    {community.name}{community.isPrivate ? ' (private)' : ''}{community.archived ? ' (archived)' : ''}
                  </option>
                ))}
              </optgroup>
            ) : null}
            {places.organizations.length ? (
              <optgroup label="Organizations">
                {places.organizations.map((organization) => (
                  <option key={organization.id} value={`organization:${organization.id}`}>{organization.name}</option>
                ))}
              </optgroup>
            ) : null}
          </select>
        </label>
        <label className={labelClass}>
          Country
          <select name="country" defaultValue={filters.country ?? ''} className={fieldClass}>
            <option value="">{countries ? 'All my countries' : 'All countries'}</option>
            {countryOptions.map((country) => <option key={country.code} value={country.code}>{country.name}</option>)}
          </select>
        </label>
        <label className={labelClass}>
          Reports
          <select name="reported" defaultValue={filters.reported ?? ''} className={fieldClass}>
            <option value="">Reported or not</option>
            <option value="yes">Reported</option>
            <option value="no">Not reported</option>
          </select>
        </label>
        <label className="flex min-h-10 items-center gap-2 self-end text-sm font-semibold text-navy-950">
          <input type="checkbox" name="contact" value="1" defaultChecked={filters.hasContact} className="size-4 accent-ocean-700" />
          Has links or phone numbers
        </label>
        <label className="flex min-h-10 items-center gap-2 self-end text-sm font-semibold text-navy-950">
          <input type="checkbox" name="media" value="1" defaultChecked={filters.hasMedia} className="size-4 accent-ocean-700" />
          Has photos or videos
        </label>
      </div>
      <div className="mt-4 flex flex-wrap items-center gap-2">
        <button type="submit" className={primaryButtonClass}>Apply filters</button>
        {hasAllPostsFilters(filters) ? <Link href="/admin/posts" className={secondaryButtonClass}>Clear filters</Link> : null}
      </div>
    </form>
  )
}
