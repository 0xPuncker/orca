import { isUploadAvatar } from '../../shared/bot-avatar'
import type { Bot } from '../../shared/bot-types'
import {
  normalizeRuntimePathForComparison,
  relativePathInsideRoot
} from '../../shared/file-access/cross-platform-path'
import type { FolderWorkspace } from '../../shared/folder-workspaces/folder-workspace-types'
import { requireBotStore, requireStoredBot } from './bot-controller-store'
import type { BotControllerDependencies } from './bot-controller'
import { botHomeFolder, type BotHomeFilesystem } from './bot-home'
import {
  readBotHomePicture,
  readHomeUpload,
  readLegacyHomeUploadAvatar
} from './bot-avatar-revision'

export type BotAvatarRecoveryPaths = {
  botsRoot: () => string
  sharedAvatarBotsRoot?: () => string | null
  filesystem: BotHomeFilesystem
}

export class BotAvatarRecovery {
  constructor(
    private readonly deps: BotControllerDependencies,
    private readonly list: () => Bot[],
    private readonly serialize: (work: () => Promise<void>) => Promise<void>
  ) {}

  private folders(bot: Bot, workspaces: readonly FolderWorkspace[]): string[] {
    const home = botHomeFolder(bot, this.deps.botsRoot())
    const workspace = workspaces.find((entry) => entry.id === bot.folderWorkspaceId)
    const sharedRoot = this.deps.sharedAvatarBotsRoot?.()
    const shared = sharedRoot ? botHomeFolder(bot, sharedRoot) : null
    const sharedRelative = sharedRoot && shared ? relativePathInsideRoot(sharedRoot, shared) : null
    const paths = [
      home,
      workspace && !workspace.connectionId ? workspace.folderPath : null,
      sharedRelative ? shared : null
    ].filter((path): path is string => path !== null)
    return [
      ...new Map(paths.map((path) => [normalizeRuntimePathForComparison(path), path])).values()
    ]
  }

  /** The uploaded picture's PNG; null when the bot shows a mascot, an emoji or its initial. */
  async readAvatarImage(botId: string): Promise<Buffer | null> {
    const store = requireBotStore(this.deps.getStore())
    const bot = requireStoredBot(store, botId)
    const folders = this.folders(bot, store.getFolderWorkspaces())
    let expected = isUploadAvatar(bot.avatar) ? bot.avatar : null
    if (!expected) {
      const home = await readBotHomePicture(this.deps, bot).catch(() => null)
      expected = home?.known && isUploadAvatar(home.bot.avatar) ? home.bot.avatar : null
    }
    if (expected) {
      for (const folder of folders) {
        const found = await readHomeUpload(this.deps, bot.id, folder, expected)
        if (found) {
          return found.bytes
        }
      }
      return null
    }
    for (const folder of folders) {
      const legacy = await readLegacyHomeUploadAvatar(this.deps, bot, folder)
      if (legacy) {
        const found = await readHomeUpload(this.deps, bot.id, folder, legacy)
        if (found) {
          return found.bytes
        }
      }
    }
    return null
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
        try {
          const home = await readBotHomePicture(this.deps, bot).catch(() => null)
          if (home?.known && home.bot !== bot) {
            return { listed: bot, next: home.bot }
          }
          for (const folder of this.folders(bot, workspaces)) {
            const legacy = await readLegacyHomeUploadAvatar(this.deps, bot, folder)
            if (legacy) {
              return { listed: bot, next: { ...bot, avatar: legacy } }
            }
          }
          return null
        } catch {
          return null
        }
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
