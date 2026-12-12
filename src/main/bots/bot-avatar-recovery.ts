import { join } from 'node:path'
import { BOT_AVATAR_FILE, isUploadAvatar } from '../../shared/bot-avatar'
import type { Bot } from '../../shared/bot-types'
import { normalizeRuntimePathForComparison } from '../../shared/file-access/cross-platform-path'
import { requireBotStore, requireStoredBot } from './bot-controller-store'
import type { BotControllerDependencies } from './bot-controller'
import { botHomeFolder } from './bot-home'
import { readBotHomePicture, readLegacyHomeUploadAvatar } from './bot-avatar-revision'

export class BotAvatarRecovery {
  constructor(
    private readonly deps: BotControllerDependencies,
    private readonly list: () => Bot[],
    private readonly serialize: (work: () => Promise<void>) => Promise<void>
  ) {}

  /** The uploaded picture's PNG; null when the bot shows a mascot, an emoji or its initial. */
  async readAvatarImage(botId: string): Promise<Buffer | null> {
    const store = requireBotStore(this.deps.getStore())
    const bot = requireStoredBot(store, botId)
    const homePath = botHomeFolder(bot, this.deps.botsRoot())
    const workspace = store
      .getFolderWorkspaces()
      .find((entry) => entry.id === bot.folderWorkspaceId)
    const workspacePath =
      workspace &&
      !workspace.connectionId &&
      normalizeRuntimePathForComparison(workspace.folderPath) !==
        normalizeRuntimePathForComparison(homePath)
        ? workspace.folderPath
        : null
    let hasUpload = isUploadAvatar(bot.avatar)
    if (!hasUpload) {
      const home = await readBotHomePicture(this.deps, bot).catch(() => null)
      hasUpload = Boolean(home?.known && isUploadAvatar(home.bot.avatar))
    }
    if (!hasUpload) {
      const legacy =
        (await readLegacyHomeUploadAvatar(this.deps, bot, homePath)) ??
        (workspacePath ? await readLegacyHomeUploadAvatar(this.deps, bot, workspacePath) : null)
      hasUpload = Boolean(legacy)
    }
    if (!hasUpload) {
      return null
    }
    const primary = await this.deps.filesystem.readBytes(join(homePath, BOT_AVATAR_FILE))
    if (primary) {
      return primary
    }
    return workspacePath
      ? this.deps.filesystem.readBytes(join(workspacePath, BOT_AVATAR_FILE))
      : null
  }

  /** Adopts newer picture state written into a shared bot home's bot.json by another profile. */
  async reconcileHomePictures(): Promise<void> {
    const listed = this.list()
    if (listed.length === 0) {
      return
    }
    const store = this.deps.getStore()
    const workspaces = store?.getFolderWorkspaces?.() ?? []
    const updates = await Promise.all(
      listed.map(async (bot) => {
        const home = await readBotHomePicture(this.deps, bot).catch(() => null)
        if (home?.known && home.bot !== bot) {
          return { listed: bot, next: home.bot }
        }
        const homePath = botHomeFolder(bot, this.deps.botsRoot())
        const workspace = workspaces.find((entry) => entry.id === bot.folderWorkspaceId)
        const workspacePath =
          workspace &&
          !workspace.connectionId &&
          normalizeRuntimePathForComparison(workspace.folderPath) !==
            normalizeRuntimePathForComparison(homePath)
            ? workspace.folderPath
            : undefined
        const legacy =
          (await readLegacyHomeUploadAvatar(this.deps, bot, homePath)) ??
          (workspacePath ? await readLegacyHomeUploadAvatar(this.deps, bot, workspacePath) : null)
        if (legacy) {
          return { listed: bot, next: { ...bot, avatar: legacy } }
        }
        return null
      })
    )
    const changed = updates.filter((entry): entry is { listed: Bot; next: Bot } => entry !== null)
    if (changed.length === 0) {
      return
    }
    await this.serialize(async () => {
      const store = this.deps.getStore()
      if (!store?.getBots || !store.saveBot) {
        return
      }
      const currentById = new Map(store.getBots().map((entry) => [entry.id, entry]))
      let savedAny = false
      for (const { listed: before, next } of changed) {
        if (currentById.get(before.id) === before) {
          store.saveBot(next)
          savedAny = true
        }
      }
      if (savedAny) {
        this.deps.notifyBotsWritten(false)
      }
    })
  }
}
