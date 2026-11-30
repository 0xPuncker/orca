import type { NativeChatRestartOffer } from './native-chat-restart-host-offer'
import type { ResumeCandidate } from '../tree/native-chat-resume-on-restart-grouping'
import type { ResumeRun } from '../runs/native-chat-resume-run'

/** The chats a resume can name and track: what the host offers or failed, and what the run holds. */
export function resumableRows(
  offer: NativeChatRestartOffer,
  run: ResumeRun | null
): ReadonlyMap<string, ResumeCandidate> {
  const held = run?.entries.map((entry) => entry.candidate) ?? []
  return new Map([...held, ...offer.candidates, ...offer.failed].map((row) => [row.sessionId, row]))
}

/**
 * Each action answers with a whole host snapshot, and overlapping actions take theirs at different
 * moments, so an older one could bring back a chat a newer one consumed or drop its failure. While
 * actions overlap, an answer moves only its own chats; the rest keeps the last host answer. Once
 * the occurrence is idle again, one authoritative re-read settles everything.
 */
export function createRestartAnswerScope() {
  let overlapped = false
  let hostAnswer: NativeChatRestartOffer | null = null
  return {
    /** An action begins; `busy`: another is still in flight. */
    began(busy: boolean): void {
      overlapped ||= busy
    },
    /** The host's own answer as last published, before this window's local marks. */
    noteHostAnswer(answer: NativeChatRestartOffer): void {
      hostAnswer = answer
    },
    answerFor(answer: NativeChatRestartOffer, selection: ReadonlySet<string>) {
      if (!overlapped || hostAnswer === null) {
        return answer
      }
      const mine = (row: { sessionId: string }) => selection.has(row.sessionId)
      const others = (row: { sessionId: string }) => !mine(row)
      return {
        candidates: [...hostAnswer.candidates.filter(others), ...answer.candidates.filter(mine)],
        failed: [...hostAnswer.failed.filter(others), ...answer.failed.filter(mine)],
        listedAt: answer.listedAt
      }
    },
    /** True once, when the last of overlapping actions settles: the occurrence re-reads the host. */
    settled(idle: boolean): boolean {
      if (!idle || !overlapped) {
        return false
      }
      overlapped = false
      return true
    }
  }
}
