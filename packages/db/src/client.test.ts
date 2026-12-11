import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import postgres from 'postgres'
import { DB_IDLE_TIMEOUT_SECONDS, createDb, type Db } from './client'
import { TEST_DATABASE_URL } from './test-utils'

describe('createDb configuration', () => {
  it('should close idle connections after DB_IDLE_TIMEOUT_SECONDS by default', async () => {
    const db = createDb('postgres://user:password@localhost:5432/unused')

    expect(DB_IDLE_TIMEOUT_SECONDS).toBeGreaterThan(0)
    expect(db.$client.options.idle_timeout).toBe(DB_IDLE_TIMEOUT_SECONDS)
    expect(db.$client.options.max).toBe(10)

    await db.$client.end()
  })

  it('should accept an explicit idle timeout', async () => {
    const db = createDb('postgres://user:password@localhost:5432/unused', { idleTimeoutSeconds: 1 })

    expect(db.$client.options.idle_timeout).toBe(1)

    await db.$client.end()
  })
})

describe('idle connection reaping (requires docker-compose.test.yml postgres)', () => {
  const admin = postgres(TEST_DATABASE_URL, { max: 1, onnotice: () => {} })
  let db: Db

  beforeAll(() => {
    db = createDb(TEST_DATABASE_URL, { idleTimeoutSeconds: 1 })
  })

  afterAll(async () => {
    await db.$client.end()
    await admin.end()
  })

  it('should close the idle connection and re-open one lazily on the next query', async () => {
    const [first] = await db.$client<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`
    const firstPid = first?.pid
    expect(firstPid).toBeTypeOf('number')

    await new Promise((resolve) => setTimeout(resolve, 2_000))

    const stillOpen = await admin`SELECT 1 FROM pg_stat_activity WHERE pid = ${firstPid ?? -1}`
    expect(stillOpen).toHaveLength(0)

    const [second] = await db.$client<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`
    expect(second?.pid).toBeTypeOf('number')
    expect(second?.pid).not.toBe(firstPid)
  })
})
