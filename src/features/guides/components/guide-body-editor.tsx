'use client'

import { EditorContent, useEditor, useEditorState, type Editor } from '@tiptap/react'
import StarterKit from '@tiptap/starter-kit'
import { TableKit } from '@tiptap/extension-table'
import { useState } from 'react'
import { Bold, Heading2, Heading3, Italic, Link2, List, ListOrdered, Quote, Redo2, Table2, Trash2, Undo2 } from 'lucide-react'

/**
 * SEO round 1 (8): the guide article editor. Headings, bold and italics, links, lists, quotes and tables; no images
 * inside the article (the guide has a cover). It produces HTML that the server sanitizes again before saving.
 */
function ToolbarButton({ label, active = false, disabled = false, onClick, children }: {
  label: string
  active?: boolean
  disabled?: boolean
  onClick: () => void
  children: React.ReactNode
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      aria-pressed={active}
      disabled={disabled}
      onMouseDown={(event) => event.preventDefault()}
      onClick={onClick}
      className={`inline-flex size-9 items-center justify-center rounded-lg transition focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-teal-600 disabled:opacity-40 ${active ? 'bg-navy-950 text-white' : 'text-navy-900 hover:bg-mist-100'}`}
    >
      {children}
    </button>
  )
}

function Toolbar({ editor }: { editor: Editor }) {
  const [error, setError] = useState<string | null>(null)
  const state = useEditorState({
    editor,
    selector: ({ editor: current }) => ({
      bold: current.isActive('bold'),
      italic: current.isActive('italic'),
      h2: current.isActive('heading', { level: 2 }),
      h3: current.isActive('heading', { level: 3 }),
      bullet: current.isActive('bulletList'),
      ordered: current.isActive('orderedList'),
      quote: current.isActive('blockquote'),
      link: current.isActive('link'),
      table: current.isActive('table'),
      canUndo: current.can().undo(),
      canRedo: current.can().redo(),
    }),
  })

  function setLink() {
    const previous = editor.getAttributes('link').href as string | undefined
    const url = window.prompt('Link address (https://… or /jobs/…)', previous ?? 'https://')
    if (url === null) return
    const href = url.trim()
    if (!href) {
      editor.chain().focus().extendMarkRange('link').unsetLink().run()
      return
    }
    if (!/^(https?:\/\/|mailto:|\/(?!\/))/i.test(href)) {
      setError('Links must start with https://, http://, mailto: or / (a page on Sea N Shore).')
      return
    }
    setError(null)
    editor.chain().focus().extendMarkRange('link').setLink({ href }).run()
  }

  return (
    <div className="border-b border-mist-200 bg-mist-50/70 px-2 py-1.5">
      <div role="toolbar" aria-label="Formatting" className="flex flex-wrap items-center gap-0.5">
        <ToolbarButton label="Heading" active={state.h2} onClick={() => editor.chain().focus().toggleHeading({ level: 2 }).run()}><Heading2 className="size-4" aria-hidden="true" /></ToolbarButton>
        <ToolbarButton label="Subheading" active={state.h3} onClick={() => editor.chain().focus().toggleHeading({ level: 3 }).run()}><Heading3 className="size-4" aria-hidden="true" /></ToolbarButton>
        <span aria-hidden="true" className="mx-1 h-5 w-px bg-mist-200" />
        <ToolbarButton label="Bold" active={state.bold} onClick={() => editor.chain().focus().toggleBold().run()}><Bold className="size-4" aria-hidden="true" /></ToolbarButton>
        <ToolbarButton label="Italic" active={state.italic} onClick={() => editor.chain().focus().toggleItalic().run()}><Italic className="size-4" aria-hidden="true" /></ToolbarButton>
        <ToolbarButton label="Link" active={state.link} onClick={setLink}><Link2 className="size-4" aria-hidden="true" /></ToolbarButton>
        <span aria-hidden="true" className="mx-1 h-5 w-px bg-mist-200" />
        <ToolbarButton label="Bulleted list" active={state.bullet} onClick={() => editor.chain().focus().toggleBulletList().run()}><List className="size-4" aria-hidden="true" /></ToolbarButton>
        <ToolbarButton label="Numbered list" active={state.ordered} onClick={() => editor.chain().focus().toggleOrderedList().run()}><ListOrdered className="size-4" aria-hidden="true" /></ToolbarButton>
        <ToolbarButton label="Quote" active={state.quote} onClick={() => editor.chain().focus().toggleBlockquote().run()}><Quote className="size-4" aria-hidden="true" /></ToolbarButton>
        <ToolbarButton label="Insert table" active={state.table} disabled={state.table} onClick={() => editor.chain().focus().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run()}><Table2 className="size-4" aria-hidden="true" /></ToolbarButton>
        <span aria-hidden="true" className="mx-1 h-5 w-px bg-mist-200" />
        <ToolbarButton label="Undo" disabled={!state.canUndo} onClick={() => editor.chain().focus().undo().run()}><Undo2 className="size-4" aria-hidden="true" /></ToolbarButton>
        <ToolbarButton label="Redo" disabled={!state.canRedo} onClick={() => editor.chain().focus().redo().run()}><Redo2 className="size-4" aria-hidden="true" /></ToolbarButton>
      </div>
      {state.table ? (
        <div role="toolbar" aria-label="Table" className="mt-1 flex flex-wrap items-center gap-1 text-xs font-semibold">
          {([
            ['Add row', () => editor.chain().focus().addRowAfter().run()],
            ['Add column', () => editor.chain().focus().addColumnAfter().run()],
            ['Remove row', () => editor.chain().focus().deleteRow().run()],
            ['Remove column', () => editor.chain().focus().deleteColumn().run()],
          ] as const).map(([label, action]) => (
            <button key={label} type="button" onMouseDown={(event) => event.preventDefault()} onClick={action} className="rounded-lg border border-mist-200 bg-white px-2.5 py-1.5 text-navy-900 transition hover:border-teal-300">
              {label}
            </button>
          ))}
          <button type="button" onMouseDown={(event) => event.preventDefault()} onClick={() => editor.chain().focus().deleteTable().run()} className="inline-flex items-center gap-1 rounded-lg border border-rose-200 bg-white px-2.5 py-1.5 text-rose-700 transition hover:bg-rose-50">
            <Trash2 className="size-3.5" aria-hidden="true" /> Delete table
          </button>
        </div>
      ) : null}
      {error ? <p role="alert" className="px-1 pt-1 text-xs font-semibold text-rose-700">{error}</p> : null}
    </div>
  )
}

