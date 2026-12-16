import { createHash, randomUUID } from 'node:crypto'
import { lstat, realpath } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { crc32 } from 'node:zlib'
import { z } from 'zod'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'
import {
  BOT_AVATAR_FILE,
  MAX_BOT_AVATAR_BYTES,
  isBotAvatarImage,
  isUploadAvatar,
  parseBotAvatar,
  uploadAvatar
} from '../../shared/bot-avatar'
import type { Bot } from '../../shared/bot-types'
import { BotAvatarColorSchema } from '../../shared/bots/bot-avatar-color'
import { BotStoredOutfitSchema } from '../../shared/bots/bot-avatar-outfit'
import { normalizeRuntimePathForComparison } from '../../shared/file-access/cross-platform-path'
import type { FolderWorkspace } from '../../shared/folder-workspaces/folder-workspace-types'
import { type BotHomeFilesystem, botHomeFolder, writeBotHome } from './bot-home'

type RevisionHomes = { filesystem: BotHomeFilesystem; botsRoot: () => string }
type Workspaces = () => readonly FolderWorkspace[]
type HomePicture = { bot: Bot; known: boolean; ownership: 'manifest' | 'workspace' | 'unreadable' }

const homePicture = lazyZodSchema(() =>
  z.object({
    id: z.string(),
    name: z.string(),
    agent: z.string(),
    members: z.array(z.unknown()),
    avatar: z.string().nullable(),
    avatarColor: BotAvatarColorSchema.nullable().optional(),
    avatarOutfit: BotStoredOutfitSchema.nullable().optional(),
    generatedOverMascot: z
      .string()
      .regex(/^mascot:[A-Z][0-9]+$/)
      .optional(),
    avatarRevision: z.number().int().nonnegative().optional(),
    avatarRevisionEpoch: z.uuid().optional()
  })
)

// Looser than homePicture: backups and syncs write a bot.json without `members`.
const homeOwner = lazyZodSchema(() => z.object({ id: z.string(), avatar: z.string() }))

export async function readBotHomePicture(homes: RevisionHomes, bot: Bot): Promise<HomePicture> {
  const path = join(botHomeFolder(bot, homes.botsRoot()), 'bot.json')
  const text = await homes.filesystem.readText(path).catch(() => null)
  let record: unknown
  try {
    record = JSON.parse(text ?? 'null')
  } catch {
    record = null
  }
  const owner = record && typeof record === 'object' && 'id' in record ? record.id : undefined
  if (typeof owner === 'string' && owner !== bot.id) {
    throw new Error('bot_folder_not_owned')
  }
  const parsed = homePicture.safeParse(record)
  if (!parsed.success) {
    // An existing file that could not be read might identify a different owner.
    if (text === null && (await homes.filesystem.statFile(path))) {
      return { bot, known: false, ownership: 'unreadable' }
    }
    return { bot, known: false, ownership: owner === bot.id ? 'manifest' : 'workspace' }
  }
  const home = parsed.data
  const samePicture =
    home.avatar === bot.avatar &&
    (home.avatarColor === undefined || home.avatarColor === (bot.avatarColor ?? null)) &&
    (home.avatarOutfit === undefined || home.avatarOutfit === (bot.avatarOutfit ?? null))
  const revision = home.avatarRevision ?? 0
  const profileRevision = bot.avatarRevision ?? 0
  if (
    (home.avatarRevisionEpoch !== undefined && home.avatarRevision === undefined) ||
    (!home.avatarRevisionEpoch && bot.avatarRevisionEpoch) ||
    (home.avatarRevisionEpoch === bot.avatarRevisionEpoch &&
      !samePicture &&
      (home.avatarRevision === undefined || revision === profileRevision))
  ) {
    return { bot, known: false, ownership: 'manifest' }
  }
  if (home.avatarRevisionEpoch === bot.avatarRevisionEpoch && revision <= profileRevision) {
    return { bot, known: true, ownership: 'manifest' }
  }
  return {
    known: true,
    ownership: 'manifest',
    bot: {
      ...bot,
      avatar: home.avatar,
      avatarRevision: revision,
      avatarRevisionEpoch: home.avatarRevisionEpoch,
      avatarColor: home.avatarColor === undefined ? bot.avatarColor : home.avatarColor,
      avatarOutfit: home.avatarOutfit === undefined ? bot.avatarOutfit : home.avatarOutfit,
      generatedOverMascot: home.generatedOverMascot
    }
  }
}

/** Recovers a revisionless `upload:<hash>` from `bot.json` only when the store has no avatar or revision yet and `avatar.png` exists. */
export async function readLegacyHomeUploadAvatar(
  homes: RevisionHomes,
  bot: Bot,
  folderPath?: string
): Promise<string | null> {
  if (
    bot.avatar !== null ||
    bot.avatarRevision !== undefined ||
    bot.avatarRevisionEpoch !== undefined
  ) {
    return null
  }
  const folder = folderPath ?? botHomeFolder(bot, homes.botsRoot())
  return (await readHomeUpload(homes, bot.id, folder))?.avatar ?? null
}

export async function readHomeUpload(
  homes: RevisionHomes,
  botId: string,
  folder: string,
  expectedAvatar?: string
): Promise<{ avatar: string; bytes: Buffer } | null> {
  const text = await homes.filesystem.readText(join(folder, 'bot.json')).catch(() => null)
  if (!text) {
    return null
  }
  let record: unknown
  try {
    record = JSON.parse(text)
  } catch {
    return null
  }
  const parsed = homePicture.safeParse(record)
  if (
    !parsed.success ||
    parsed.data.id !== botId ||
    !isUploadAvatar(parsed.data.avatar) ||
    (expectedAvatar !== undefined && parsed.data.avatar !== expectedAvatar)
  ) {
    return null
  }
  const bytes = await readHomeAvatarImage(homes, folder)
  if (!bytes) {
    return null
  }
  const version = createHash('sha256').update(bytes).digest('hex').slice(0, 16)
  return parsed.data.avatar === uploadAvatar(version) ? { avatar: parsed.data.avatar, bytes } : null
}

