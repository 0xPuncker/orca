import { stat } from 'node:fs/promises'
import type { RuntimeStore } from '../runtime/construction/runtime-store-contract'
import { DELETED_WORKSPACE_CODEX_LOGS_NOTICE_BYTES } from '../../shared/diagnostics/perf-notice-signals'
import {
  getCodexHistoryDiskUsage,
  releaseCodexHistoryDiskUsage
} from '../codex/history/disk-usage/codex-history-disk-usage'
import { listCodexRolloutsOfDeletedWorkspaces } from '../workspaces/cleanup/chat-history/deleted-workspace-chat-history'

const READ_INTERVAL_MS = 24 * 60 * 60_000
const READ_DEADLINE_MS = 2 * 60_000
const DISK_USAGE_CONSUMER = 'perf-notice-deleted-workspace-codex-logs'

let cached: { readAt: number; read: Promise<number> } | null = null

/** Sizes only, one stat at a time; never contents. */
async function measure(store: RuntimeStore, signal: AbortSignal): Promise<number> {
  signal.addEventListener('abort', () => releaseCodexHistoryDiskUsage(DISK_USAGE_CONSUMER), {
    once: true
  })
  // Why: the settings page's own off-main size walk rules out most users before any listing runs.
  const total = await getCodexHistoryDiskUsage(store.getSettings(), DISK_USAGE_CONSUMER)
  if (signal.aborted || total.bytes < DELETED_WORKSPACE_CODEX_LOGS_NOTICE_BYTES) {
    return 0
  }
  let bytes = 0
  for (const path of await listCodexRolloutsOfDeletedWorkspaces(store, signal)) {
    if (signal.aborted) {
      return 0
    }
    bytes += await stat(path).then(
      (stats) => stats.size,
      () => 0
    )
  }
  return bytes
}

/** At most this many bytes of Codex chat logs from deleted workspaces; 0 when unknown. Concurrent
 *  callers share one reading, which stops its scan and answers 0 at the deadline. */
export function readDeletedWorkspaceCodexLogBytes(store: RuntimeStore): Promise<number> {
  const now = Date.now()
  if (!cached || now - cached.readAt >= READ_INTERVAL_MS) {
    const abort = new AbortController()
    const timer = setTimeout(() => abort.abort(), READ_DEADLINE_MS)
    const deadline = new Promise<number>((resolve) =>
      abort.signal.addEventListener('abort', () => resolve(0), { once: true })
    )
    const read = Promise.race([measure(store, abort.signal).catch(() => 0), deadline]).finally(() =>
      clearTimeout(timer)
    )
    cached = { readAt: now, read }
  }
  return cached.read
}