export function GuideBodyEditor({ id, value, onChange, invalid = false, describedBy }: {
  id: string
  value: string
  onChange: (html: string) => void
  invalid?: boolean
  describedBy?: string
}) {
  const editor = useEditor({
    immediatelyRender: false,
    extensions: [
      StarterKit.configure({
        heading: { levels: [2, 3] },
        codeBlock: false,
        code: false,
        underline: false,
        link: { openOnClick: false, autolink: true, protocols: ['https', 'http', 'mailto'], defaultProtocol: 'https' },
      }),
      TableKit.configure({ table: { resizable: false } }),
    ],
    content: value,
    editorProps: {
      attributes: {
        id,
        'aria-labelledby': `${id}-label`,
        ...(describedBy ? { 'aria-describedby': describedBy } : {}),
        'aria-invalid': invalid ? 'true' : 'false',
        'aria-multiline': 'true',
        role: 'textbox',
        class: 'lesson-article min-h-80 px-4 py-3 text-[15px] leading-7 text-navy-950 outline-none',
      },
    },
    onUpdate: ({ editor: current }) => onChange(current.isEmpty ? '' : current.getHTML()),
  })

  return (
    <div className={`overflow-hidden rounded-xl border bg-white focus-within:border-teal-500 focus-within:ring-2 focus-within:ring-teal-100 ${invalid ? 'border-red-500' : 'border-mist-200'}`}>
      {editor ? <Toolbar editor={editor} /> : null}
      <EditorContent editor={editor} />
    </div>
  )
}
