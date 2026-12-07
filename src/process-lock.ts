/** Shared process locks for the Node/Rust database boundary and binary cache. */
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const locks = require('proper-lockfile') as {
  lock(path: string, options: Record<string, unknown>): Promise<() => Promise<void>>
  lockSync(path: string, options: Record<string, unknown>): () => void
}

function options(): Record<string, unknown> {
  return { realpath: false, stale: 10_000, update: 2_000 }
}

export async function withProcessLock<T>(path: string, fn: () => Promise<T>): Promise<T> {
  const release = await locks.lock(path, {
    ...options(), retries: { retries: 600, factor: 1, minTimeout: 50, maxTimeout: 50 },
  })
  try {
    return await fn()
  } finally {
    await release()
  }
}

/** Exit-time cache persistence is best effort when another process holds the lock. */
export function withProcessLockSync<T>(path: string, fn: () => T): T {
  const release = locks.lockSync(path, options())
  try {
    return fn()
  } finally {
    release()
  }
}
