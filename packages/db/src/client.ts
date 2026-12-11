import { drizzle } from 'drizzle-orm/postgres-js'
import postgres from 'postgres'
import * as schema from './schema/index'

/**
 * Seconds a pooled connection may stay idle before postgres-js closes it (its
 * `idle_timeout` option is in seconds). An idle process then holds no open
 * socket to the database, so a serverless host can let it sleep. Connections are
 * re-opened lazily on the next query.
 */
export const DB_IDLE_TIMEOUT_SECONDS = 20

export interface CreateDbOptions {
  idleTimeoutSeconds?: number
}

export type Db = ReturnType<typeof createDb>

export function createDb(
  url: string,
  { idleTimeoutSeconds = DB_IDLE_TIMEOUT_SECONDS }: CreateDbOptions = {}
) {
  const client = postgres(url, { max: 10, idle_timeout: idleTimeoutSeconds })
  return drizzle(client, { schema })
}
