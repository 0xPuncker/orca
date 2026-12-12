import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import { lstat, mkdir, open } from 'node:fs/promises'
import { join } from 'node:path'
import { acquireJournalLegacyFileLock } from '../native-chat/agent-session-journal/journal-legacy-file-lock'
import { readBotFolderRenameIntent } from './bot-folder-rename-intent'

/** A dormant reservation. It cannot fence work after an unexpected helper exit. */
export async function acquireBotHomeAdmission(
  stateRoot: string,
  botId: string,
  signal: AbortSignal
): Promise<{ held(): boolean; close(): Promise<void> }> {
  if (!botId || process.platform === 'win32') {
    throw new Error('bot_home_admission_unsupported')
  }
  const directory = join(stateRoot, 'bot-home-admission')
  await mkdir(directory, { recursive: true, mode: 0o700 })
  const rootHandle = await open(stateRoot, constants.O_RDONLY | constants.O_DIRECTORY)
  try {
    await rootHandle.sync()
  } finally {
    await rootHandle.close()
  }
  const dir = await lstat(directory)
  if (!dir.isDirectory() || (dir.mode & 0o077) !== 0 || dir.uid !== process.getuid?.()) {
    throw new Error('bot_home_admission_unavailable')
  }
  const name = createHash('sha256').update(botId).digest('hex')
  const path = join(directory, `${name}.lock`)
  let file
  try {
    file = await open(path, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL, 0o600)
    await file.sync()
  } catch (error) {
    if (!(error instanceof Error && 'code' in error && error.code === 'EEXIST')) {
      throw error
    }
  } finally {
    await file?.close()
  }
  const directoryHandle = await open(directory, constants.O_RDONLY | constants.O_DIRECTORY)
  try {
    await directoryHandle.sync()
  } finally {
    await directoryHandle.close()
  }
  const named = await lstat(path)
  if (
    !named.isFile() ||
    named.nlink !== 1 ||
    (named.mode & 0o077) !== 0 ||
    named.uid !== process.getuid?.()
  ) {
    throw new Error('bot_home_admission_unavailable')
  }
  const lease = await acquireJournalLegacyFileLock(path, signal)
  try {
    const after = await lstat(path)
    if (!lease.held() || named.dev !== after.dev || named.ino !== after.ino || after.nlink !== 1) {
      throw new Error('bot_home_admission_unavailable')
    }
    if (await readBotFolderRenameIntent(stateRoot, botId)) {
      throw new Error('bot_home_recovery_pending')
    }
    if (!lease.held()) {
      throw new Error('bot_home_admission_unavailable')
    }
    return { held: lease.held, close: lease.close }
  } catch (error) {
    await lease.close()
    throw error
  }
}
