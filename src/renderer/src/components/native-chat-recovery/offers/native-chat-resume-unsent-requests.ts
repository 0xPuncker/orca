import type { ResumeCandidate, ResumeFailure } from '../tree/native-chat-resume-on-restart-grouping'

// A lost reply is not a delivery receipt; retain uncertainty until the host supplies current facts.

export function createUnsentResumes() {
  const unsentResumes = new Map<string, number>()
  /** Chats a reply said continued, by when: never offered again while the host still lists them. */
  const continuedResumes = new Map<string, number>()
  const UNSENT_RESUME_REASON = 'agent_session_restart_request_failed'

  type HostAnswer = { candidates: readonly ResumeCandidate[]; failed: readonly ResumeFailure[] }

  function markUnsentResumes(sessionIds: readonly string[], failedAt: number): void {
    sessionIds.forEach((sessionId) => unsentResumes.set(sessionId, failedAt))
  }

  function markContinuedResumes(sessionIds: readonly string[], at: number): void {
    sessionIds.forEach((sessionId) => continuedResumes.set(sessionId, at))
  }

  /** A reply's outcomes: what may have continued shows as unconfirmed, what continued is hidden.
   *  Returns whether anything was marked. */
  function markSettledResumes(
    outcomes: readonly { sessionId: string; outcome: string }[],
    at: number
  ): boolean {
    const ids = (wanted: (outcome: string) => boolean) =>
      outcomes.filter(({ outcome }) => wanted(outcome)).map(({ sessionId }) => sessionId)
    const maybe = ids((outcome) => outcome === 'unknown' || outcome === 'pending')
    const done = ids((outcome) => outcome === 'continued')
    markUnsentResumes(maybe, at)
    markContinuedResumes(done, at)
    return maybe.length + done.length > 0
  }

  /** Retry, Dismiss and a launch's own resume each settle the chats they name afresh. */
  function forgetUnsentResumes(sessionIds: readonly string[] | undefined): void {
    if (sessionIds === undefined) {
      unsentResumes.clear()
      continuedResumes.clear()
      return
    }
    sessionIds.forEach((sessionId) => {
      unsentResumes.delete(sessionId)
      continuedResumes.delete(sessionId)
    })
  }

  /**
   * Shows the host's answer with this window's marks: a chat that may have continued reads as an
   * unconfirmed failure, one that continued is hidden, whether the host lists it as an offer or as
   * a failure. Marks outlive the run that set them, so a later run or a closed summary never offers
   * such a chat again. A mark ends once the host no longer lists the chat; a fact the host recorded
   * after it (a newer failure, or a chat cut again and offered anew) wins over it.
   */
  function withUnsentResumes<T extends HostAnswer>(answer: T): T {
    const listed = new Set([...answer.candidates, ...answer.failed].map((row) => row.sessionId))
    for (const marks of [unsentResumes, continuedResumes]) {
      for (const sessionId of marks.keys()) {
        if (!listed.has(sessionId)) {
          marks.delete(sessionId)
        }
      }
    }
    if (unsentResumes.size === 0 && continuedResumes.size === 0) {
      return answer
    }
    const markedAt = (marks: ReadonlyMap<string, number>, sessionId: string, since: number) => {
      const at = marks.get(sessionId)
      return at !== undefined && since <= at ? at : undefined
    }
    const asUnsent = (row: ResumeCandidate, failedAt: number): ResumeFailure => ({
      ...row,
      failedAt,
      outcome: 'unconfirmed',
      reason: UNSENT_RESUME_REASON,
      retryable: true
    })
    const offered = answer.candidates.filter(
      (row) => markedAt(continuedResumes, row.sessionId, row.recordedAt) === undefined
    )
    const failed = answer.failed.flatMap((row) => {
      if (markedAt(continuedResumes, row.sessionId, row.failedAt) !== undefined) {
        return []
      }
      const at = markedAt(unsentResumes, row.sessionId, row.failedAt)
      return [at === undefined ? row : asUnsent(row, at)]
    })
    const unsent = offered.flatMap((row) => {
      const at = markedAt(unsentResumes, row.sessionId, row.recordedAt)
      return at === undefined ? [] : [asUnsent(row, at)]
    })
    const moved = new Set(unsent.map((row) => row.sessionId))
    return {
      ...answer,
      candidates: offered.filter((row) => !moved.has(row.sessionId)),
      failed: [...failed, ...unsent]
    }
  }

  return {
    markUnsentResumes,
    markContinuedResumes,
    markSettledResumes,
    forgetUnsentResumes,
    withUnsentResumes
  }
}

export const { markUnsentResumes, forgetUnsentResumes, withUnsentResumes } = createUnsentResumes()
