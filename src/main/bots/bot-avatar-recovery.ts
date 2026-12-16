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
  readFallbackHomeAvatar,
  readHomeUpload,
  readLegacyHomeUploadAvatar
} from './bot-avatar-revision'

// bots.list waits this long for home pictures; a slower disk finishes in the background.
const RECONCILE_WAIT_MS = 500
// An unsettled read is abandoned after this, doubling per retry: each one may hold a libuv thread.
const RECONCILE_EXPIRE_MS = 60_000
const RECONCILE_MAX_EXPIRE_MS = 60 * 60_000

type HomeRead = { wait: Promise<void>; startedAt: number; expiresAfter: number }

type PictureUpdate = { listed: Bot; next: Bot }

export type BotAvatarReadOptions = {
  /** For display only: fallback bytes are not the named version, so never publish them as it. */
  fallback?: boolean
}

export type BotAvatarRecoveryPaths = {
  botsRoot: () => string
  sharedAvatarBotsRoot?: () => string | null
  filesystem: BotHomeFilesystem
}

export class BotAvatarRecovery {
  private readonly homeReads = new Map<string, HomeRead>()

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
  async readAvatarImage(
    botId: string,
    { fallback = false }: BotAvatarReadOptions = {}
  ): Promise<Buffer | null> {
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
      for (const folder of fallback ? folders : []) {
        const bytes = await readFallbackHomeAvatar(this.deps, bot.id, folder)
        if (bytes) {
          return bytes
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

  // A stuck read is waited on once until it expires; a slow one still saves when it lands.
  private boundedReconcile(bot: Bot, workspaces: readonly FolderWorkspace[]): Promise<void> {
    const running = this.homeReads.get(bot.id)
    let expiresAfter = RECONCILE_EXPIRE_MS
    if (running) {
      if (Date.now() - running.startedAt < running.expiresAfter) {
        return running.wait
      }
      console.warn(
        `[bots] home picture read for ${bot.id} did not settle in ${running.expiresAfter} ms; retrying`
      )
      expiresAfter = Math.min(running.expiresAfter * 2, RECONCILE_MAX_EXPIRE_MS)
    }
    const read: HomeRead = { wait: Promise.resolve(), startedAt: Date.now(), expiresAfter }
    this.homeReads.set(bot.id, read)
    const isCurrent = (): boolean => this.homeReads.get(bot.id) === read
    let timer: ReturnType<typeof setTimeout> | undefined
    const work = this.readPictureUpdate(bot, workspaces)
      .then((update) => (update && isCurrent() ? this.savePictureUpdate(update) : undefined))
      .catch((error: unknown) => {
        console.warn('[bots] could not save a home picture', error)
      })
      .finally(() => {
        clearTimeout(timer)
        if (isCurrent()) {
          this.homeReads.delete(bot.id)
        }
      })
    read.wait = Promise.race([
      work,
      new Promise<void>((resolve) => {
        timer = setTimeout(() => {
          console.warn(`[bots] home picture read for ${bot.id} is slow; not waiting for it`)
          resolve()
        }, RECONCILE_WAIT_MS)
      })
    ])
    return read.wait
  }

  private savePictureUpdate({ listed, next }: PictureUpdate): Promise<void> {
    return this.serialize(async () => {
      const store = this.deps.getStore()
      if (!store?.getBots || !store.saveBot) {
        return
      }
      if (store.getBots().find((entry) => entry.id === listed.id) === listed) {
        store.saveBot(next)
        this.deps.notifyBotsWritten(false)
      }
    })
  }

  private async readPictureUpdate(
    bot: Bot,
    workspaces: readonly FolderWorkspace[]
  ): Promise<PictureUpdate | null> {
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
  }

  /** Adopts newer picture state written into a shared bot home's bot.json by another profile. */
  async reconcileHomePictures(): Promise<void> {
    const listed = this.list()
    if (listed.length === 0) {
      return
    }
    const workspaces = this.deps.getStore()?.getFolderWorkspaces?.() ?? []
    await Promise.all(listed.map((bot) => this.boundedReconcile(bot, workspaces)))
  }
}
