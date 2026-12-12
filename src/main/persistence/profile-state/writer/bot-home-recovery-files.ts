import {
  closeSync,
  constants,
  fstatSync,
  fsyncSync,
  linkSync,
  lstatSync,
  openSync,
  readFileSync,
  unlinkSync,
  writeFileSync
} from 'node:fs'
import type { BigIntStats } from 'node:fs'
import { createHash } from 'node:crypto'
import { join } from 'node:path'
import Database from '../../../sqlite/sync-database'
import {
  botFolderRenameOperationToken,
  type BoundBotFolderRenameIntent
} from '../../../bots/bot-folder-rename-intent'

export type RunNative = (
  program: string,
  args: string[],
  input?: string
) => {
  error?: Error
  status: number | null
  stdout: string
}

export function refused(): never {
  throw new Error('bot_home_recovery_ambiguous')
}
export function verifyRecoveryNodes(entries: readonly (readonly [string, BigIntStats])[]): void {
  for (const [path, before] of entries) {
    const after = lstatSync(path, { bigint: true })
    if (
      after.dev !== before.dev ||
      after.ino !== before.ino ||
      after.uid !== before.uid ||
      after.mode !== before.mode ||
      after.nlink !== before.nlink
    ) {
      refused()
    }
  }
}
export function syncDir(path: string): void {
  const fd = openSync(path, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW)
  try {
    fsyncSync(fd)
  } finally {
    closeSync(fd)
  }
}
export function secureRead(path: string, privateFile = true, links = 1n): string {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW)
  try {
    const before = fstatSync(fd, { bigint: true })
    const named = lstatSync(path, { bigint: true })
    if (
      !before.isFile() ||
      before.nlink !== links ||
      before.size > 4096n ||
      before.dev !== named.dev ||
      before.ino !== named.ino ||
      before.uid !== BigInt(process.getuid?.() ?? -1) ||
      (privateFile && (before.mode & 0o077n) !== 0n)
    ) {
      refused()
    }
    const value = readFileSync(fd, 'utf8')
    const after = lstatSync(path, { bigint: true })
    if (
      before.dev !== after.dev ||
      before.ino !== after.ino ||
      before.mtimeNs !== after.mtimeNs ||
      before.ctimeNs !== after.ctimeNs ||
      before.size !== after.size
    ) {
      refused()
    }
    return value
  } finally {
    closeSync(fd)
  }
}

