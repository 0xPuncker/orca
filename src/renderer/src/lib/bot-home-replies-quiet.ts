import { useAppStore } from '@/store'

/** Whether bots' finished Home replies stay quiet, as the Notifications setting says now. */
export function botHomeRepliesQuiet(): boolean {
  return useAppStore.getState().settings?.notifications?.botHomeRepliesQuiet === true
}
