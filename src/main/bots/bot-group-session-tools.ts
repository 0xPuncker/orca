import { BoundedMap } from '../../shared/collections/bounded-map'

type LaunchToolsChecks = {
  changed: (sessionId: string) => Promise<boolean>
  outdated: (sessionId: string) => boolean
}

/**
 * Whether a session launched with its bot's tools turned off by its group, so a later switch of
 * that group setting relaunches the session on its next turn. A session launched while it was off
 * gets no MCP servers. Sessions outside groups read false.
 */
export function createBotGroupToolsGate(isOff: (sessionId: string) => boolean) {
  const offAtLaunch = new BoundedMap<string, boolean>({ maxEntries: 2_000 })
  /** True when the group's setting differs from what the running session launched with. */
  const changed = (sessionId: string): boolean => {
    const was = offAtLaunch.get(sessionId)
    return was !== undefined && was !== isOff(sessionId)
  }
  return {
    /** Reads the setting for this launch and remembers it. */
    launch(sessionId: string): boolean {
      const off = isOff(sessionId)
      offAtLaunch.set(sessionId, off)
      return off
    },
    changed,
    /** A session's launch-tools checks, also true when its group's setting changed since launch. */
    wrap<T extends LaunchToolsChecks>(checks: T): T {
      return {
        ...checks,
        changed: async (id: string) => changed(id) || (await checks.changed(id)),
        outdated: (id: string) => changed(id) || checks.outdated(id)
      }
    }
  }
}
