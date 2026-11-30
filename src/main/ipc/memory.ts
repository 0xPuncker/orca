import { BrowserWindow, ipcMain } from 'electron'
import type { IpcHandleRegistrar } from './lazy-ipc-handle-group'
import type { MemorySnapshot } from '../../shared/diagnostics/process-stats-types'
import type { Store } from '../persistence/loading-store/store'
import { collectMemorySnapshot } from '../memory/collector'
import { countHiddenBrowserPages, readPerfNoticeSignals } from '../perf-notices/perf-notice-signals'
import {
  readCodexHistoryForNotice,
  releaseCodexHistoryNoticeReading
} from '../perf-notices/codex-history-size'

import {
  assertResourceViewVisible,
  isResourceWindowVisible
} from '../window/visibility/resource-view-admission'
import type { ResourceViewAdmission } from '../../shared/diagnostics/resource-view-admission'

// Windows whose close already releases their notice reading, so each adds one listener.
const codexHistoryReaders = new Set<number>()

export function registerMemoryHandlers(store: Store, ipc: IpcHandleRegistrar = ipcMain): void {
  ipc.handle(
    'memory:getSnapshot',
    (event, admission?: ResourceViewAdmission): Promise<MemorySnapshot> => {
      assertResourceViewVisible(event, admission)
      return collectMemorySnapshot(store)
    }
  )
  ipc.handle('memory:readPerfNoticeSignals', () => readPerfNoticeSignals(store))
  ipc.handle('memory:readCodexHistory', (event) => {
    const { id } = event.sender
    if (!codexHistoryReaders.has(id)) {
      codexHistoryReaders.add(id)
      event.sender.once('destroyed', () => {
        codexHistoryReaders.delete(id)
        releaseCodexHistoryNoticeReading(id)
      })
    }
    return readCodexHistoryForNotice(store.getSettings(), id)
  })
  ipc.handle('memory:releaseCodexHistory', (event) =>
    releaseCodexHistoryNoticeReading(event.sender.id)
  )
  ipc.handle('memory:countHiddenBrowserPages', (_event, hiddenForMs: unknown) =>
    countHiddenBrowserPages(typeof hiddenForMs === 'number' ? hiddenForMs : 0)
  )
  ipc.handle('memory:resourceWindowVisible', (event) =>
    isResourceWindowVisible(BrowserWindow.fromWebContents(event.sender))
  )
}
