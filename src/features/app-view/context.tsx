'use client'

import { createContext, useContext, type ReactNode } from 'react'

const InAppView = createContext(false)

/** Set by the app-view layout (src/app/(app-view)/app-view/layout.tsx): everything inside is shown in the store apps. */
export function AppViewProvider({ children }: { children: ReactNode }) {
  return <InAppView.Provider value>{children}</InAppView.Provider>
}

/** True inside the app view (the pages the store apps open), false on the website. */
export function useInAppView() {
  return useContext(InAppView)
}