export function settlePublishedStage(path: string, stage: string, expected: string): void {
  if (!pathExists(stage)) {
    return
  }
  const stageInfo = lstatSync(stage, { bigint: true })
  const targetExists = pathExists(path)
  if (targetExists) {
    const targetInfo = lstatSync(path, { bigint: true })
    if (
      stageInfo.dev !== targetInfo.dev ||
      stageInfo.ino !== targetInfo.ino ||
      stageInfo.nlink !== 2n ||
      targetInfo.nlink !== 2n ||
      secureRead(stage, true, 2n) !== expected
    ) {
      refused()
    }
  } else {
    if (stageInfo.nlink !== 1n || secureRead(stage) !== expected) {
      refused()
    }
  }
  const fd = openSync(stage, constants.O_RDONLY | constants.O_NOFOLLOW)
  try {
    const opened = fstatSync(fd, { bigint: true })
    if (
      opened.dev !== stageInfo.dev ||
      opened.ino !== stageInfo.ino ||
      opened.nlink !== stageInfo.nlink ||
      opened.size !== stageInfo.size ||
      opened.mtimeNs !== stageInfo.mtimeNs ||
      opened.ctimeNs !== stageInfo.ctimeNs
    ) {
      refused()
    }
    fsyncSync(fd)
  } finally {
    closeSync(fd)
  }
  if (!targetExists) {
    linkSync(stage, path)
    syncDir(join(path, '..'))
  }
  unlinkSync(stage)
  syncDir(join(path, '..'))
}
export function pathExists(path: string): boolean {
  try {
    lstatSync(path)
    return true
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
      return false
    }
    throw error
  }
}
export function botHomeCredentialBlocksRecovery(
  root: string,
  old: string,
  next: string,
  destinationCommitted: boolean
): boolean {
  const path = (folder: string) =>
    join(root, `${createHash('sha256').update(folder).digest('hex').slice(0, 32)}.json`)
  return pathExists(path(next)) || (destinationCommitted && pathExists(path(old)))
}
export function identity(path: string): { device: string; inode: string } | null {
  try {
    const info = lstatSync(path, { bigint: true })
    if (!info.isDirectory() || info.ino === 0n) {
      refused()
    }
    return { device: String(info.dev), inode: String(info.ino) }
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
      return null
    }
    throw error
  }
}
export function same(
  a: { device: string; inode: string } | null,
  b: { device: string; inode: string }
): boolean {
  return a !== null && a.device === b.device && a.inode === b.inode
}
export function runHelper(
  runNative: RunNative,
  program: string,
  operation: string,
  lock: string,
  marker: string,
  intent: BoundBotFolderRenameIntent,
  source: string,
  target: string,
  direction: 'forward' | 'rollback'
): void {
  const child = runNative(
    program,
    [
      operation,
      lock,
      marker,
      botFolderRenameOperationToken(intent),
      source,
      target,
      intent.identity.device,
      intent.identity.inode,
      direction
    ],
    'commit\n'
  )
  const expected =
    operation === '--guarded-invalidate' ? 'locked\ninvalidated\n' : 'locked\nmoved\n'
  if (child.error || child.status !== 0 || child.stdout !== expected) {
    refused()
  }
}

export function assertLocalVolume(
  runNative: RunNative,
  program: string,
  lock: string,
  owner: bigint,
  device: bigint
): void {
  const info = lstatSync(lock, { bigint: true })
  if (
    !info.isFile() ||
    info.nlink !== 1n ||
    info.uid !== owner ||
    info.dev !== device ||
    (info.mode & 0o077n) !== 0n
  ) {
    refused()
  }
  const child = runNative(program, [lock, '--check'])
  if (child.error || child.status !== 0 || child.stdout !== 'eligible\n') {
    refused()
  }
}
export function publishRollback(
  path: string,
  intent: BoundBotFolderRenameIntent,
  source: string,
  target: string
): void {
  const body = `${botFolderRenameOperationToken(intent)}\n${source}\n${target}\n${intent.identity.device}\n${intent.identity.inode}\nrollback\n`
  settlePublishedStage(path, `${path}.stage`, body)
  if (pathExists(path)) {
    if (secureRead(path) !== body) {
      refused()
    }
    syncDir(join(path, '..'))
    return
  }
  const stage = `${path}.stage`
  const fd = openSync(
    stage,
    constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
    0o600
  )
  try {
    writeFileSync(fd, body)
    fsyncSync(fd)
  } finally {
    closeSync(fd)
  }
  linkSync(stage, path)
  syncDir(join(path, '..'))
  unlinkSync(stage)
  syncDir(join(path, '..'))
}

export function openCoordinationDatabase(coordination: string, owner: bigint) {
  const path = join(coordination, 'recovery.sqlite')
  let created = false
  try {
    const fd = openSync(
      path,
      constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY | constants.O_NOFOLLOW,
      0o600
    )
    try {
      fsyncSync(fd)
    } finally {
      closeSync(fd)
    }
    created = true
  } catch (error) {
    if (!(error instanceof Error && 'code' in error && error.code === 'EEXIST')) {
      throw error
    }
  }
  if (created) {
    syncDir(coordination)
  }
  const info = lstatSync(path, { bigint: true })
  if (!info.isFile() || info.nlink !== 1n || info.uid !== owner || (info.mode & 0o077n) !== 0n) {
    refused()
  }
  return { path, info, db: new Database(path, { timeout: 0 }) }
}
