import { cache } from 'react'
import { headers } from 'next/headers'
import { redirect } from 'next/navigation'
import { auth } from './auth'

export interface OnboardedSession {
  user: { id: string; username: string }
}

/**
 * Session lookup for the current request. Wrapped in React `cache()` so the
 * layout, the page and any nested server component share a single Better Auth
 * round-trip instead of hitting the session table once per caller.
 *
 * READ-ONLY on purpose (`disableRefresh`): a server component cannot set
 * cookies, so a refresh performed here would push the expiry of the session
 * ROW while the browser keeps the old cookie — and the row would then look
 * fresh to every later call, so the cookie would never be renewed and the
 * player would be signed out when it lapses, however often the app is opened.
 * The sliding renewal is owned by the client keep-alive instead
 * (components/session-keep-alive.tsx), which goes through the
 * /api/auth/get-session route handler, where Set-Cookie works.
 */
export const getSession = cache(async () =>
  auth.api.getSession({ headers: await headers(), query: { disableRefresh: true } })
)

/** Redirects to /login when unauthenticated. */
export async function requireSession() {
  const session = await getSession()
  if (!session) redirect('/login')
  return session
}

/** Redirects to /login when unauthenticated and to /onboarding when the username is not set. */
export async function requireOnboardedSession(): Promise<OnboardedSession> {
  const session = await requireSession()
  if (!session.user.username) redirect('/onboarding')
  return { user: { id: session.user.id, username: session.user.username } }
}

/**
 * Route-handler counterpart of `requireOnboardedSession`: never redirects, so
 * callers can answer 401 instead of streaming an HTML redirect to `fetch`.
 */
export async function getOnboardedApiSession(): Promise<OnboardedSession | null> {
  const session = await getSession()
  if (!session?.user.username) return null
  return { user: { id: session.user.id, username: session.user.username } }
}
