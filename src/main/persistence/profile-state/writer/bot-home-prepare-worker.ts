import { createHash } from 'node:crypto'
import {
  closeSync,
  constants,
  fsyncSync,
  fstatSync,
  linkSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  realpathSync,
  unlinkSync,
  writeFileSync
} from 'node:fs'
import { join } from 'node:path'
import type { BigIntStats } from 'node:fs'
import type { ProfileStateSqliteAuthority } from '../profile-state-sqlite-authority'
import { readProfileStateParsedSnapshot } from '../documents/profile-state-documents'
import { isRecord } from '../documents/profile-state-document-validation'
import {
  botFolderRenameIntentPath,
  botFolderRenameOperationToken,
  parseBotFolderRenameIntent,
  type BoundBotFolderRenameIntent
} from '../../../bots/bot-folder-rename-intent'
import {
  refused,
  syncDir,
  secureRead,
  pathExists,
  identity,
  same,
  runHelper,
  assertLocalVolume,
  openCoordinationDatabase
} from './bot-home-recovery-files'
import type { RunNative } from './bot-home-recovery-files'

export function pinRecoveryNodes(entries: readonly (readonly [string, BigIntStats])[]): {
  verify(): void
  close(): void
} {
  const pinned: { path: string; before: BigIntStats; fd: number }[] = []
  const close = () => {
    let failed = false
    for (const entry of pinned.splice(0)) {
      try {
        closeSync(entry.fd)
      } catch {
        failed = true
      }
    }
    if (failed) {
      refused()
    }
  }
  const verify = () => {
    for (const { path, before, fd } of pinned) {
      const opened = fstatSync(fd, { bigint: true })
      const named = lstatSync(path, { bigint: true })
      for (const current of [opened, named]) {
        if (
          current.dev !== before.dev ||
          current.ino !== before.ino ||
          current.uid !== before.uid ||
          current.mode !== before.mode ||
          current.nlink < 1n ||
          (!before.isDirectory() && current.nlink !== before.nlink)
        ) {
          refused()
        }
      }
      if (opened.nlink !== named.nlink) {
        refused()
      }
    }
  }
  try {
    for (const [path, before] of entries) {
      const fd = openSync(
        path,
        constants.O_RDONLY |
          constants.O_NOFOLLOW |
          (before.isDirectory() ? constants.O_DIRECTORY : 0)
      )
      pinned.push({ path, before, fd })
    }
    verify()
    return { verify, close }
  } catch (error) {
    close()
    throw error
  }
}

