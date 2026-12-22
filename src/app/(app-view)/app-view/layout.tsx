import type { Metadata } from 'next'
import type { ReactNode } from 'react'
import { AppViewProvider } from '@/features/app-view/context'
import { APP_VIEW_ROBOTS } from '@/features/app-view/metadata'

export const metadata: Metadata = { robots: APP_VIEW_ROBOTS }

/**
 * The app view (Dec 2026): Terms, Privacy, Copyright, Help and Contact as the store apps open them in their in-app
 * browser. The same page content as the website (fonts and styles come from the root layout), with no site header or
 * footer, and links to pages that sell shown as plain text (src/features/app-view/paths.ts).
 */
export default function AppViewLayout({ children }: { children: ReactNode }) {
  return (
    <AppViewProvider>
      <div data-app-view="" className="min-h-screen bg-mist-50">
        {children}
      </div>
    </AppViewProvider>
  )
}
