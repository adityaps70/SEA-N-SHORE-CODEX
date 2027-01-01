'use client'

import { useId } from 'react'
import {
  COURSE_AUDIENCE_OPTIONS,
  COURSE_AUDIENCE_QUESTION,
  type CourseAudience,
} from '../company-training/private-training-rules'

/**
 * Private training 3c (owner, 29 Dec 2026): "Who is this course for?", asked of organizations with private training on.
 * Nothing is pre-selected: `value` stays null until someone chooses, and the radios are required.
 */
export function CourseAudienceQuestion({
  value,
  onChange,
  disabled = false,
  staffDisabled = false,
  name,
  description,
}: {
  value: CourseAudience | null
  onChange: (audience: CourseAudience) => void
  disabled?: boolean
  /** "Only our staff" can't be chosen right now (private training switched off). */
  staffDisabled?: boolean
  name?: string
  description?: string
}) {
  const id = useId()
  const groupName = name ?? `course-audience-${id}`
  return (
    <fieldset className="m-0 min-w-0 border-0 p-0" aria-describedby={description ? `${id}-description` : undefined}>
      <legend className="text-sm font-bold text-navy-950">
        {COURSE_AUDIENCE_QUESTION} <span className="font-normal text-muted">(required)</span>
      </legend>
      {description ? <p id={`${id}-description`} className="mt-1 text-sm leading-6 text-muted">{description}</p> : null}
      <div className="mt-3 grid gap-3 sm:grid-cols-2">
        {COURSE_AUDIENCE_OPTIONS.map((option) => {
          const selected = value === option.value
          const optionDisabled = disabled || (option.value === 'staff' && staffDisabled && !selected)
          return (
            <label
              key={option.value}
              className={`flex cursor-pointer items-start gap-3 rounded-2xl border p-4 transition ${
                selected ? 'border-teal-500 bg-teal-50/60 ring-1 ring-teal-100' : 'border-mist-100 bg-white hover:border-teal-300'
              } ${optionDisabled ? 'cursor-not-allowed opacity-60' : ''}`}
            >
              <input
                type="radio"
                name={groupName}
                value={option.value}
                checked={selected}
                required
                disabled={optionDisabled}
                onChange={() => onChange(option.value)}
                className="mt-1"
              />
              <span className="min-w-0">
                <span className="block text-sm font-bold text-navy-950">{option.label}</span>
                <span className="mt-1 block text-xs leading-5 text-muted">{option.help}</span>
              </span>
            </label>
          )
        })}
      </div>
    </fieldset>
  )
}
