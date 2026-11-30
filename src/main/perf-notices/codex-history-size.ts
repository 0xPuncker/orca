import type { GlobalSettings } from '../../shared/settings/global-settings-types'
import type { CodexHistoryDiskUsage } from '../../shared/workspace-cleanup/codex-history-disk-usage'
import {
  getCodexHistoryDiskUsage,
  releaseCodexHistoryDiskUsage
} from '../codex/history/disk-usage/codex-history-disk-usage'

// The walk's own budget is 60 s plus 30 s of worker slack; past this the notice stops waiting.
const READ_DEADLINE_MS = 2 * 60_000

/** One waiting reader per window; leaving it lets the walk stop once no reader waits. */
export function codexHistoryNoticeConsumer(windowId: number): string {
  return `perf-notice-window-${windowId}`
}

export function releaseCodexHistoryNoticeReading(windowId: number): void {
  releaseCodexHistoryDiskUsage(codexHistoryNoticeConsumer(windowId))
}

/** This host's Codex chat history from the settings row's off-main stat walk; null when unknown. */
export function readCodexHistoryForNotice(
  settings: Pick<GlobalSettings, 'codexSessionSourceHome'>,
  windowId: number
): Promise<CodexHistoryDiskUsage | null> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const deadline = new Promise<null>((resolve) => {
    timer = setTimeout(() => {
      releaseCodexHistoryNoticeReading(windowId)
      resolve(null)
    }, READ_DEADLINE_MS)
  })
  const read = getCodexHistoryDiskUsage(settings, codexHistoryNoticeConsumer(windowId)).catch(
    () => null
  )
  return Promise.race([read, deadline]).finally(() => clearTimeout(timer))
}