function publishExclusive(path: string, generation: string, body: string): void {
  const stage = `${path}.${generation}.stage`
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

/** Publishes and performs a dormant move while this worker owns both local transactions. */
export function prepareBotHomeRename(
  root: string,
  program: string,
  credentialRoot: string,
  value: BoundBotFolderRenameIntent,
  authority: ProfileStateSqliteAuthority,
  runNative: RunNative
): void {
  const parsed = parseBotFolderRenameIntent(value)
  if (
    parsed.version !== 2 ||
    !program ||
    (process.platform !== 'linux' && process.platform !== 'darwin') ||
    realpathSync(root) !== root
  ) {
    refused()
  }
  const intent = parsed
  const coordination = join(root, '.orca-coordination')
  const admission = join(coordination, 'bot-home-admission')
  const intents = join(coordination, 'bot-folder-rename-intents')
  const rootInfo = lstatSync(root, { bigint: true })
  const stateInfo = lstatSync(coordination, { bigint: true })
  const admissionInfo = lstatSync(admission, { bigint: true })
  if (
    !rootInfo.isDirectory() ||
    !stateInfo.isDirectory() ||
    !admissionInfo.isDirectory() ||
    stateInfo.dev !== rootInfo.dev ||
    admissionInfo.dev !== rootInfo.dev ||
    rootInfo.uid !== BigInt(process.getuid?.() ?? -1) ||
    stateInfo.uid !== rootInfo.uid ||
    admissionInfo.uid !== rootInfo.uid ||
    (rootInfo.mode & 0o022n) !== 0n ||
    (stateInfo.mode & 0o077n) !== 0n ||
    (admissionInfo.mode & 0o077n) !== 0n ||
    !same({ device: String(rootInfo.dev), inode: String(rootInfo.ino) }, intent.rootIdentity)
  ) {
    refused()
  }
  const key = createHash('sha256').update(intent.botId).digest('hex')
  const lock = join(admission, `${key}.lock`),
    marker = join(admission, `${key}.${intent.generation}.marker`)
  assertLocalVolume(runNative, program, lock, rootInfo.uid, rootInfo.dev)
  const { db, path: dbPath, info: dbInfo } = openCoordinationDatabase(coordination, rootInfo.uid)
  if (dbInfo.dev !== rootInfo.dev) {
    db.close()
    refused()
  }
  const profileDb = authority.openDatabase
  if (!profileDb) {
    db.close()
    refused()
  }
  let pinned: ReturnType<typeof pinRecoveryNodes> | undefined
  try {
    db.exec('BEGIN IMMEDIATE')
    profileDb.exec('BEGIN IMMEDIATE')
    authority.assertCurrentRevision()
    const snapshot = readProfileStateParsedSnapshot(profileDb).state
    const bots = Array.isArray(snapshot.bots) ? snapshot.bots.filter(isRecord) : []
    const workspaces = Array.isArray(snapshot.folderWorkspaces)
      ? snapshot.folderWorkspaces.filter(isRecord)
      : []
    const matchingBots = bots.filter((bot) => bot.id === intent.botId)
    const old = join(root, intent.oldFolder),
      next = join(root, intent.newFolder)
    const matchingWorkspaces = workspaces.filter((workspace) => workspace.id === intent.workspaceId)
    if (
      matchingBots.length !== 1 ||
      matchingWorkspaces.length !== 1 ||
      matchingBots[0]?.folderWorkspaceId !== intent.workspaceId ||
      matchingBots[0]?.folder !== intent.oldFolder ||
      matchingWorkspaces[0]?.folderPath !== old ||
      !same(identity(old), intent.identity) ||
      pathExists(next)
    ) {
      refused()
    }
    const botRecord: unknown = JSON.parse(secureRead(join(old, 'bot.json'), false))
    if (!isRecord(botRecord) || botRecord.id !== intent.botId) {
      refused()
    }
    const credentialPath = (folder: string) =>
      join(credentialRoot, `${createHash('sha256').update(folder).digest('hex').slice(0, 32)}.json`)
    if (pathExists(credentialPath(old)) || pathExists(credentialPath(next))) {
      refused()
    }
    try {
      mkdirSync(intents, { mode: 0o700 })
      syncDir(coordination)
    } catch (error) {
      if (!(error instanceof Error && 'code' in error && error.code === 'EEXIST')) {
        throw error
      }
    }
    const info = lstatSync(intents, { bigint: true })
    const preparedState = lstatSync(coordination, { bigint: true })
    if (
      !info.isDirectory() ||
      info.dev !== rootInfo.dev ||
      info.uid !== rootInfo.uid ||
      (info.mode & 0o077n) !== 0n ||
      readdirSync(intents).length !== 0 ||
      preparedState.dev !== stateInfo.dev ||
      preparedState.ino !== stateInfo.ino ||
      preparedState.uid !== stateInfo.uid ||
      preparedState.mode !== stateInfo.mode
    ) {
      refused()
    }
    if (pathExists(marker)) {
      refused()
    }
    pinned = pinRecoveryNodes([
      [root, rootInfo],
      [coordination, preparedState],
      [admission, admissionInfo],
      [intents, info],
      [dbPath, dbInfo]
    ])
    const intentPath = botFolderRenameIntentPath(coordination, intent.botId)
    publishExclusive(intentPath, intent.generation, `${JSON.stringify(intent)}\n`)
    const token = botFolderRenameOperationToken(intent)
    publishExclusive(
      marker,
      intent.generation,
      `${token}\n${old}\n${next}\n${intent.identity.device}\n${intent.identity.inode}\nforward\n`
    )
    runHelper(runNative, program, '--guarded-rename', lock, marker, intent, old, next, 'forward')
    if (identity(old) !== null || !same(identity(next), intent.identity)) {
      refused()
    }
    pinned.verify()
    syncDir(root)
    profileDb.exec('COMMIT')
    db.exec('COMMIT')
  } finally {
    try {
      pinned?.close()
    } finally {
      if (profileDb.isTransaction) {
        profileDb.exec('ROLLBACK')
      }
      if (db.isTransaction) {
        db.exec('ROLLBACK')
      }
      db.close()
    }
  }
}
