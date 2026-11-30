import type { NativeChatRestartOffer } from './native-chat-restart-host-offer'
import type { ResumeCandidate } from '../tree/native-chat-resume-on-restart-grouping'
import { resumeFailureRetryable } from '../failures/native-chat-resume-failure-guidance'

/** The chats a person's resume can name: what the host offers, and failures a retry could help,
 *  by the same rule as the toast's Retry and the status bar's. */
export function resumableRows(offer: NativeChatRestartOffer): ReadonlyMap<string, ResumeCandidate> {
  const retryable: ResumeCandidate[] = []
  // A failure a retry cannot help wins over an offer of the same chat.
  const blocked = new Set<string>()
  for (const failure of offer.failed) {
    if (resumeFailureRetryable(failure)) {
      retryable.push(failure)
    } else {
      blocked.add(failure.sessionId)
    }
  }
  const offered = offer.candidates.filter((row) => !blocked.has(row.sessionId))
  return new Map([...offered, ...retryable].map((row) => [row.sessionId, row]))
}

/**
 * Each action answers with a whole host snapshot, and overlapping actions take theirs at different
 * moments, so an older one could bring back a chat a newer one consumed or drop its failure. Once
 * actions overlap, an answer moves only its own chats; the rest keeps the last host answer. The
 * obligation stays until a full host read (or a dismissal's answer) publishes while no resume runs,
 * so a lost, failed or superseded re-read is tried again rather than leaving rows stale.
 */
export function createRestartAnswerScope() {
  let owed = false
  let hostAnswer: NativeChatRestartOffer | null = null
  return {
    /** An action begins; `busy`: another is still in flight. */
    began(busy: boolean): void {
      owed ||= busy
    },
    /** Whether the occurrence still owes one authoritative re-read. */
    owed: (): boolean => owed,
    /** A full host answer published; with no resume running, everything shown is current again. */
    reconciled(idle = true): void {
      owed &&= !idle
    },
    /** The host's own answer as last published, before this window's local marks. */
    noteHostAnswer(answer: NativeChatRestartOffer): void {
      hostAnswer = answer
    },
    hostAnswer: (): NativeChatRestartOffer | null => hostAnswer,
    /** Shows new local marks on the host's last answer. Before any answer there is nothing to
     *  mark, and publishing the empty offer would drop the marks. */
    republish(publish: (answer: NativeChatRestartOffer) => void): void {
      if (hostAnswer !== null) {
        publish(hostAnswer)
      }
    },
    answerFor(answer: NativeChatRestartOffer, selection: ReadonlySet<string>) {
      if (!owed || hostAnswer === null) {
        return answer
      }
      const mine = (row: { sessionId: string }) => selection.has(row.sessionId)
      const others = (row: { sessionId: string }) => !mine(row)
      return {
        candidates: [...hostAnswer.candidates.filter(others), ...answer.candidates.filter(mine)],
        failed: [...hostAnswer.failed.filter(others), ...answer.failed.filter(mine)],
        listedAt: answer.listedAt
      }
    }
  }
}
