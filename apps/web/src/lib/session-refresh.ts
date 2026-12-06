/** Minimum delay between two renewal round-trips. */
export const SESSION_REFRESH_INTERVAL_MS = 10 * 60 * 1000

export interface SessionRefresherDeps {
  /** Hits the Better Auth session endpoint; that call is what renews the cookie. */
  fetchSession: () => Promise<unknown>
  now?: () => number
  isOnline?: () => boolean
  intervalMs?: number
}

export interface SessionRefresher {
  /** Renews the session unless offline or throttled. Resolves true when a call went out. */
  refresh: () => Promise<boolean>
}

/**
 * Throttled session renewal. The app calls `refresh` at boot and every time it
 * becomes visible again; the throttle keeps a player who flips between apps
 * from hammering the endpoint. A failed attempt releases the throttle so the
 * next foreground retries instead of waiting out the interval.
 */
export function createSessionRefresher(deps: SessionRefresherDeps): SessionRefresher {
  const now = deps.now ?? Date.now
  const isOnline = deps.isOnline ?? ((): boolean => true)
  const intervalMs = deps.intervalMs ?? SESSION_REFRESH_INTERVAL_MS
  let lastAttemptAt: number | null = null

  const refresh = async (): Promise<boolean> => {
    if (!isOnline()) return false
    const at = now()
    if (lastAttemptAt !== null && at - lastAttemptAt < intervalMs) return false
    lastAttemptAt = at
    try {
      await deps.fetchSession()
      return true
    } catch {
      lastAttemptAt = null
      return false
    }
  }

  return { refresh }
}
