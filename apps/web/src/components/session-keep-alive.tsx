'use client'

import { useEffect } from 'react'
import { authClient } from '@/lib/auth-client'
import { createSessionRefresher } from '@/lib/session-refresh'

/**
 * Keeps the player signed in for as long as the app keeps being opened.
 *
 * `authClient.getSession()` goes through the /api/auth/get-session route
 * handler — the one place where Better Auth can both slide the session expiry
 * and send the renewed cookie back. Server components only read the session
 * (see lib/session.ts), so without this call the cookie set at login would
 * simply run out.
 *
 * Fires at boot and each time the PWA returns to the foreground, throttled.
 * Signed-out visitors (/login, /register) get a harmless `null`.
 */
export function SessionKeepAlive() {
  useEffect(() => {
    const refresher = createSessionRefresher({
      fetchSession: async () => {
        const { error } = await authClient.getSession()
        if (error) throw new Error(error.message ?? 'session refresh failed')
      },
      isOnline: () => navigator.onLine,
    })
    const run = (): void => {
      void refresher.refresh()
    }
    const onVisibilityChange = (): void => {
      if (document.visibilityState === 'visible') run()
    }
    run()
    document.addEventListener('visibilitychange', onVisibilityChange)
    return () => {
      document.removeEventListener('visibilitychange', onVisibilityChange)
    }
  }, [])

  return null
}
