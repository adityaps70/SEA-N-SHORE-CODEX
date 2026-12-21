'use client'

import { useId, useState } from 'react'

/** Longer than this (characters or lines), the text starts folded with "Show more". */
const FOLD_CHARACTERS = 600
const FOLD_LINES = 8

export function shouldFoldPostText(text: string) {
  return text.length > FOLD_CHARACTERS || text.split('\n').length > FOLD_LINES
}

/**
 * Admin › All posts: the whole post text. Long text starts folded to eight lines with "Show more"; the full text is
 * always on the page (folding only hides it visually), so search in the browser finds it.
 */
export function AllPostsBody({ text }: { text: string }) {
  const [open, setOpen] = useState(false)
  const id = useId()
  const fold = shouldFoldPostText(text)
  return (
    <div className="mt-2">
      <p id={id} className={`whitespace-pre-wrap break-words text-sm leading-6 text-ink ${fold && !open ? 'line-clamp-8' : ''}`.trim()}>
        {text}
      </p>
      {fold ? (
        <button
          type="button"
          aria-expanded={open}
          aria-controls={id}
          onClick={() => setOpen((value) => !value)}
          className="mt-1 cursor-pointer text-sm font-semibold text-ocean-700 hover:underline"
        >
          {open ? 'Show less' : 'Show more'}
        </button>
      ) : null}
    </div>
  )
}
