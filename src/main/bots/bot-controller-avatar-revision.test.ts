import {
  existsSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { crc32 } from 'node:zlib'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { closeTestStores, createStore, testState } from '../persistence/persistence-test-harness'
import type { Store } from '../persistence/loading-store/store'
import { BOT_AVATAR_FILE, mascotAvatar } from '../../shared/bot-avatar'
import { RuntimeProjectGroupController } from '../runtime/repositories/runtime-project-group-controller'
import { BotController } from './bot-controller'
import { botsRootFolder, localBotHomeFilesystem } from './bot-home'

/** A PNG header for a square image; `salt` changes the bytes without changing the size. */
function squarePng(size: number, salt = 0): Uint8Array {
  const bytes = new Uint8Array(32)
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52])
  new DataView(bytes.buffer).setUint32(16, size)
  new DataView(bytes.buffer).setUint32(20, size)
  bytes[31] = salt
  return bytes
}

/** squarePng with whole chunks: IHDR, IDAT, IEND and their checksums. */
function wholePng(salt: number): Buffer {
  const chunk = (type: string, data: Uint8Array): Buffer => {
    const body = Buffer.concat([Buffer.from(type, 'latin1'), data])
    const out = Buffer.alloc(body.length + 8)
    out.writeUInt32BE(data.length, 0)
    body.copy(out, 4)
    out.writeUInt32BE(crc32(body), body.length + 4)
    return out
  }
  const header = Buffer.from([0, 0, 2, 0, 0, 0, 2, 0, 8, 6, 0, 0, 0])
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', Uint8Array.of(salt)),
    chunk('IEND', new Uint8Array())
  ])
}

function expectBytes(actual: Buffer | null, expected: Buffer): void {
  expect(actual?.length).toBe(expected.length)
  expect(actual?.equals(expected)).toBe(true)
}

const osHome = vi.hoisted(() => ({ dir: '' }))
vi.mock('node:os', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  homedir: () => osHome.dir
}))
vi.mock('electron', () => ({ app: { getPath: () => testState.dir } }))
vi.mock('../ssh/config/ssh-config-parser', () => ({
  loadUserSshConfig: vi.fn(() => []),
  sshConfigHostsToTargets: vi.fn(() => [])
}))
vi.mock('../telemetry/client', () => ({ track: vi.fn() }))

