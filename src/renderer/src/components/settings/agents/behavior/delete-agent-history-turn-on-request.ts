/** A request from outside Settings (the Codex history notice) for this machine's row to ask its
 *  confirmation, so turning the setting on always goes through that dialog. */
// Why: a request Settings never got to (closed while loading) must not pop the dialog on a later visit.
const REQUEST_TTL_MS = 30_000
let requestedAt: number | null = null

export function requestDeleteAgentHistoryTurnOn(): void {
  requestedAt = Date.now()
}

/** Read once when the row mounts; the dialog then stays open until answered. */
export function isDeleteAgentHistoryTurnOnPending(): boolean {
  return requestedAt !== null && Date.now() - requestedAt < REQUEST_TTL_MS
}

/** The dialog answered the request (either way). */
export function clearDeleteAgentHistoryTurnOn(): void {
  requestedAt = null
}
