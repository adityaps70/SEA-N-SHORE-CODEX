'use client'

import { useState } from 'react'

/**
 * SEO round 1 (10): one series per day as columns (one hue, no legend). Each column shows its date and value on hover
 * and keyboard focus; the same numbers are in the table below the chart.
 */
const DAY_LABEL = new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'short', timeZone: 'UTC' })
const NUMBER = new Intl.NumberFormat('en-IN')

function dayLabel(day: string) {
  return DAY_LABEL.format(new Date(`${day}T00:00:00Z`))
}

export function DailyColumns({ label, unit, points }: { label: string; unit: string; points: Array<{ day: string; value: number }> }) {
  const [active, setActive] = useState<number | null>(null)
  if (!points.length) return <p className="py-8 text-center text-sm text-muted">Nothing counted in this period yet.</p>
  const max = Math.max(1, ...points.map((point) => point.value))
  const current = active === null ? null : points[active]

  return (
    <figure className="m-0">
      <div className="relative">
        <div className="pointer-events-none absolute inset-x-0 top-0 border-t border-dashed border-mist-200" aria-hidden="true" />
        <span className="pointer-events-none absolute -top-2.5 right-0 bg-white pl-1 text-xs tabular-nums text-muted" aria-hidden="true">{NUMBER.format(max)}</span>
        <div role="list" aria-label={`${label} per day`} className="flex h-40 items-end gap-[2px] border-b border-mist-300 pt-3" onPointerLeave={() => setActive(null)}>
          {points.map((point, index) => (
            <div key={point.day} role="listitem" className="flex h-full min-w-0 flex-1 items-end justify-center">
              <button
                type="button"
                aria-label={`${dayLabel(point.day)}: ${NUMBER.format(point.value)} ${unit}`}
                onPointerEnter={() => setActive(index)}
                onFocus={() => setActive(index)}
                onBlur={() => setActive(null)}
                className="group flex h-full w-full max-w-6 items-end justify-center focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ocean-600"
              >
                <span
                  className={`block w-full rounded-t-[4px] ${active === index ? 'bg-navy-700' : 'bg-navy-900'}`}
                  style={{ height: `${Math.max(point.value > 0 ? 2 : 0, (point.value / max) * 100)}%` }}
                />
              </button>
            </div>
          ))}
        </div>
        {current ? (
          <div role="status" className="pointer-events-none absolute -top-1 left-1/2 -translate-x-1/2 rounded-lg border border-mist-200 bg-white px-2.5 py-1 text-xs shadow-sm">
            <strong className="text-sm tabular-nums text-navy-950">{NUMBER.format(current.value)}</strong> <span className="text-muted">{unit} · {dayLabel(current.day)}</span>
          </div>
        ) : null}
      </div>
      <figcaption className="mt-1 flex justify-between text-xs text-muted">
        <span>{dayLabel(points[0]!.day)}</span>
        <span>{dayLabel(points[points.length - 1]!.day)}</span>
      </figcaption>
      <details className="mt-2 text-sm">
        <summary className="cursor-pointer text-xs font-semibold text-ocean-700">Show as a table</summary>
        <table className="mt-2 w-full text-left text-sm">
          <thead><tr className="text-xs text-muted"><th className="py-1 font-medium">Day</th><th className="py-1 text-right font-medium">{label}</th></tr></thead>
          <tbody>
            {points.map((point) => (
              <tr key={point.day} className="border-t border-mist-100"><td className="py-1">{dayLabel(point.day)}</td><td className="py-1 text-right tabular-nums">{NUMBER.format(point.value)}</td></tr>
            ))}
          </tbody>
        </table>
      </details>
    </figure>
  )
}