describe('BotController', () => {
  let store: Store
  let bots: BotController
  const botsRoot = () => botsRootFolder()

  beforeEach(() => {
    testState.dir = mkdtempSync(join(tmpdir(), 'orca-bots-profile-'))
    osHome.dir = mkdtempSync(join(tmpdir(), 'orca-bots-home-'))
    store = createStore()
    const projectGroups = new RuntimeProjectGroupController({
      getStore: () => store,
      resolveRepo: vi.fn(),
      notifyReposChanged: vi.fn(),
      resolveFolderConnectionId: () => null,
      teardownFolderWorkspacePtys: vi.fn(async () => undefined),
      acquireFileWatcherRemoval: vi.fn(async () => ({ finish: async () => undefined })),
      cleanupRemovedFolderWorkspaceState: vi.fn(),
      emitWorktreeLifecycle: vi.fn()
    })
    bots = new BotController({
      getStore: () => store,
      notifyBotsWritten: vi.fn(),
      createFolderWorkspace: async (input) =>
        (await projectGroups.createFolderWorkspace(input)).folderWorkspace,
      deleteFolderWorkspace: vi.fn(async () => undefined),
      deleteBotAutomations: vi.fn(async () => undefined),
      leaveBotGroups: vi.fn(async () => {}),
      botsRoot: () => botsRootFolder(),
      slackIconsRoot: () => join(testState.dir, 'bot-slack-icons'),
      filesystem: localBotHomeFilesystem,
      forgetBot: vi.fn()
    })
  })

  afterEach(async () => {
    await closeTestStores()
    rmSync(testState.dir, { recursive: true, force: true })
    rmSync(osHome.dir, { recursive: true, force: true })
  })

  describe('avatar revision', () => {
    it('bumps on every picture, color or outfit write, the same value again included, and not on a rename', async () => {
      const bot = await bots.create({ name: 'Reviewer', avatar: mascotAvatar('A1') })
      expect(bot.avatarRevision).toBeUndefined()

      expect((await bots.setAvatarImage(bot.id, squarePng(512))).avatarRevision).toBe(1)
      expect((await bots.update(bot.id, { avatar: mascotAvatar('A1') })).avatarRevision).toBe(2)
      expect((await bots.update(bot.id, { avatar: mascotAvatar('A1') })).avatarRevision).toBe(3)
      expect((await bots.update(bot.id, { avatarColor: '#c9b8e8' })).avatarRevision).toBe(4)
      expect((await bots.update(bot.id, { name: 'Scout' })).avatarRevision).toBe(4)
    })

    it('refuses an upload once another picture write landed since its revision, A to B to A included', async () => {
      const bot = await bots.create({ name: 'Reviewer', avatar: mascotAvatar('A1') })
      await bots.update(bot.id, { avatar: mascotAvatar('K2') })
      await bots.update(bot.id, { avatar: mascotAvatar('A1') })

      await expect(bots.setAvatarImage(bot.id, squarePng(512), 0)).rejects.toThrow(
        'bot_avatar_changed'
      )
      const after = store.getBots().find((entry) => entry.id === bot.id)
      expect(after?.avatar).toBe(mascotAvatar('A1'))
      expect(existsSync(join(botsRoot(), 'reviewer', BOT_AVATAR_FILE))).toBe(false)
      expect((await bots.setAvatarImage(bot.id, squarePng(512), 2)).avatarRevision).toBe(3)
    })

    it('lets exactly one of two uploads expecting the same revision commit', async () => {
      const bot = await bots.create({ name: 'Reviewer' })
      const custom = await bots.setAvatarImage(bot.id, squarePng(512))
      const results = await Promise.allSettled([
        bots.setAvatarImage(bot.id, squarePng(512, 1), custom.avatarRevision),
        bots.setAvatarImage(bot.id, squarePng(512, 2), custom.avatarRevision)
      ])

      expect(results.map((result) => result.status)).toEqual(['fulfilled', 'rejected'])
      expect(readFileSync(join(botsRoot(), 'reviewer', BOT_AVATAR_FILE))).toEqual(
        Buffer.from(squarePng(512, 1))
      )
    })

    it('refuses an upload after a color change but not after a rename, and checks nothing without one', async () => {
      const bot = await bots.create({ name: 'Reviewer' })
      await bots.update(bot.id, { avatarColor: '#c9b8e8' })
      await expect(bots.setAvatarImage(bot.id, squarePng(512), 0)).rejects.toThrow(
        'bot_avatar_changed'
      )
      await bots.update(bot.id, { name: 'Scout' })
      expect((await bots.setAvatarImage(bot.id, squarePng(512), 1)).avatarRevision).toBe(2)
      expect((await bots.setAvatarImage(bot.id, squarePng(512, 1))).avatarRevision).toBe(3)
    })

    it('refuses an upload asked for before an outfit-only change, so the outfit wins', async () => {
      const bot = await bots.create({ name: 'Reviewer', avatar: mascotAvatar('A1') })
      const dressed = await bots.update(bot.id, { avatarOutfit: 'tie' })
      expect(dressed.avatarRevision).toBe(1)

      await expect(bots.setAvatarImage(bot.id, squarePng(512), 0)).rejects.toThrow(
        'bot_avatar_changed'
      )
      const after = store.getBots().find((entry) => entry.id === bot.id)
      expect(after?.avatar).toBe(mascotAvatar('A1'))
      expect(after?.avatarOutfit).toBe('tie')
      expect(existsSync(join(botsRoot(), 'reviewer', BOT_AVATAR_FILE))).toBe(false)
    })

    it('recovers the whole picture from a newer home after a transient failure without admitting a stale upload', async () => {
      const older = await bots.create({ name: 'Reviewer', avatar: mascotAvatar('A1') })
      await bots.update(older.id, { avatarOutfit: 'tie' })
      const saved = await bots.setAvatarImage(older.id, squarePng(512))
      const folder = join(botsRoot(), 'reviewer')
      const path = join(folder, 'bot.json')
      const healthy = readFileSync(path, 'utf8')
      store.saveBot(older)
      vi.spyOn(localBotHomeFilesystem, 'readText').mockResolvedValueOnce(null)
      try {
        await expect(bots.setAvatarImage(older.id, squarePng(512, 1), 0)).rejects.toThrow(
          'bot_avatar_home_unreadable'
        )
      } finally {
        vi.restoreAllMocks()
      }
      writeFileSync(path, JSON.stringify({ ...JSON.parse(healthy), avatarRevision: 'bad' }))
      await expect(bots.setAvatarImage(older.id, squarePng(512, 1), 0)).rejects.toThrow(
        'bot_avatar_home_unreadable'
      )
      writeFileSync(path, healthy)
      await expect(bots.setAvatarImage(older.id, squarePng(512, 1), 0)).rejects.toThrow(
        'bot_avatar_changed'
      )
      expect(readFileSync(join(folder, BOT_AVATAR_FILE))).toEqual(Buffer.from(squarePng(512)))
      expect(await bots.generationRevision(older.id, 0)).toMatchObject({ revision: 2 })
      expect(bots.list().find((entry) => entry.id === older.id)).toMatchObject({
        avatar: saved.avatar,
        avatarOutfit: 'tie',
        avatarRevision: 2
      })
      expect((await bots.setAvatarImage(older.id, squarePng(512, 2), 2)).avatarRevision).toBe(3)
    })

    it('leaves a conflicting revisionless home untouched and invalidates old tokens when its owner repairs it', async () => {
      const original = await bots.create({ name: 'Reviewer', avatar: mascotAvatar('A1') })
      const manual = squarePng(512, 1)
      const different = squarePng(512, 2)
      const before = await bots.setAvatarImage(original.id, manual)
      const folder = join(botsRoot(), 'reviewer')
      const path = join(folder, 'bot.json')
      const manifest = JSON.parse(readFileSync(path, 'utf8'))
      delete manifest.avatarRevision
      const conflict = JSON.stringify(manifest)
      writeFileSync(path, conflict)
      store.saveBot(original)
      await expect(bots.setAvatarImage(original.id, different, 0)).rejects.toThrow(
        'bot_avatar_home_unreadable'
      )
      expect(readFileSync(path, 'utf8')).toBe(conflict)
      expect(readFileSync(join(folder, BOT_AVATAR_FILE))).toEqual(Buffer.from(manual))
      rmSync(path)
      expect((await bots.update(original.id, { paused: true })).paused).toBe(true)
      expect(existsSync(path)).toBe(false)
      const repaired = await bots.setAvatarImage(original.id, manual)
      expect(repaired.avatarRevision).toBe(before.avatarRevision)
      await expect(
        bots.setAvatarImage(original.id, different, before.avatarRevision)
      ).rejects.toThrow('bot_avatar_changed')
      const fresh = await bots.generationRevision(original.id, 1, repaired.avatarRevisionEpoch)
      expect(
        (await bots.setAvatarImage(original.id, different, fresh.revision, fresh.epoch))
          .avatarRevision
      ).toBe(2)
    })

    it('requires a new history after a repaired home loses its revision', async () => {
      const { id } = await bots.create({ name: 'Reviewer' })
      const folder = join(botsRoot(), 'reviewer')
      const path = join(folder, 'bot.json')
      rmSync(path)
      const older = await bots.update(id, { avatar: mascotAvatar('A1') })
      rmSync(path)
      const manual = squarePng(512, 1)
      const saved = await bots.setAvatarImage(id, manual)
      const prior = await bots.generationRevision(id, 2, saved.avatarRevisionEpoch)
      const manifest = JSON.parse(readFileSync(path, 'utf8'))
      delete manifest.avatarRevision
      const damaged = JSON.stringify(manifest)
      writeFileSync(path, damaged)
      store.saveBot(older)

      await expect(bots.generationRevision(id, 1, older.avatarRevisionEpoch)).rejects.toThrow(
        'bot_avatar_home_unreadable'
      )
      expect(readFileSync(path, 'utf8')).toBe(damaged)
      expect(readFileSync(join(folder, BOT_AVATAR_FILE))).toEqual(Buffer.from(manual))
      expect(bots.list().find((bot) => bot.id === id)).toEqual(older)

      const repaired = await bots.setAvatarImage(id, manual)
      expect(repaired.avatarRevision).toBe(prior.revision)
      expect(repaired.avatarRevisionEpoch).not.toBe(prior.epoch)
      const generated = squarePng(512, 2)
      await expect(bots.setAvatarImage(id, generated, prior.revision, prior.epoch)).rejects.toThrow(
        'bot_avatar_changed'
      )
      const fresh = await bots.generationRevision(id, 2, repaired.avatarRevisionEpoch)
      expect(
        (await bots.setAvatarImage(id, generated, fresh.revision, fresh.epoch)).avatarRevision
      ).toBe(3)
    })

    it('restores a mascot under a look picked at its revision only while the automatic replacement is current', async () => {
      const bot = await bots.create({ name: 'Reviewer', avatar: mascotAvatar('A1') })
      const look = { avatarOutfit: 'tie', lookAtRevision: 0 }
      await bots.setAvatarImage(bot.id, squarePng(512), 0)
      expect((await bots.update(bot.id, look)).avatar).toBe(mascotAvatar('A1'))
      await bots.setAvatarImage(bot.id, squarePng(512), 2)
      const manual = await bots.setAvatarImage(bot.id, squarePng(512, 1))
      expect((await bots.update(bot.id, { ...look, lookAtRevision: 2 })).avatar).toBe(manual.avatar)
      expect(await bots.readAvatarImage(bot.id)).toEqual(Buffer.from(squarePng(512, 1)))
    })

    it("keeps the revision in the home's bot.json, so a profile that lost its last save still refuses, renamed or not", async () => {
      const bot = await bots.create({ name: 'Reviewer' })
      const saved = await bots.setAvatarImage(bot.id, squarePng(512))
      expect(
        JSON.parse(readFileSync(join(botsRoot(), 'reviewer', 'bot.json'), 'utf8')).avatarRevision
      ).toBe(1)
      // The profile's debounced write never happened: the record is back where it was.
      store.saveBot({ ...saved, avatarRevision: undefined })
      // A rename rewrites bot.json from that record, and keeps the revision.
      await bots.update(bot.id, { name: 'Reviewer Two' })

      await expect(bots.setAvatarImage(bot.id, squarePng(512, 1), 0)).rejects.toThrow(
        'bot_avatar_changed'
      )
      expect((await bots.setAvatarImage(bot.id, squarePng(512, 1), 1)).avatarRevision).toBe(2)
    })

    it('reads avatar.png from the bound folder workspace when botsRoot differs and reconciles upload avatars from bot.json', async () => {
      const bot = await bots.create({ name: 'Boss' })
      const bytes = squarePng(512, 9)
      const saved = await bots.setAvatarImage(bot.id, bytes)

      // Revisioned bot.json written by another profile sharing ~/.orca/bots.
      store.saveBot({
        ...bot,
        avatar: null,
        avatarRevision: undefined,
        avatarRevisionEpoch: undefined
      })
      expect(await bots.readAvatarImage(bot.id)).toEqual(Buffer.from(bytes))
      await bots.reconcileHomePictures()
      expect(bots.list().find((entry) => entry.id === bot.id)?.avatar).toBe(saved.avatar)

      // Revisionless legacy bot.json with upload:<hash> when store has no avatar yet.
      const realFolder = join(botsRoot(), bot.folder)
      const manifest = JSON.parse(readFileSync(join(realFolder, 'bot.json'), 'utf8'))
      delete manifest.avatarRevision
      delete manifest.avatarRevisionEpoch
      writeFileSync(join(realFolder, 'bot.json'), JSON.stringify(manifest, null, 2))
      store.saveBot({
        ...bot,
        avatar: null,
        avatarRevision: undefined,
        avatarRevisionEpoch: undefined
      })
      expect(await bots.readAvatarImage(bot.id)).toEqual(Buffer.from(bytes))
      await bots.reconcileHomePictures()
      expect(bots.list().find((entry) => entry.id === bot.id)?.avatar).toBe(saved.avatar)

      // Bound local folderWorkspace fallback when botsRoot differs from the real folder path.
      const emptyRoot = mkdtempSync(join(tmpdir(), 'orca-empty-bots-root-'))
      try {
        const isolatedBots = new BotController({
          getStore: () => store,
          notifyBotsWritten: vi.fn(),
          createFolderWorkspace: vi.fn(),
          deleteFolderWorkspace: vi.fn(async () => undefined),
          deleteBotAutomations: vi.fn(async () => undefined),
          botsRoot: () => emptyRoot,
          slackIconsRoot: () => join(emptyRoot, 'slack-icons'),
          filesystem: localBotHomeFilesystem
        })
        store.updateFolderWorkspace(bot.folderWorkspaceId, { folderPath: realFolder })
        expect(await isolatedBots.readAvatarImage(bot.id)).toEqual(Buffer.from(bytes))

        const sharedBots = new BotController({
          getStore: () => store,
          notifyBotsWritten: vi.fn(),
          createFolderWorkspace: vi.fn(),
          deleteFolderWorkspace: vi.fn(async () => undefined),
          deleteBotAutomations: vi.fn(async () => undefined),
          botsRoot: () => emptyRoot,
          sharedAvatarBotsRoot: () => botsRoot(),
          slackIconsRoot: () => join(emptyRoot, 'slack-icons'),
          filesystem: localBotHomeFilesystem
        })
        store.updateFolderWorkspace(bot.folderWorkspaceId, {
          folderPath: join(emptyRoot, bot.folder)
        })
        store.saveBot({
          ...bot,
          avatar: null,
          avatarRevision: undefined,
          avatarRevisionEpoch: undefined
        })
        await sharedBots.reconcileHomePictures()
        expect(sharedBots.list().find((entry) => entry.id === bot.id)?.avatar).toBe(saved.avatar)
        expect(await sharedBots.readAvatarImage(bot.id)).toEqual(Buffer.from(bytes))
      } finally {
        rmSync(emptyRoot, { recursive: true, force: true })
      }
    })

    it('only reads matching image bytes from a manifest owned by the bot', async () => {
      const bot = await bots.create({ name: 'Boss' })
      const bytes = squarePng(512, 9)
      const saved = await bots.setAvatarImage(bot.id, bytes)
      const primary = join(botsRoot(), bot.folder)
      const other = mkdtempSync(join(tmpdir(), 'orca-other-bot-home-'))
      try {
        const manifest = JSON.parse(readFileSync(join(primary, 'bot.json'), 'utf8'))
        writeFileSync(join(other, 'bot.json'), JSON.stringify(manifest))
        writeFileSync(join(other, BOT_AVATAR_FILE), bytes)
        store.updateFolderWorkspace(bot.folderWorkspaceId, { folderPath: other })
        writeFileSync(join(primary, BOT_AVATAR_FILE), wholePng(8))
        expect(await bots.readAvatarImage(bot.id, { fallback: true })).toEqual(Buffer.from(bytes))

        writeFileSync(join(other, 'bot.json'), JSON.stringify({ ...manifest, id: 'another-bot' }))
        expectBytes(await bots.readAvatarImage(bot.id, { fallback: true }), wholePng(8))
        writeFileSync(
          join(other, 'bot.json'),
          JSON.stringify({ ...manifest, avatar: 'upload:wrong' })
        )
        expectBytes(await bots.readAvatarImage(bot.id, { fallback: true }), wholePng(8))

        delete manifest.avatarRevision
        delete manifest.avatarRevisionEpoch
        writeFileSync(join(primary, 'bot.json'), JSON.stringify({ ...manifest, id: 'another-bot' }))
        writeFileSync(join(other, 'bot.json'), JSON.stringify(manifest))
        store.saveBot({
          ...bot,
          avatar: null,
          avatarRevision: undefined,
          avatarRevisionEpoch: undefined
        })
        expect(await bots.readAvatarImage(bot.id, { fallback: true })).toEqual(Buffer.from(bytes))
        expect(saved.avatar).toBe(manifest.avatar)
      } finally {
        rmSync(other, { recursive: true, force: true })
      }
    })

    it('continues listing bots when an avatar disappears or cannot be read', async () => {
      const bot = await bots.create({ name: 'Boss' })
      await bots.setAvatarImage(bot.id, squarePng(512))
      const manifestPath = join(botsRoot(), bot.folder, 'bot.json')
      const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
      delete manifest.avatarRevision
      delete manifest.avatarRevisionEpoch
      writeFileSync(manifestPath, JSON.stringify(manifest))
      store.saveBot({
        ...bot,
        avatar: null,
        avatarRevision: undefined,
        avatarRevisionEpoch: undefined
      })
      const read = vi
        .spyOn(localBotHomeFilesystem, 'readBytes')
        .mockRejectedValue(new Error('unreadable'))
      try {
        await expect(bots.reconcileHomePictures()).resolves.toBeUndefined()
        expect(bots.list().some((entry) => entry.id === bot.id)).toBe(true)
        await expect(bots.readAvatarImage(bot.id, { fallback: true })).resolves.toBeNull()
      } finally {
        read.mockRestore()
      }
      rmSync(join(botsRoot(), bot.folder, BOT_AVATAR_FILE))
      await expect(bots.reconcileHomePictures()).resolves.toBeUndefined()
      await expect(bots.readAvatarImage(bot.id, { fallback: true })).resolves.toBeNull()
    })

    it('falls back to an owned home picture only when it is a readable, valid image', async () => {
      const bot = await bots.create({ name: 'Boss' })
      await bots.setAvatarImage(bot.id, squarePng(512))
      const folder = join(botsRoot(), bot.folder)
      const imagePath = join(folder, BOT_AVATAR_FILE)
      const manifestPath = join(folder, 'bot.json')
      const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
      expect(await bots.readAvatarImage(bot.id, { fallback: true })).toEqual(
        Buffer.from(squarePng(512))
      )

      rmSync(imagePath)
      expect(await bots.readAvatarImage(bot.id, { fallback: true })).toBeNull()

      writeFileSync(imagePath, wholePng(8))
      expect(await bots.readAvatarImage(bot.id)).toBeNull()
      expectBytes(await bots.readAvatarImage(bot.id, { fallback: true }), wholePng(8))
      writeFileSync(manifestPath, JSON.stringify({ id: bot.id, avatar: manifest.avatar }))
      expectBytes(await bots.readAvatarImage(bot.id, { fallback: true }), wholePng(8))
      writeFileSync(manifestPath, JSON.stringify(manifest))

      for (const partial of [
        squarePng(512, 8),
        wholePng(8).subarray(0, 24),
        wholePng(8).subarray(0, -1)
      ]) {
        writeFileSync(imagePath, partial)
        expect(await bots.readAvatarImage(bot.id, { fallback: true })).toBeNull()
      }

      writeFileSync(imagePath, 'not an image')
      expect(await bots.readAvatarImage(bot.id, { fallback: true })).toBeNull()

      writeFileSync(imagePath, wholePng(8))
      const read = vi
        .spyOn(localBotHomeFilesystem, 'readBytes')
        .mockRejectedValue(new Error('unreadable'))
      try {
        await expect.soft(bots.readAvatarImage(bot.id, { fallback: true })).resolves.toBeNull()
      } finally {
        read.mockRestore()
      }

      writeFileSync(manifestPath, JSON.stringify({ ...manifest, id: 'another-bot' }))
      expect(await bots.readAvatarImage(bot.id, { fallback: true })).toBeNull()
      writeFileSync(manifestPath, JSON.stringify({ ...manifest, avatar: mascotAvatar('A1') }))
      expect(await bots.readAvatarImage(bot.id, { fallback: true })).toBeNull()
    })

    it.skipIf(process.platform === 'win32').each(['avatar.png', 'home folder'])(
      'does not serve a fallback picture through a symlinked %s',
      async (link) => {
        const bot = await bots.create({ name: 'Boss' })
        await bots.setAvatarImage(bot.id, squarePng(512))
        const folder = join(botsRoot(), bot.folder)
        const imagePath = join(folder, BOT_AVATAR_FILE)
        writeFileSync(imagePath, wholePng(8))
        expectBytes(await bots.readAvatarImage(bot.id, { fallback: true }), wholePng(8))

        const outside = mkdtempSync(join(tmpdir(), 'orca-outside-bot-home-'))
        try {
          if (link === 'avatar.png') {
            renameSync(imagePath, join(outside, BOT_AVATAR_FILE))
            symlinkSync(join(outside, BOT_AVATAR_FILE), imagePath)
          } else {
            renameSync(folder, join(outside, 'home'))
            symlinkSync(join(outside, 'home'), folder)
          }
          expectBytes(readFileSync(imagePath), wholePng(8))
          expect(await bots.readAvatarImage(bot.id, { fallback: true })).toBeNull()
        } finally {
          rmSync(outside, { recursive: true, force: true })
        }
      }
    )

    it('finishes reconciling home pictures when an avatar read never settles', async () => {
      const bot = await bots.create({ name: 'Boss' })
      const saved = await bots.setAvatarImage(bot.id, squarePng(512))
      const manifestPath = join(botsRoot(), bot.folder, 'bot.json')
      const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
      delete manifest.avatarRevision
      delete manifest.avatarRevisionEpoch
      writeFileSync(manifestPath, JSON.stringify(manifest))
      store.saveBot({
        ...bot,
        avatar: null,
        avatarRevision: undefined,
        avatarRevisionEpoch: undefined
      })
      let release = (): void => {}
      const hung = new Promise<Buffer>((resolve) => {
        release = () => resolve(Buffer.from(squarePng(512)))
      })
      const read = vi.spyOn(localBotHomeFilesystem, 'readBytes').mockReturnValue(hung)
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      try {
        const reconciling = bots.reconcileHomePictures()
        await vi.advanceTimersByTimeAsync(500)
        await reconciling
        // No clock advance: a second list must join the expired wait, not start another.
        await bots.reconcileHomePictures()
        vi.useRealTimers()
        release()
        await expect
          .poll(() => bots.list().find((entry) => entry.id === bot.id)?.avatar)
          .toBe(saved.avatar)
      } finally {
        vi.useRealTimers()
        release()
        read.mockRestore()
      }
    })

    it('reconciles a bot again once its never-settling home read has expired', async () => {
      const bot = await bots.create({ name: 'Boss' })
      const saved = await bots.setAvatarImage(bot.id, squarePng(512))
      const manifestPath = join(botsRoot(), bot.folder, 'bot.json')
      const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
      delete manifest.avatarRevision
      delete manifest.avatarRevisionEpoch
      writeFileSync(manifestPath, JSON.stringify(manifest))
      store.saveBot({
        ...bot,
        avatar: null,
        avatarRevision: undefined,
        avatarRevisionEpoch: undefined
      })
      let markHung = (): void => {}
      const hung = new Promise<void>((resolve) => {
        markHung = resolve
      })
      const read = vi.spyOn(localBotHomeFilesystem, 'readBytes').mockImplementation(() => {
        markHung()
        return new Promise<never>(() => {})
      })
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
      try {
        const stuck = bots.reconcileHomePictures()
        await vi.advanceTimersByTimeAsync(500)
        await stuck
        await hung
        read.mockRestore()

        await bots.reconcileHomePictures()
        expect(bots.list().find((entry) => entry.id === bot.id)?.avatar).toBeNull()

        vi.useRealTimers()
        vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 120_000 })
        await bots.reconcileHomePictures()
        vi.useRealTimers()
        await expect
          .poll(() => bots.list().find((entry) => entry.id === bot.id)?.avatar)
          .toBe(saved.avatar)
      } finally {
        vi.useRealTimers()
        read.mockRestore()
        warn.mockRestore()
      }
    })
  })
})
