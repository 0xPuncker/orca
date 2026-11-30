import type { GlobalSettings } from '../../shared/settings/global-settings-types'
import {
  getCodexHistoryDiskUsage,
  releaseCodexHistoryDiskUsage
} from '../codex/history/disk-usage/codex-history-disk-usage'

// The walk's own budget is 60 s plus 30 s of worker slack; past this the notice stops waiting.
const READ_DEADLINE_MS = 2 * 60_000

let nextReader = 0

/** Bytes of this host's Codex chat history from the settings row's off-main stat walk; 0 when
 *  unknown. A reading that outlives its deadline leaves the walk, which stops once no reader waits. */
export function readCodexHistoryBytes(
  settings: Pick<GlobalSettings, 'codexSessionSourceHome'>
): Promise<number> {
  const consumer = `perf-notice-${nextReader++}`
  let timer: ReturnType<typeof setTimeout> | undefined
  const deadline = new Promise<number>((resolve) => {
    timer = setTimeout(() => {
      releaseCodexHistoryDiskUsage(consumer)
      resolve(0)
    }, READ_DEADLINE_MS)
  })
  const read = getCodexHistoryDiskUsage(settings, consumer).then(
    (usage) => usage.bytes,
    () => 0
  )
  return Promise.race([read, deadline]).finally(() => clearTimeout(timer))
}
