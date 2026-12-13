type Identity = { device: string; inode: string }
type Base = {
  botId: string
  workspaceId: string
  oldFolder: string
  newFolder: string
  identity: Identity
}
export type BotFolderRenameIntent =
  | (Base & { version: 1 })
  | (Base & { version: 2; profileId: string; rootIdentity: Identity; generation: string })
export type BoundBotFolderRenameIntent = Extract<BotFolderRenameIntent, { version: 2 }>

const record = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
const keysAre = (value: Record<string, unknown>, keys: string[]) =>
  Object.keys(value).length === keys.length && keys.every((key) => Object.hasOwn(value, key))
const text = (value: unknown): value is string =>
  typeof value === 'string' && value.length > 0 && value.length <= 256
const folder = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.length <= 128 &&
  /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(value) &&
  !/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])$/.test(value) &&
  !value.startsWith('group-')
const identity = (value: unknown): value is Identity =>
  record(value) &&
  keysAre(value, ['device', 'inode']) &&
  typeof value.device === 'string' &&
  /^\d+$/.test(value.device) &&
  typeof value.inode === 'string' &&
  /^[1-9]\d*$/.test(value.inode)

export function parseBotFolderRenameIntent(value: unknown): BotFolderRenameIntent {
  if (!record(value)) {
    throw new Error('bot_folder_intent_invalid')
  }
  const baseKeys = ['version', 'botId', 'workspaceId', 'oldFolder', 'newFolder', 'identity']
  if (
    (value.version !== 1 && value.version !== 2) ||
    !keysAre(
      value,
      value.version === 1 ? baseKeys : [...baseKeys, 'profileId', 'rootIdentity', 'generation']
    ) ||
    !text(value.botId) ||
    !text(value.workspaceId) ||
    !folder(value.oldFolder) ||
    !folder(value.newFolder) ||
    value.oldFolder === value.newFolder ||
    !identity(value.identity)
  ) {
    throw new Error('bot_folder_intent_invalid')
  }
  const base = {
    botId: value.botId,
    workspaceId: value.workspaceId,
    oldFolder: value.oldFolder,
    newFolder: value.newFolder,
    identity: { device: value.identity.device, inode: value.identity.inode }
  }
  if (value.version === 1) {
    return { version: 1, ...base }
  }
  if (
    !text(value.profileId) ||
    !identity(value.rootIdentity) ||
    typeof value.generation !== 'string' ||
    !/^[a-f0-9]{64}$/.test(value.generation)
  ) {
    throw new Error('bot_folder_intent_invalid')
  }
  return {
    version: 2,
    ...base,
    profileId: value.profileId,
    rootIdentity: { device: value.rootIdentity.device, inode: value.rootIdentity.inode },
    generation: value.generation
  }
}

export function isBoundBotHomeIntent(value: unknown): value is BoundBotFolderRenameIntent {
  try {
    return parseBotFolderRenameIntent(value).version === 2
  } catch {
    return false
  }
}
