import { describe, expect, it, vi } from 'vitest'
import { createSessionRefresher, SESSION_REFRESH_INTERVAL_MS } from './session-refresh'

function setup(overrides: { online?: boolean } = {}) {
  let clock = 1_000_000
  let online = overrides.online ?? true
  const fetchSession = vi.fn(async (): Promise<unknown> => ({}))
  const refresher = createSessionRefresher({
    fetchSession,
    now: () => clock,
    isOnline: () => online,
  })
  return {
    refresher,
    fetchSession,
    advance: (ms: number): void => {
      clock += ms
    },
    setOnline: (value: boolean): void => {
      online = value
    },
  }
}

describe('createSessionRefresher', () => {
  it('renews on the first call', async () => {
    const { refresher, fetchSession } = setup()
    expect(await refresher.refresh()).toBe(true)
    expect(fetchSession).toHaveBeenCalledTimes(1)
  })

  it('throttles calls inside the interval and lets the next one through after it', async () => {
    const { refresher, fetchSession, advance } = setup()
    await refresher.refresh()
    advance(SESSION_REFRESH_INTERVAL_MS - 1)
    expect(await refresher.refresh()).toBe(false)
    advance(1)
    expect(await refresher.refresh()).toBe(true)
    expect(fetchSession).toHaveBeenCalledTimes(2)
  })

  it('does nothing offline and does not consume the throttle', async () => {
    const { refresher, fetchSession, setOnline } = setup({ online: false })
    expect(await refresher.refresh()).toBe(false)
    setOnline(true)
    expect(await refresher.refresh()).toBe(true)
    expect(fetchSession).toHaveBeenCalledTimes(1)
  })

  it('releases the throttle after a failed attempt', async () => {
    const { refresher, fetchSession } = setup()
    fetchSession.mockRejectedValueOnce(new Error('network'))
    expect(await refresher.refresh()).toBe(false)
    expect(await refresher.refresh()).toBe(true)
    expect(fetchSession).toHaveBeenCalledTimes(2)
  })
})
