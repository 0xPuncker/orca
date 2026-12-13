import { pinRecoveryNodes } from './bot-home-prepare-worker'
import {
  settleBotHomeIntentStages,
  stageRetiredIntent,
  finishRetiredIntents,
  validatedStoredHome
} from './bot-home-intent-stage-worker'
import { createHash } from 'node:crypto'
import { lstatSync, readdirSync, realpathSync } from 'node:fs'
import { join } from 'node:path'
import type { ProfileStateSqliteAuthority } from '../profile-state-sqlite-authority'
import { readProfileStateParsedSnapshot } from '../documents/profile-state-documents'
import {
  botFolderRenameIntentPath,
  botFolderRenameOperationToken,
  parseBotFolderRenameIntent
} from '../../../bots/bot-folder-rename-intent'
import {
  refused,
  syncDir,
  secureRead,
  pathExists,
  botHomeCredentialBlocksRecovery,
  identity,
  same,
  runHelper,
  assertLocalVolume,
  publishRollback,
  settlePublishedStage,
  openCoordinationDatabase,
  type RunNative
} from './bot-home-recovery-files'
import type { BotHomeRecoveryRecord } from './profile-state-writer-protocol'

/** Runs only inside the profile writer. Ambiguity retains the intent and refuses startup. */
export function recoverBotHomes(
  root: string,
  profileId: string,
  program: string,
  credentialRoot: string,
  records: BotHomeRecoveryRecord[],
  authority: ProfileStateSqliteAuthority,
  runNative: RunNative
): void {
  const coordination = join(root, '.orca-coordination')
  const intents = join(coordination, 'bot-folder-rename-intents')
  let names: string[]
  try {
    const state = lstatSync(coordination, { bigint: true })
    if (!state.isDirectory()) {
      refused()
    }
    const directory = lstatSync(intents, { bigint: true })
    if (!directory.isDirectory()) {
      refused()
    }
    names = readdirSync(intents)
    const afterState = lstatSync(coordination, { bigint: true })
    const afterDirectory = lstatSync(intents, { bigint: true })
    if (
      state.dev !== afterState.dev ||
      state.ino !== afterState.ino ||
      directory.dev !== afterDirectory.dev ||
      directory.ino !== afterDirectory.ino
    ) {
      refused()
    }
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
      return
    }
    throw error
  }
  if (!names.length) {
    return
  }
  if (!program || (process.platform !== 'linux' && process.platform !== 'darwin')) {
    refused()
  }
  if (realpathSync(root) !== root) {
    refused()
  }
  const rootInfo = lstatSync(root, { bigint: true })
  const stateInfo = lstatSync(coordination, { bigint: true })
  const intentDirInfo = lstatSync(intents, { bigint: true })
  const admissionInfo = lstatSync(join(coordination, 'bot-home-admission'), { bigint: true })
  if (
    !rootInfo.isDirectory() ||
    !stateInfo.isDirectory() ||
    stateInfo.dev !== rootInfo.dev ||
    intentDirInfo.dev !== rootInfo.dev ||
    admissionInfo.dev !== rootInfo.dev ||
    (rootInfo.mode & 0o022n) !== 0n ||
    (stateInfo.mode & 0o077n) !== 0n ||
    rootInfo.uid !== BigInt(process.getuid?.() ?? -1) ||
    stateInfo.uid !== rootInfo.uid ||
    !intentDirInfo.isDirectory() ||
    !admissionInfo.isDirectory() ||
    intentDirInfo.uid !== rootInfo.uid ||
    admissionInfo.uid !== rootInfo.uid ||
    (intentDirInfo.mode & 0o077n) !== 0n ||
    (admissionInfo.mode & 0o077n) !== 0n
  ) {
    refused()
  }
  for (const name of names) {
    const match = /^([a-f0-9]{64})\.json(?:\.[a-f0-9]{64}\.stage)?$/.exec(name)
    if (!match) {
      refused()
    }
    assertLocalVolume(
      runNative,
      program,
      join(coordination, 'bot-home-admission', `${match[1]}.lock`),
      rootInfo.uid,
      rootInfo.dev
    )
  }
  const { path: dbPath, info: dbInfo, db } = openCoordinationDatabase(coordination, rootInfo.uid)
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
    const retired: { path: string; content: string; device: bigint; inode: bigint }[] = []
    if (names.slice().sort().join('\n') !== readdirSync(intents).sort().join('\n')) {
      refused()
    }
    const currentDb = lstatSync(dbPath, { bigint: true })
    if (currentDb.dev !== dbInfo.dev || currentDb.ino !== dbInfo.ino || currentDb.nlink !== 1n) {
      refused()
    }
    pinned = pinRecoveryNodes([
      [root, rootInfo],
      [coordination, stateInfo],
      [intents, intentDirInfo],
      [join(coordination, 'bot-home-admission'), admissionInfo],
      [dbPath, dbInfo]
    ])
    settleBotHomeIntentStages(
      root,
      coordination,
      intents,
      profileId,
      credentialRoot,
      rootInfo,
      snapshot,
      records,
      names
    )
    names = readdirSync(intents)
    for (const name of names) {
      if (!/^[a-f0-9]{64}\.json$/.test(name)) {
        refused()
      }
      const intentPath = join(intents, name)
      const originalIdentity = lstatSync(intentPath, { bigint: true })
      const original = secureRead(intentPath)
      const intent = parseBotFolderRenameIntent(JSON.parse(original))
      if (
        intent.version !== 2 ||
        intent.profileId !== profileId ||
        !same({ device: String(rootInfo.dev), inode: String(rootInfo.ino) }, intent.rootIdentity) ||
        botFolderRenameIntentPath(coordination, intent.botId) !== intentPath
      ) {
        refused()
      }
      const { record, workspace } = validatedStoredHome(
        snapshot,
        records,
        intent.botId,
        intent.workspaceId
      )
      const old = join(root, intent.oldFolder),
        next = join(root, intent.newFolder)
      const expectedPath =
        record.folder === intent.oldFolder
          ? old
          : record.folder === intent.newFolder
            ? next
            : refused()
      if (workspace.folderPath !== expectedPath) {
        refused()
      }
      const oldInfo = identity(old),
        newInfo = identity(next)
      const atOld =
        same(oldInfo, intent.identity) && newInfo === null && record.folder === intent.oldFolder
      const atNew = oldInfo === null && same(newInfo, intent.identity)
      if (!atOld && !atNew) {
        refused()
      }
      if (
        botHomeCredentialBlocksRecovery(
          credentialRoot,
          old,
          next,
          record.folder === intent.newFolder
        )
      ) {
        refused()
      }
      const botHome = atOld ? old : next
      const botRecord: unknown = JSON.parse(secureRead(join(botHome, 'bot.json'), false))
      if (
        typeof botRecord !== 'object' ||
        botRecord === null ||
        !('id' in botRecord) ||
        botRecord.id !== intent.botId
      ) {
        refused()
      }
      const key = createHash('sha256').update(intent.botId).digest('hex')
      const parent = join(coordination, 'bot-home-admission')
      const lock = join(parent, `${key}.lock`),
        marker = join(parent, `${key}.${intent.generation}.marker`)
      const rollback = join(parent, `${key}.${intent.generation}.rollback`)
      const markerBody = `${botFolderRenameOperationToken(intent)}\n${old}\n${next}\n${intent.identity.device}\n${intent.identity.inode}\nforward\n`
      settlePublishedStage(marker, `${marker}.${intent.generation}.stage`, markerBody)
      runHelper(
        runNative,
        program,
        '--guarded-invalidate',
        lock,
        marker,
        intent,
        old,
        next,
        'forward'
      )
      if (atNew && record.folder === intent.oldFolder) {
        publishRollback(rollback, intent, next, old)
        runHelper(
          runNative,
          program,
          '--guarded-rename',
          lock,
          rollback,
          intent,
          next,
          old,
          'rollback'
        )
      }
      if (pathExists(rollback)) {
        runHelper(
          runNative,
          program,
          '--guarded-invalidate',
          lock,
          rollback,
          intent,
          next,
          old,
          'rollback'
        )
      }
      const final = record.folder === intent.oldFolder ? old : next
      const absent = record.folder === intent.oldFolder ? next : old
      const afterIdentity = lstatSync(intentPath, { bigint: true })
      if (
        !same(identity(final), intent.identity) ||
        identity(absent) !== null ||
        secureRead(intentPath) !== original ||
        afterIdentity.dev !== originalIdentity.dev ||
        afterIdentity.ino !== originalIdentity.ino
      ) {
        refused()
      }
      pinned.verify()
      syncDir(root)
      retired.push(
        stageRetiredIntent(intentPath, intent.generation, original, originalIdentity, intents)
      )
    }
    profileDb.exec('COMMIT')
    finishRetiredIntents(retired, intents)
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
