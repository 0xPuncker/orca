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

/** True once per request: the first reader takes it. */
export function takeDeleteAgentHistoryTurnOn(): boolean {
  const taken = pending && Date.now() - requestedAt < REQUEST_TTL_MS
  pending = false
  return taken
}

export function isDeleteAgentHistoryTurnOnPending(): boolean {
  return pending
}

export function subscribeDeleteAgentHistoryTurnOn(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}
