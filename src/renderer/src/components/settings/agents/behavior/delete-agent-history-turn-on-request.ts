/** A request from outside Settings (the Codex history notice) for this machine's row to ask its
 *  confirmation, so turning the setting on always goes through that dialog. */
// Why: a request Settings never got to (closed while loading) must not pop the dialog on a later visit.
const REQUEST_TTL_MS = 30_000
let pending = false
let requestedAt = 0
const listeners = new Set<() => void>()

export function requestDeleteAgentHistoryTurnOn(): void {
  pending = true
  requestedAt = Date.now()
  for (const listener of listeners) {
    listener()
  }
}

/** The dialog answered the request (either way). */
export function clearDeleteAgentHistoryTurnOn(): void {
  if (pending) {
    pending = false
    for (const listener of listeners) {
      listener()
    }
  }
}

export function isDeleteAgentHistoryTurnOnPending(): boolean {
  return pending && Date.now() - requestedAt < REQUEST_TTL_MS
}

export function subscribeDeleteAgentHistoryTurnOn(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}
