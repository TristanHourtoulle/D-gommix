#!/usr/bin/env node
// Reserves a port window per workspace in the registry shared by every Paradev
// workspace on this machine, so parallel dev servers never collide.
//
// Registry: <paradev home>/port-allocations.json, a flat object mapping an
// absolute workspace path to the first port of its window. The file, its
// mkdir-based lock and the 20-port window follow the convention of Paradev's
// own reference scripts, so repositories using it share the registry safely.
//
// Usage: ports.mjs allocate <workspace-path>   prints the base port
//        ports.mjs release <workspace-path>

import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { connect, createServer } from 'node:net'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'

const HOME_DIR =
  process.env.SUPERSET_HOME_DIR ?? process.env.PARADEV_HOME_DIR ?? join(homedir(), '.paradev')
const REGISTRY_FILE = join(HOME_DIR, 'port-allocations.json')
const LOCK_DIR = join(HOME_DIR, 'port-allocations.lock')
const LOCK_PID_FILE = join(LOCK_DIR, 'pid')

/** Windows start above the ports this machine's other dev servers already use (3000-4010). */
const FIRST_BASE = 4200
const LAST_BASE = 4980
const WINDOW_SIZE = 20
/** Offsets actually used inside a window: web, ws-server. */
const USED_OFFSETS = [0, 1]

const LOCK_TIMEOUT_MS = 30_000
const LOCK_STALE_MS = 300_000
const CONNECT_TIMEOUT_MS = 250

function isLockStale() {
  let holderPid = Number.NaN
  try {
    holderPid = Number(readFileSync(LOCK_PID_FILE, 'utf8').trim())
  } catch (error) {
    // The holder has not written its pid yet (or never will): fall back to the age check.
    if (error.code !== 'ENOENT') throw error
  }
  if (Number.isInteger(holderPid) && holderPid > 0) {
    try {
      process.kill(holderPid, 0)
    } catch (error) {
      if (error.code === 'ESRCH') return true
    }
  }
  try {
    return Date.now() - statSync(LOCK_DIR).mtimeMs >= LOCK_STALE_MS
  } catch (error) {
    // The lock vanished between the two checks: it is free to take.
    if (error.code === 'ENOENT') return true
    throw error
  }
}

async function withLock(task) {
  mkdirSync(HOME_DIR, { recursive: true })
  const deadline = Date.now() + LOCK_TIMEOUT_MS
  for (;;) {
    try {
      mkdirSync(LOCK_DIR)
      break
    } catch (error) {
      if (error.code !== 'EEXIST') throw error
      if (isLockStale()) {
        rmSync(LOCK_DIR, { recursive: true, force: true })
        continue
      }
      if (Date.now() > deadline) {
        throw new Error(`Timed out waiting for the port registry lock (${LOCK_DIR})`)
      }
      await sleep(200)
    }
  }
  try {
    writeFileSync(LOCK_PID_FILE, String(process.pid))
    return await task()
  } finally {
    rmSync(LOCK_DIR, { recursive: true, force: true })
  }
}

function readRegistry() {
  if (!existsSync(REGISTRY_FILE)) return {}
  const parsed = JSON.parse(readFileSync(REGISTRY_FILE, 'utf8'))
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(`${REGISTRY_FILE} is not a JSON object`)
  }
  return parsed
}

function writeRegistry(registry) {
  const temporaryFile = `${REGISTRY_FILE}.tmp.${process.pid}`
  writeFileSync(temporaryFile, `${JSON.stringify(registry, null, 2)}\n`)
  renameSync(temporaryFile, REGISTRY_FILE)
}

function canConnect(port, host) {
  return new Promise((resolve) => {
    const socket = connect({ port, host })
    const finish = (isOpen) => {
      socket.destroy()
      resolve(isOpen)
    }
    socket.setTimeout(CONNECT_TIMEOUT_MS, () => finish(false))
    socket.once('connect', () => finish(true))
    socket.once('error', () => finish(false))
  })
}

function canBind(port) {
  return new Promise((resolve) => {
    const server = createServer()
    server.once('error', () => resolve(false))
    server.listen(port, () => server.close(() => resolve(true)))
  })
}

/** A port is free when nothing accepts connections on it and it can be bound. */
async function isPortFree(port) {
  if (await canConnect(port, '127.0.0.1')) return false
  if (await canConnect(port, '::1')) return false
  return canBind(port)
}

async function isWindowFree(base) {
  for (const offset of USED_OFFSETS) {
    if (!(await isPortFree(base + offset))) return false
  }
  return true
}

/** Drops reservations whose workspace directory no longer exists. */
function withoutStaleEntries(registry) {
  return Object.fromEntries(
    Object.entries(registry).filter(
      ([workspacePath, base]) => !Number.isInteger(base) || existsSync(workspacePath),
    ),
  )
}

async function allocate(workspacePath) {
  return withLock(async () => {
    const registry = withoutStaleEntries(readRegistry())
    const ownBase = registry[workspacePath]
    if (Number.isInteger(ownBase) && (await isWindowFree(ownBase))) {
      writeRegistry(registry)
      return ownBase
    }

    const takenBases = Object.entries(registry)
      .filter(([otherPath, base]) => otherPath !== workspacePath && Number.isInteger(base))
      .map(([, base]) => base)

    for (let base = FIRST_BASE; base <= LAST_BASE; base += WINDOW_SIZE) {
      if (takenBases.some((taken) => Math.abs(taken - base) < WINDOW_SIZE)) continue
      if (!(await isWindowFree(base))) continue
      writeRegistry({ ...registry, [workspacePath]: base })
      return base
    }
    throw new Error(`No free port window between ${FIRST_BASE} and ${LAST_BASE + WINDOW_SIZE - 1}`)
  })
}

async function release(workspacePath) {
  if (!existsSync(REGISTRY_FILE)) return
  await withLock(async () => {
    const { [workspacePath]: _released, ...remaining } = readRegistry()
    writeRegistry(remaining)
  })
}

const [command, workspacePath] = process.argv.slice(2)

try {
  if (!workspacePath) throw new Error('Usage: ports.mjs <allocate|release> <workspace-path>')
  if (command === 'allocate') {
    process.stdout.write(`${await allocate(workspacePath)}\n`)
  } else if (command === 'release') {
    await release(workspacePath)
  } else {
    throw new Error(`Unknown command: ${command ?? '(none)'}`)
  }
} catch (error) {
  process.stderr.write(`ports: ${error instanceof Error ? error.message : String(error)}\n`)
  process.exit(1)
}
