// Small pieces of a host read's per-bot bookkeeping: the last values it keeps, and what a failed
// read leaves behind.
import { hasRuntimeRpcErrorCode } from '../../../../shared/remote-runtime/rpc/runtime-rpc-error-code'

/** Keeps `value` as the bot's newest; past a numeric bound the least recently read is dropped, so
 *  the map stays small however many bots a session opens or deletes. */
export function keepLastValue<T>(
  lastValues: Map<string, T>,
  key: string,
  value: T | null,
  keepLast: boolean | number
): void {
  if (!keepLast || !value) {
    return
  }
  lastValues.delete(key)
  lastValues.set(key, value)
  const bound = typeof keepLast === 'number' ? keepLast : Infinity
  const oldest = lastValues.size > bound ? lastValues.keys().next().value : undefined
  if (oldest !== undefined) {
    lastValues.delete(oldest)
  }
}

/** Records a failed whole read's error on its entry; true when it did. An older host lacks the method
 *  on every change notice, so its surface falls back quietly; one that answered before and now lacks
 *  it (the host went back to an older Orca) drops that answer, so nothing keeps acting on what it no
 *  longer has. Other failures keep the last value. */
export function noteReadError(
  error: unknown,
  failure: string,
  entry: { error: unknown; value: unknown },
  record: boolean,
  forget: () => void
): boolean {
  const unsupported = hasRuntimeRpcErrorCode(error, 'method_not_found')
  if (!unsupported) {
    console.error(failure, error)
  }
  if (!record) {
    return false
  }
  entry.error = error
  if (unsupported) {
    entry.value = null
    forget()
  }
  return true
}
