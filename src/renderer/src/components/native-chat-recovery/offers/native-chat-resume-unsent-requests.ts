import type { ResumeCandidate, ResumeFailure } from '../tree/native-chat-resume-on-restart-grouping'

// A lost reply is not a delivery receipt; retain uncertainty until the host supplies current facts.

export function createUnsentResumes() {
  const unsentResumes = new Map<string, number>()
  /** Chats a reply said continued: never offered again while the host still lists them. */
  const continuedResumes = new Set<string>()
  const UNSENT_RESUME_REASON = 'agent_session_restart_request_failed'

  type HostAnswer = { candidates: readonly ResumeCandidate[]; failed: readonly ResumeFailure[] }

  function markUnsentResumes(sessionIds: readonly string[], failedAt: number): void {
    sessionIds.forEach((sessionId) => unsentResumes.set(sessionId, failedAt))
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
    done.forEach((sessionId) => continuedResumes.add(sessionId))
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
   * Shows the host's answer with this window's marks: a chat that may have continued reads as one
   * unconfirmed failure, and one that continued is hidden, whether the host lists it as an offer,
   * a failure or both. A mark outlives the run that set it and holds until the host stops listing
   * the chat, or the person explicitly retries or dismisses it; no clock is compared across hosts.
   * `authoritative`: a full host read (or a dismissal's answer) published while no resume of this
   * window runs, so every reservation this window made has settled. Only such an answer ends a
   * mark; an action's own answer can omit a chat the host is still holding, and a republished
   * answer can predate the mark.
   */
  function withUnsentResumes<T extends HostAnswer>(answer: T, authoritative = false): T {
    if (unsentResumes.size === 0 && continuedResumes.size === 0) {
      return answer
    }
    if (authoritative) {
      pruneUnlisted(answer)
    }
    if (unsentResumes.size === 0 && continuedResumes.size === 0) {
      return answer
    }
    const marked = (row: { sessionId: string }) =>
      unsentResumes.has(row.sessionId) || continuedResumes.has(row.sessionId)
    // One row per unsent chat, built from its failure when the host filed one, else its offer.
    const unsent = new Map<string, ResumeFailure>()
    for (const row of [...answer.candidates, ...answer.failed]) {
      const failedAt = unsentResumes.get(row.sessionId)
      if (failedAt !== undefined && !continuedResumes.has(row.sessionId)) {
        unsent.set(row.sessionId, {
          ...row,
          failedAt,
          outcome: 'unconfirmed',
          reason: UNSENT_RESUME_REASON,
          retryable: true
        })
      }
    }
    return {
      ...answer,
      candidates: answer.candidates.filter((row) => !marked(row)),
      failed: [...answer.failed.filter((row) => !marked(row)), ...unsent.values()]
    }
  }

  function pruneUnlisted(answer: HostAnswer): void {
    const listed = new Set<string>()
    answer.candidates.forEach((row) => listed.add(row.sessionId))
    answer.failed.forEach((row) => listed.add(row.sessionId))
    for (const sessionId of unsentResumes.keys()) {
      if (!listed.has(sessionId)) {
        unsentResumes.delete(sessionId)
      }
    }
    for (const sessionId of continuedResumes) {
      if (!listed.has(sessionId)) {
        continuedResumes.delete(sessionId)
      }
    }
  }

  return {
    markUnsentResumes,
    markSettledResumes,
    forgetUnsentResumes,
    withUnsentResumes
  }
}

export const { markUnsentResumes, forgetUnsentResumes, withUnsentResumes } = createUnsentResumes()
