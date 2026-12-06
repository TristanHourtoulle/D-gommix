import { betterAuth } from 'better-auth'
import { drizzleAdapter } from 'better-auth/adapters/drizzle'
import { jwt } from 'better-auth/plugins'
import * as schema from '@degommix/db/schema'
import { db } from './db'
import { env } from './env'

/**
 * A session lives 60 days and slides: once it is older than a day, the next
 * refresh pushes its expiry (and the cookie's) another 60 days out. Opening the
 * app at least once every two months therefore never asks for the password
 * again. Better Auth's defaults (7 days / 1 day) were too short for an app
 * opened on game nights only.
 */
const SESSION_LIFETIME_SECONDS = 60 * 60 * 24 * 60
const SESSION_RENEWAL_AGE_SECONDS = 60 * 60 * 24

export const auth = betterAuth({
  baseURL: env.BETTER_AUTH_URL,
  secret: env.BETTER_AUTH_SECRET,
  database: drizzleAdapter(db, { provider: 'pg', schema }),
  emailAndPassword: { enabled: true },
  session: {
    expiresIn: SESSION_LIFETIME_SECONDS,
    updateAge: SESSION_RENEWAL_AGE_SECONDS,
  },
  user: {
    additionalFields: {
      username: { type: 'string', required: false, input: false },
    },
  },
  plugins: [
    jwt({
      jwt: {
        expirationTime: '15m',
        definePayload: ({ user }) => ({ username: user.username ?? null }),
      },
    }),
  ],
})
