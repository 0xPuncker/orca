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

  function markContinuedResumes(sessionIds: readonly string[]): void {
    sessionIds.forEach((sessionId) => continuedResumes.add(sessionId))
  }

  /** A reply's outcomes: what may have continued shows as unconfirmed, what continued is hidden.
   *  Returns whether anything was marked. */
  function markSettledResumes(
    outcomes: readonly { sessionId: string; outcome: string }[],
    at: number
  ): boolean {
    const maybe = outcomes.filter(({ outcome }) => outcome === 'unknown' || outcome === 'pending')
    const done = outcomes.filter(({ outcome }) => outcome === 'continued')
    markUnsentResumes(
      maybe.map(({ sessionId }) => sessionId),
      at
    )
    markContinuedResumes(done.map(({ sessionId }) => sessionId))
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

  /** Move locally unsent offers into failures and hide continued ones; drop local marks when the
   *  host no longer offers the chat. Marks outlive the run that set them, so a chat that may have
   *  continued is never offered again by a later run or once its summary is closed. */
  function withUnsentResumes<T extends HostAnswer>(input: T): T {
    const offered = new Set(input.candidates.map((candidate) => candidate.sessionId))
    for (const sessionId of [...unsentResumes.keys(), ...continuedResumes]) {
      if (!offered.has(sessionId)) {
        unsentResumes.delete(sessionId)
        continuedResumes.delete(sessionId)
      }
    }
    const answer =
      continuedResumes.size === 0
        ? input
        : {
            ...input,
            candidates: input.candidates.filter(({ sessionId }) => !continuedResumes.has(sessionId))
          }
    if (unsentResumes.size === 0) {
      return answer
    }
    const unsent = answer.candidates.flatMap((candidate): ResumeFailure[] => {
      const failedAt = unsentResumes.get(candidate.sessionId)
      return failedAt === undefined
        ? []
        : [
            {
              ...candidate,
              failedAt,
              outcome: 'unconfirmed',
              reason: UNSENT_RESUME_REASON,
              retryable: true
            }
          ]
    })
    return {
      ...answer,
      candidates: answer.candidates.filter((candidate) => !unsentResumes.has(candidate.sessionId)),
      failed: [...answer.failed, ...unsent]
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
