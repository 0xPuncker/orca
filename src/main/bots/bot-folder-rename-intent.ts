import { createHash, randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { lstat, mkdir, open, unlink } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { z } from 'zod'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'
import { renameDirectoryNoReplace } from '../filesystem/rename-directory-no-replace'

const Folder = lazyZodSchema(() =>
  z
    .string()
    .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/)
    .max(128)
    .refine((value) => !/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])$/.test(value))
    .refine((value) => !value.startsWith('group-'))
)
const Identity = lazyZodSchema(() =>
  z.object({ device: z.string().regex(/^\d+$/), inode: z.string().regex(/^[1-9]\d*$/) }).strict()
)
const RenameIntent = lazyZodSchema(() =>
  z
    .discriminatedUnion('version', [
      z
        .object({
          version: z.literal(1),
          botId: z.string().min(1).max(256),
          workspaceId: z.string().min(1).max(256),
          oldFolder: Folder,
          newFolder: Folder,
          identity: Identity
        })
        .strict(),
      z
        .object({
          version: z.literal(2),
          botId: z.string().min(1).max(256),
          workspaceId: z.string().min(1).max(256),
          oldFolder: Folder,
          newFolder: Folder,
          identity: Identity,
          profileId: z.string().min(1).max(256),
          rootIdentity: Identity,
          generation: z.string().regex(/^[a-f0-9]{64}$/)
        })
        .strict()
    ])
    .refine((value) => value.oldFolder !== value.newFolder)
)

export type BotFolderRenameIntent = z.infer<typeof RenameIntent>
export type BoundBotFolderRenameIntent = Extract<BotFolderRenameIntent, { version: 2 }>
export function parseBotFolderRenameIntent(value: unknown): BotFolderRenameIntent {
  return RenameIntent.parse(value)
}
export type FolderObservation =
  | { kind: 'missing' }
  | { kind: 'unknown' }
  | { kind: 'present'; identity: BotFolderRenameIntent['identity'] }

export function botFolderRenameIntentPath(stateRoot: string, botId: string): string {
  const key = createHash('sha256').update(botId).digest('hex')
  return join(stateRoot, 'bot-folder-rename-intents', `${key}.json`)
}

export function botFolderRenameOperationToken(intent: BotFolderRenameIntent): string {
  const parsed = RenameIntent.parse(intent)
  if (parsed.version !== 2) {
    throw new Error('bot_folder_intent_unbound')
  }
  return createHash('sha256').update(JSON.stringify(parsed)).digest('hex')
}

async function syncDirectory(path: string): Promise<void> {
  const handle = await open(path, constants.O_RDONLY | constants.O_DIRECTORY)
  try {
    await handle.sync()
  } finally {
    await handle.close()
  }
}

/** Caller must hold the stable cross-process exclusion before publishing an intent. */
export async function writeBotFolderRenameIntent(
  stateRoot: string,
  value: BotFolderRenameIntent
): Promise<void> {
  const intent = RenameIntent.parse(value)
  if (process.platform === 'win32') {
    throw new Error('bot_folder_intent_unsupported')
  }
  const target = botFolderRenameIntentPath(stateRoot, intent.botId)
  const directory = dirname(target)
  const stage = `${target}.${randomUUID()}.tmp`
  await mkdir(directory, { mode: 0o700, recursive: true })
  const directoryStat = await lstat(directory)
  if (!directoryStat.isDirectory() || (directoryStat.mode & 0o077) !== 0) {
    throw new Error('bot_folder_intent_unavailable')
  }
  await syncDirectory(stateRoot)
  const handle = await open(stage, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL, 0o600)
  try {
    await handle.writeFile(`${JSON.stringify(intent)}\n`, 'utf8')
    await handle.sync()
  } finally {
    await handle.close()
  }
  try {
    await renameDirectoryNoReplace(stage, target)
  } catch (error) {
    if (error instanceof Error && error.message === 'destination_exists') {
      await unlink(stage)
      await syncDirectory(directory)
      throw new Error('bot_folder_intent_exists')
    }
    throw new Error('bot_folder_intent_outcome_unknown', { cause: error })
  }
  await syncDirectory(directory)
}

export async function readBotFolderRenameIntent(
  stateRoot: string,
  botId: string
): Promise<BotFolderRenameIntent | null> {
  const path = botFolderRenameIntentPath(stateRoot, botId)
  let handle: Awaited<ReturnType<typeof open>>
  try {
    handle = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0))
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
      return null
    }
    throw error
  }
  let text: string
  try {
    const opened = await handle.stat({ bigint: true })
    const named = await lstat(path, { bigint: true })
    if (
      !opened.isFile() ||
      !named.isFile() ||
      opened.nlink !== 1n ||
      opened.ino === 0n ||
      opened.dev !== named.dev ||
      opened.ino !== named.ino ||
      opened.size > 4096n
    ) {
      throw new Error('bot_folder_intent_unavailable')
    }
    text = await handle.readFile('utf8')
    const after = await lstat(path, { bigint: true })
    if (
      opened.dev !== after.dev ||
      opened.ino !== after.ino ||
      opened.size !== after.size ||
      opened.mtimeNs !== after.mtimeNs ||
      opened.ctimeNs !== after.ctimeNs
    ) {
      throw new Error('bot_folder_intent_unavailable')
    }
  } finally {
    await handle.close()
  }
  const intent = RenameIntent.parse(JSON.parse(text))
  if (intent.botId !== botId) {
    throw new Error('bot_folder_intent_mismatch')
  }
  return intent
}

export function classifyBotFolderRenameRecovery(
  intent: BotFolderRenameIntent,
  recorded: { botId: string; workspaceId: string; folder: string; workspaceFolderName: string },
  old: FolderObservation,
  next: FolderObservation
): 'old' | 'new' | 'rollback' | 'blocked' {
  if (recorded.botId !== intent.botId || recorded.workspaceId !== intent.workspaceId) {
    return 'blocked'
  }
  if (
    recorded.folder !== recorded.workspaceFolderName ||
    old.kind === 'unknown' ||
    next.kind === 'unknown'
  ) {
    return 'blocked'
  }
  const matches = (entry: FolderObservation): boolean =>
    entry.kind === 'present' &&
    entry.identity.device === intent.identity.device &&
    entry.identity.inode === intent.identity.inode
  if (matches(old) && next.kind === 'missing' && recorded.folder === intent.oldFolder) {
    return 'old'
  }
  if (old.kind === 'missing' && matches(next)) {
    if (recorded.folder === intent.oldFolder) {
      return 'rollback'
    }
    if (recorded.folder === intent.newFolder) {
      return 'new'
    }
  }
  return 'blocked'
}
