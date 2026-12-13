export const BOT_HOME_COORDINATION_DIRECTORY = '.orca-coordination'

/** Never treat the coordination directory, including Windows aliases, as a home. */
export function isBotHomeCoordinationFolder(folder: unknown): boolean {
  if (typeof folder !== 'string') {
    return false
  }
  return folder
    .split(/[\\/]/u)
    .some((part) => part.replace(/[. ]+$/u, '').toLowerCase() === BOT_HOME_COORDINATION_DIRECTORY)
}