/** The home's own avatar.png when its manifest names an upload whose exact bytes are gone. */
export async function readFallbackHomeAvatar(
  homes: RevisionHomes,
  botId: string,
  folder: string
): Promise<Buffer | null> {
  const text = await homes.filesystem.readText(join(folder, 'bot.json')).catch(() => null)
  let record: unknown
  try {
    record = JSON.parse(text ?? 'null')
  } catch {
    return null
  }
  const parsed = homeOwner.safeParse(record)
  if (!parsed.success || parsed.data.id !== botId || !isUploadAvatar(parsed.data.avatar)) {
    return null
  }
  // No hash vouches for these bytes, so neither the home nor the file may be a symlink.
  if (!(await isOwnFolder(folder)) || !(await isRegularFile(join(folder, BOT_AVATAR_FILE)))) {
    return null
  }
  const bytes = await readHomeAvatarImage(homes, folder)
  return bytes && hasWholePngChunks(bytes) ? bytes : null
}

async function isOwnFolder(folder: string): Promise<boolean> {
  try {
    const expected = join(await realpath(dirname(folder)), basename(folder))
    return (
      normalizeRuntimePathForComparison(await realpath(folder)) ===
      normalizeRuntimePathForComparison(expected)
    )
  } catch {
    return false
  }
}

function isRegularFile(path: string): Promise<boolean> {
  return lstat(path).then(
    (entry) => entry.isFile(),
    () => false
  )
}

/** Every chunk whole with its checksum, through IEND, so a truncated or half-synced file is refused. */
function hasWholePngChunks(png: Buffer): boolean {
  let at = 8
  let hasImageData = false
  while (at + 12 <= png.length) {
    const dataEnd = at + 8 + png.readUInt32BE(at)
    if (
      dataEnd + 4 > png.length ||
      crc32(png.subarray(at + 4, dataEnd)) !== png.readUInt32BE(dataEnd)
    ) {
      return false
    }
    const type = png.toString('latin1', at + 4, at + 8)
    if (type === 'IEND') {
      return hasImageData && dataEnd + 4 === png.length
    }
    hasImageData ||= type === 'IDAT'
    at = dataEnd + 4
  }
  return false
}

async function readHomeAvatarImage(homes: RevisionHomes, folder: string): Promise<Buffer | null> {
  const imagePath = join(folder, BOT_AVATAR_FILE)
  const stat = await homes.filesystem.statFile(imagePath).catch(() => null)
  if (!stat || stat.size > MAX_BOT_AVATAR_BYTES) {
    return null
  }
  const bytes = await homes.filesystem.readBytes(imagePath).catch(() => null)
  return bytes && isBotAvatarImage(bytes) ? bytes : null
}

export function knownBotPicture(home: HomePicture): Bot {
  if (!home.known) {
    throw new Error('bot_avatar_home_unreadable')
  }
  return home.bot
}

/** Explicit choices may restart a damaged revision history in the bot's registered home. */
export function botForManualPicture(
  homes: RevisionHomes,
  home: HomePicture,
  workspaces: Workspaces
): Bot {
  if (home.known) {
    return home.bot
  }
  const bot = home.bot
  if (home.ownership === 'unreadable') {
    throw new Error('bot_avatar_home_unreadable')
  }
  if (home.ownership === 'workspace') {
    const folder = botHomeFolder(bot, homes.botsRoot())
    const workspace = workspaces().find((w) => w.id === bot.folderWorkspaceId)
    if (
      !workspace ||
      workspace.connectionId ||
      normalizeRuntimePathForComparison(workspace.folderPath) !==
        normalizeRuntimePathForComparison(folder)
    ) {
      throw new Error('bot_folder_not_owned')
    }
  }
  return { ...bot, avatarRevisionEpoch: randomUUID(), generatedOverMascot: undefined }
}

export async function writeBotAvatarImage(
  homes: RevisionHomes,
  bot: Bot,
  png: Uint8Array,
  workspaces: Workspaces,
  expectedAvatarRevision?: number,
  expectedAvatarEpoch?: string
): Promise<Bot> {
  if (!isBotAvatarImage(png)) {
    throw new Error('bot_avatar_invalid')
  }
  const folder = botHomeFolder(bot, homes.botsRoot())
  const home = await readBotHomePicture(homes, bot)
  const current =
    expectedAvatarRevision === undefined
      ? botForManualPicture(homes, home, workspaces)
      : knownBotPicture(home)
  const revision = current.avatarRevision ?? 0
  if (
    expectedAvatarRevision !== undefined &&
    (expectedAvatarRevision !== revision || expectedAvatarEpoch !== current.avatarRevisionEpoch)
  ) {
    throw new Error('bot_avatar_changed')
  }
  const version = createHash('sha256').update(png).digest('hex').slice(0, 16)
  const next: Bot = {
    ...current,
    avatar: uploadAvatar(version),
    avatarRevision: revision + 1,
    updatedAt: Date.now()
  }
  if (
    expectedAvatarRevision !== undefined &&
    current.avatar &&
    parseBotAvatar(current.avatar)?.kind === 'mascot'
  ) {
    next.generatedOverMascot = current.avatar
  } else {
    delete next.generatedOverMascot
  }
  await homes.filesystem.writeBytes(join(folder, BOT_AVATAR_FILE), png)
  await writeBotHome(homes.filesystem, folder, next)
  return next
}
