import type { ReactNode } from 'react'
import { renderToReadableStream } from 'react-dom/server'

/** Test-only: the HTML of a page, or what it answered instead ("NOT_FOUND", "REDIRECT …", a sign-in error). */
export async function pageHtml(page: () => Promise<ReactNode>): Promise<string> {
  let failure: unknown = null
  try {
    const stream = await renderToReadableStream(await page(), { onError: (error) => { failure ??= error } })
    await stream.allReady
    const html = await new Response(stream).text()
    if (failure) throw failure
    return html
  } catch (error) {
    return error instanceof Error ? `[${error.message}]` : '[failed]'
  }
}
