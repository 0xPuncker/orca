import { createHash } from 'node:crypto'
import { BOT_HOME_COORDINATION_DIRECTORY } from '../../shared/bots/bot-folder-name'
import { constants } from 'node:fs'
import { lstat, mkdir, open, realpath } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { acquireJournalLegacyFileLock } from '../native-chat/agent-session-journal/journal-legacy-file-lock'
import { readBotFolderRenameIntent } from './bot-folder-rename-intent'

export type BotHomeRootIdentity = { device: string; inode: string }

export async function resolveBotHomeCoordinationRoot(
  botsRoot: string,
  expected?: BotHomeRootIdentity
): Promise<{ path: string; identity: BotHomeRootIdentity }> {
  const physical = await realpath(botsRoot)
  const opened = await open(
    physical,
    constants.O_RDONLY | constants.O_DIRECTORY | (constants.O_NOFOLLOW ?? 0)
  )
  try {
    const info = await opened.stat({ bigint: true })
    const named = await lstat(physical, { bigint: true })
    if (
      !info.isDirectory() ||
      !named.isDirectory() ||
      info.ino === 0n ||
      info.uid !== BigInt(process.getuid?.() ?? -1) ||
      (info.mode & 0o022n) !== 0n ||
      info.dev !== named.dev ||
      info.ino !== named.ino ||
      (await realpath(botsRoot)) !== physical
    ) {
      throw new Error('bot_home_root_mismatch')
    }
    const identity = { device: String(info.dev), inode: String(info.ino) }
    if (expected && (identity.device !== expected.device || identity.inode !== expected.inode)) {
      throw new Error('bot_home_root_mismatch')
    }
    return { path: join(physical, BOT_HOME_COORDINATION_DIRECTORY), identity }
  } finally {
    await opened.close()
  }
}

/** A dormant reservation. It cannot fence work after an unexpected helper exit. */
export async function acquireBotHomeAdmission(
  botsRoot: string,
  botId: string,
  signal: AbortSignal
): Promise<{ held(): boolean; close(): Promise<void> }> {
  if (!botId || process.platform === 'win32') {
    throw new Error('bot_home_admission_unsupported')
  }
  const root = await resolveBotHomeCoordinationRoot(botsRoot)
  const stateRoot = root.path
  await mkdir(stateRoot, { recursive: false, mode: 0o700 }).catch((error: unknown) => {
    if (!(error instanceof Error && 'code' in error && error.code === 'EEXIST')) {
      throw error
    }
  })
  const parentHandle = await open(dirname(stateRoot), constants.O_RDONLY | constants.O_DIRECTORY)
  try {
    await parentHandle.sync()
  } finally {
    await parentHandle.close()
  }
  const state = await lstat(stateRoot, { bigint: true })
  if (
    !state.isDirectory() ||
    (state.mode & 0o077n) !== 0n ||
    state.uid !== BigInt(process.getuid?.() ?? -1)
  ) {
    throw new Error('bot_home_admission_unavailable')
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
    await resolveBotHomeCoordinationRoot(botsRoot, root.identity)
    const afterState = await lstat(stateRoot, { bigint: true })
    if (
      !afterState.isDirectory() ||
      state.dev !== afterState.dev ||
      state.ino !== afterState.ino ||
      (afterState.mode & 0o077n) !== 0n ||
      afterState.uid !== state.uid
    ) {
      throw new Error('bot_home_admission_unavailable')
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
