/** Continue and dismiss actions, begun and settled. Resumes of different chats overlap; a dismissal
 *  owns the occurrence alone, and the host's launch action waits for it to go idle instead of dropping. */
export function createRestartActionTurn() {
  let begun = 0
  let settled = 0
  /** A dismissal is in flight: it owns the occurrence alone, so no resume may begin. */
  let dismissal = false
  let waiters: (() => void)[] = []
  const wakeWaiters = (): void => {
    const woken = waiters
    waiters = []
    woken.forEach((wake) => wake())
  }
  return {
    begun: () => begun,
    settled: () => settled,
    idle: () => begun === settled,
    dismissing: () => dismissal,
    /** Starts an action and returns its number; `dismissing`: it is a dismissal, begun only idle. */
    begin(dismissing = false): number {
      begun += 1
      dismissal = dismissing
      return begun
    },
    /** Settles one action; a disposed occurrence no longer counts it. */
    end(counted: boolean): void {
      // A dismissal runs alone, so whatever action ends, none is dismissing any more.
      dismissal = false
      if (counted) {
        settled += 1
      }
      if (!counted || begun === settled) {
        wakeWaiters()
      }
    },
    /** Wakes waiters without settling, so a disposed occurrence lets them return. */
    wake: wakeWaiters,
    async waitIdle(gone: () => boolean): Promise<void> {
      while (!gone() && begun !== settled) {
        await new Promise<void>((resolve) => waiters.push(resolve))
      }
    }
  }
}

/** What a person's Resume or Retry got: taken, refused because a dismissal holds that computer or
 *  every chat named is already resuming, or nothing left to send (no selection, or the occurrence
 *  is gone). */
export type RestartContinueAdmission = 'accepted' | 'busy' | 'gone'

/** A person's Resume or Retry from outside the toast. Their continue takes the turn before its
 *  first await, so the turn count says at once whether the occurrence took it. Chats already
 *  resuming are left to the action that has them; another chat's resume runs beside it. A refusal
 *  is reported, never queued or re-sent. */
export function startRestartContinue(
  occurrence: Readonly<{
    actionsBegun: () => number
    continueNativeChatRestartOffer: (sessionIds: readonly string[]) => Promise<void>
  }>,
  sessionIds: readonly string[]
): RestartContinueAdmission {
  if (sessionIds.length === 0) {
    return 'gone'
  }
  const before = occurrence.actionsBegun()
  void occurrence.continueNativeChatRestartOffer(sessionIds)
  return occurrence.actionsBegun() !== before ? 'accepted' : 'busy'
}
