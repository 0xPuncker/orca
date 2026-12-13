import { createHash } from 'node:crypto'
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { build } from 'esbuild'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  linkSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync
} from 'node:fs'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import type { Bot } from '../../shared/bot-types'
import {
  closeTestStores,
  createStore,
  readPersistedStateJson,
  testState
} from '../persistence/persistence-test-harness'
import { journalLegacyFileLockPath } from '../native-chat/agent-session-journal/journal-native-helper-path'
import {
  botFolderRenameIntentPath,
  botFolderRenameOperationToken,
  readBotFolderRenameIntent
} from './bot-folder-rename-intent'
import { acquireBotHomeAdmission, resolveBotHomeCoordinationRoot } from './bot-home-admission'
import { localBotHomeFilesystem, writeBotHome } from './bot-home'
import { botToolCredentialsPath, useBotToolCredentialsRoot } from './bot-tool-credentials'
import { profileStateDatabaseFile } from '../../shared/orca-profiles/profile-state-storage-paths'
import { createProfileStateStoreForStartup } from '../persistence/profile-state/startup/profile-state-startup-authority'
import { ProfileStateSqliteAuthority } from '../persistence/profile-state/profile-state-sqlite-authority'
import { ProfileStateWriteWorkerClient } from '../persistence/profile-state/writer/profile-state-writer-worker-client'
import { BotItemsStore } from './bot-items-store'
import { BotGroupStore } from './bot-group-store'
import Database from '../sqlite/sync-database'

const writer = vi.hoisted(() => ({ path: '' }))
vi.mock('../persistence/profile-state/writer/profile-state-writer-worker-path', () => ({
  resolveProfileStateWriterWorkerPath: () => writer.path
}))

it.each([
  'before',
  'large-metadata',
  'after',
  'conflict',
  'credential',
  'credential-only-new',
  'credential-only-new-at-old',
  'root-mismatch',
  'marker-stage',
  'marker-conflict',
  'missing-marker',
  'intent-stage',
  'intent-stage-only',
  'stale-visible',
  'worker-stop',
  'worker-stop-after-move'
] as const)(
  'reconciles a moved home when restart is %s the record commit',
  async (commit) => {
    if (process.platform === 'win32') {
      return
    }
    mkdirSync(join(process.cwd(), '.tmp'), { recursive: true })
    const root = mkdtempSync(join(process.cwd(), '.tmp', 'orca-home-recovery-'))
    testState.dir = join(root, 'profile')
    const botsRoot = join(testState.dir, 'bots')
    mkdirSync(botsRoot, { mode: 0o700, recursive: true })
    useBotToolCredentialsRoot(join(root, 'credentials'))
    let reopened: Awaited<ReturnType<typeof createProfileStateStoreForStartup>>['store'] | undefined
    let client: ProfileStateWriteWorkerClient | undefined
    let stoppedPid: number | undefined
    try {
      writer.path = join(root, 'profile-writer.cjs')
      await build({
        entryPoints: [
          'src/main/persistence/profile-state/writer/profile-state-writer-worker-entry.ts'
        ],
        outfile: writer.path,
        bundle: true,
        platform: 'node',
        format: 'cjs',
        sourcemap: 'inline',
        logLevel: 'silent',
        plugins: [
          {
            name: 'synthetic-recovery-diagnostics',
            setup(build) {
              build.onLoad({ filter: /profile-state-writer-worker-entry\.ts$/ }, (args) => {
                const source = readFileSync(args.path, 'utf8')
                const before = `} catch {
        throw botHomeRecoveryError('indeterminate')`
                const after = `} catch (error) {
        const trace = error instanceof Error ? (error.stack ?? '').split('\\n').slice(1, 5).map((line) => { const match = /at ([\\w.]+).*:(\\d+):(\\d+)\\)?$/.exec(line); return match ? match[1] + ':' + match[2] + ':' + match[3] : null }).filter(Boolean) : []
        console.error('[synthetic recovery diagnostic]', error instanceof Error && 'code' in error ? error.code : 'none', trace.join(' > '))
        throw botHomeRecoveryError('indeterminate')`
                if (source.split(before).length !== 3) {
                  throw new Error('test diagnostic seam changed')
                }
                return {
                  contents: source
                    .replaceAll(before, after)
                    .replace(
                      "installWorkerSendLedger('orca-profile-state-writer')",
                      "process.setSourceMapsEnabled(true); installWorkerSendLedger('orca-profile-state-writer')"
                    ),
                  loader: 'ts'
                }
              })
            }
          }
        ]
      })
      let store = createStore()
      const group = store.createProjectGroup({
        name: 'Bots',
        parentPath: botsRoot,
        createdFrom: 'manual'
      })
      const old = join(botsRoot, 'old')
      const next = join(botsRoot, 'new')
      const workspace = store.createFolderWorkspace({
        projectGroupId: group.id,
        name: 'Bot',
        folderPath: old
      })
      const bot: Bot = {
        id: 'bot-1',
        name: 'Bot',
        hostId: 'local',
        folder: 'old',
        folderWorkspaceId: workspace.id,
        agent: 'claude',
        avatar: null,
        paused: false,
        permissionMode: 'ask',
        notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
        members: [],
        slack: null,
        chatSessionId: null,
        linear: null,
        github: null,
        createdAt: 1,
        updatedAt: 1
      }
      store.saveBot(bot)
      const chatId = '11111111-1111-4111-8111-111111111111'
      const itemPath = join(testState.dir, 'bot-items.sqlite')
      const items = BotItemsStore.open(itemPath)
      let item: ReturnType<typeof items.add>
      try {
        item = items.add(
          {
            ownerBotId: bot.id,
            chatId,
            source: { kind: 'home', title: 'Home Chat' },
            title: 'Synthetic item',
            description: 'keep',
            doneMeans: 'done',
            status: 'working',
            links: []
          },
          { kind: 'bot', botId: bot.id, chatId },
          1000
        )
      } finally {
        items.dispose()
      }
      const groupPath = join(testState.dir, 'synthetic-group.sqlite')
      const groupDb = new Database(groupPath)
      try {
        const groups = new BotGroupStore(groupDb)
        groups.put({
          id: 'group-1',
          name: 'Synthetic group',
          hostId: 'local',
          revision: 1,
          folder: join(root, 'group-home'),
          folderWorkspaceId: 'group-workspace',
          createdAt: 1,
          members: [{ botId: bot.id, sessionId: chatId }],
          replyMode: { kind: 'all' }
        })
        groups.append({
          id: 'chat-1',
          groupId: 'group-1',
          author: { kind: 'bot', id: bot.id, name: bot.name },
          text: 'Synthetic chat',
          createdAt: 1,
          turns: []
        })
      } finally {
        groupDb.close()
      }
      await writeBotHome(localBotHomeFilesystem, old, bot)
      writeFileSync(join(old, 'items-sentinel'), 'preserved')
      if (commit === 'large-metadata') {
        const body = {
          id: bot.id,
          members: Array.from({ length: 200 }, (_, index) => ({
            id: `member-${index}`,
            name: 'synthetic-person'
          }))
        }
        writeFileSync(join(old, 'bot.json'), JSON.stringify(body))
        expect(statSync(join(old, 'bot.json')).size).toBeGreaterThan(4096)
      }
      await store.flushPendingOrThrowAsync()
      const secondProfile = join(root, 'second-profile')
      if (commit === 'worker-stop' || commit === 'worker-stop-after-move') {
        mkdirSync(secondProfile)
        const secondAuthority = new ProfileStateSqliteAuthority(
          profileStateDatabaseFile(secondProfile),
          'second-profile'
        )
        try {
          secondAuthority.writeSerializedState(Buffer.from(readPersistedStateJson()))
        } finally {
          secondAuthority.close()
        }
      }
      const identity = statSync(old, { bigint: true })
      const reservation = await acquireBotHomeAdmission(
        botsRoot,
        bot.id,
        new AbortController().signal
      )
      await reservation.close()
      const coordination = await resolveBotHomeCoordinationRoot(botsRoot)
      const intent = {
        version: 2 as const,
        botId: bot.id,
        workspaceId: workspace.id,
        oldFolder: 'old',
        newFolder: 'new',
        identity: { device: String(identity.dev), inode: String(identity.ino) },
        profileId: 'persistence-test',
        rootIdentity: coordination.identity,
        generation: createHash('sha256').update('synthetic-operation').digest('hex')
      }
      let program = await journalLegacyFileLockPath()
      const pauseFile = join(root, 'helper-paused')
      if (commit === 'worker-stop' || commit === 'worker-stop-after-move') {
        program = join(root, 'fault-helper')
        execFileSync('cc', [
          '-DORCA_JOURNAL_TEST_FAULTS',
          'native/journal-file-lock/main.c',
          '-o',
          program
        ])
        vi.stubEnv('ORCA_TEST_GUARDED_PAUSE_FILE', pauseFile)
        vi.stubEnv('ORCA_TEST_GUARDED_PAUSE_POINT', commit === 'worker-stop' ? 'before' : 'after')
      }
      await closeTestStores()
      const authority = new ProfileStateSqliteAuthority(
        profileStateDatabaseFile(testState.dir),
        'persistence-test'
      )
      authority.readInitialState().takeParsedState?.()
      client = new ProfileStateWriteWorkerClient(authority.retireForWorker(), {
        workerPath: writer.path
      })
      await client.ready
      const preparation = client.prepareBotHomeRename(
        botsRoot,
        program,
        join(root, 'credentials'),
        intent
      )
      void preparation.catch(() => {})
      if (commit === 'worker-stop' || commit === 'worker-stop-after-move') {
        await vi.waitFor(() => expect(existsSync(pauseFile)).toBe(true), {
          timeout: 5000,
          interval: 10
        })
        stoppedPid = Number(readFileSync(pauseFile, 'utf8'))
        expect(Number.isSafeInteger(stoppedPid) && stoppedPid > 1).toBe(true)
        const coordinationProbe = await new Promise<{ code: number | null; output: string }>(
          (resolve, reject) => {
            const child = spawn(
              process.execPath,
              [
                '-e',
                `const {DatabaseSync}=require('node:sqlite'); const db=new DatabaseSync(process.argv[1],{timeout:0}); try { db.exec('BEGIN IMMEDIATE'); process.stdout.write('acquired'); process.exitCode=1 } catch (error) { process.stdout.write(String(error.errcode)); process.exitCode=error.errcode===5?0:2 } finally { db.close() }`,
                join(coordination.path, 'recovery.sqlite')
              ],
              { stdio: 'pipe' }
            )
            let output = ''
            const timer = setTimeout(() => {
              child.kill('SIGKILL')
              reject(new Error('coordination probe timeout'))
            }, 3000)
            child.stdout.on('data', (data) => {
              output += data.toString()
            })
            child.stderr.resume()
            child.stdin.end()
            child.once('error', (error) => {
              clearTimeout(timer)
              reject(error)
            })
            child.once('close', (code) => {
              clearTimeout(timer)
              resolve({ code, output })
            })
          }
        )
        expect(coordinationProbe).toEqual({ code: 0, output: '5' })
        const stopped = client.abort()
        const key = createHash('sha256').update(bot.id).digest('hex')
        const lock = join(coordination.path, 'bot-home-admission', `${key}.lock`)
        const marker = join(
          coordination.path,
          'bot-home-admission',
          `${key}.${intent.generation}.marker`
        )
        const rival = await new Promise<{ code: number | null; output: string }>(
          (resolve, reject) => {
            const child = spawn(
              program,
              [
                '--guarded-invalidate',
                lock,
                marker,
                botFolderRenameOperationToken(intent),
                old,
                next,
                String(identity.dev),
                String(identity.ino),
                'forward'
              ],
              { stdio: 'pipe' }
            )
            let output = ''
            const timer = setTimeout(() => {
              child.kill('SIGKILL')
              reject(new Error('rival timeout'))
            }, 3000)
            child.stdout.on('data', (data) => {
              output += data.toString()
            })
            child.stderr.resume()
            child.stdin.end()
            child.once('error', (error) => {
              clearTimeout(timer)
              reject(error)
            })
            child.once('close', (code) => {
              clearTimeout(timer)
              resolve({ code, output })
            })
          }
        )
        expect(rival).toEqual({ code: 6, output: 'failed lock EBUSY\n' })
        await expect(
          createProfileStateStoreForStartup({
            userDataPath: secondProfile,
            dataFile: join(secondProfile, 'orca-data.json'),
            databaseFile: profileStateDatabaseFile(secondProfile),
            profileId: 'second-profile',
            runtime: 'orcad',
            storageAuthority: 'runtime'
          })
        ).rejects.toThrow('bot_home_recovery_ambiguous')
        expect(existsSync(old)).toBe(commit === 'worker-stop')
        expect(existsSync(next)).toBe(commit === 'worker-stop-after-move')
        process.kill(stoppedPid, 'SIGCONT')
        stoppedPid = undefined
        await stopped
        await preparation.catch(() => {})
        vi.unstubAllEnvs()
      } else {
        await preparation
        await client.abort()
      }
      client = undefined
      const key = createHash('sha256').update(bot.id).digest('hex')
      const marker = join(
        coordination.path,
        'bot-home-admission',
        `${key}.${intent.generation}.marker`
      )
      if (commit === 'marker-stage') {
        linkSync(marker, `${marker}.${intent.generation}.stage`)
      }
      if (commit === 'marker-conflict') {
        writeFileSync(`${marker}.${intent.generation}.stage`, 'unrelated', { mode: 0o600 })
      }
      if (commit === 'missing-marker') {
        unlinkSync(marker)
      }
      const expectedIntent =
        commit === 'root-mismatch'
          ? {
              ...intent,
              rootIdentity: {
                ...intent.rootIdentity,
                inode: String(BigInt(intent.rootIdentity.inode) + 1n)
              }
            }
          : intent
      if (commit === 'root-mismatch') {
        writeFileSync(
          botFolderRenameIntentPath(coordination.path, bot.id),
          JSON.stringify(expectedIntent)
        )
      }
      if (commit === 'intent-stage' || commit === 'intent-stage-only') {
        const path = botFolderRenameIntentPath(coordination.path, bot.id)
        linkSync(path, `${path}.${intent.generation}.stage`)
        if (commit === 'intent-stage-only') {
          unlinkSync(path)
        }
      }
      if (commit === 'stale-visible') {
        const staleAuthority = new ProfileStateSqliteAuthority(
          profileStateDatabaseFile(testState.dir),
          'persistence-test'
        )
        staleAuthority.readInitialState().takeParsedState?.()
        client = new ProfileStateWriteWorkerClient(staleAuthority.retireForWorker(), {
          workerPath: writer.path
        })
        await client.ready
        await expect(
          client.recoverBotHomes(botsRoot, 'persistence-test', program, join(root, 'credentials'), [
            { botId: bot.id, workspaceId: workspace.id, folder: 'stale', workspacePath: old }
          ])
        ).rejects.toThrow('bot_home_recovery_ambiguous')
        await client.close().catch(() => {})
        client = undefined
        expect(await readBotFolderRenameIntent(coordination.path, bot.id)).toEqual(intent)
        expect(statSync(next, { bigint: true }).ino).toBe(identity.ino)
      }
      if (commit === 'after' || commit === 'credential') {
        store = createStore()
        store.saveBot({ ...bot, folder: 'new' })
        store.updateFolderWorkspace(workspace.id, { folderPath: next })
        await store.flushPendingOrThrowAsync()
      }
      if (commit === 'conflict') {
        mkdirSync(old)
        writeFileSync(join(old, 'competitor'), 'untouched')
      }
      const credential = botToolCredentialsPath(
        commit.startsWith('credential-only-new') ? next : old
      )
      if (commit === 'credential' || commit.startsWith('credential-only-new')) {
        mkdirSync(join(root, 'credentials'))
        writeFileSync(credential, 'synthetic-sealed-copy')
      }
      if (commit === 'credential-only-new-at-old') {
        renameSync(next, old)
      }
      await closeTestStores()
      const start = () =>
        createProfileStateStoreForStartup({
          userDataPath: testState.dir,
          dataFile: join(testState.dir, 'orca-data.json'),
          databaseFile: profileStateDatabaseFile(testState.dir),
          profileId: 'persistence-test',
          runtime: 'orcad',
          storageAuthority: 'runtime'
        })
      if (
        commit === 'conflict' ||
        commit === 'credential' ||
        commit === 'credential-only-new' ||
        commit === 'credential-only-new-at-old' ||
        commit === 'root-mismatch' ||
        commit === 'marker-conflict' ||
        commit === 'missing-marker'
      ) {
        const outcome: unknown = await start().then(
          (result) => {
            reopened = result.store
            return { code: 'unexpected_success', message: '' }
          },
          (error: unknown) => error
        )
        expect(outcome).toMatchObject({
          code: 'bot_home_recovery_ambiguous',
          message: expect.stringContaining('Keep both folders')
        })
        expect(await readBotFolderRenameIntent(coordination.path, bot.id)).toEqual(expectedIntent)
        const actualHome = commit === 'credential-only-new-at-old' ? old : next
        expect(statSync(actualHome, { bigint: true }).ino).toBe(identity.ino)
        expect(readFileSync(join(actualHome, 'items-sentinel'), 'utf8')).toBe('preserved')
        if (commit === 'conflict') {
          expect(readFileSync(join(old, 'competitor'), 'utf8')).toBe('untouched')
        } else if (commit === 'credential' || commit.startsWith('credential-only-new')) {
          expect(readFileSync(credential, 'utf8')).toBe('synthetic-sealed-copy')
        } else if (commit === 'marker-conflict') {
          expect(readFileSync(`${marker}.${intent.generation}.stage`, 'utf8')).toBe('unrelated')
        }
        return
      }
      reopened = (await start()).store
      const restored = reopened.getBots().find((entry) => entry.id === bot.id)
      const before =
        commit === 'before' ||
        commit === 'large-metadata' ||
        commit === 'marker-stage' ||
        commit === 'intent-stage' ||
        commit === 'intent-stage-only' ||
        commit === 'stale-visible' ||
        commit === 'worker-stop' ||
        commit === 'worker-stop-after-move'
      const expected = before ? old : next
      expect(restored?.folder).toBe(before ? 'old' : 'new')
      expect(
        reopened.getFolderWorkspaces().find((entry) => entry.id === workspace.id)?.folderPath
      ).toBe(expected)
      expect(await readBotFolderRenameIntent(coordination.path, bot.id)).toBeNull()
      await writeBotHome(localBotHomeFilesystem, expected, restored!)
      expect(statSync(expected, { bigint: true }).ino).toBe(identity.ino)
      expect(readFileSync(join(expected, 'items-sentinel'), 'utf8')).toBe('preserved')
      const restoredItems = BotItemsStore.open(itemPath)
      try {
        expect(restoredItems.get(item.uid)).toMatchObject({
          uid: item.uid,
          ownerBotId: bot.id,
          chatId,
          title: 'Synthetic item'
        })
      } finally {
        restoredItems.dispose()
      }
      const restoredGroupDb = new Database(groupPath)
      try {
        const restoredGroups = new BotGroupStore(restoredGroupDb)
        expect(restoredGroups.get('group-1').members).toEqual([
          { botId: bot.id, sessionId: chatId }
        ])
        expect(restoredGroups.messages('group-1')).toEqual([
          expect.objectContaining({ id: 'chat-1', text: 'Synthetic chat' })
        ])
      } finally {
        restoredGroupDb.close()
      }
      expect(existsSync(before ? next : old)).toBe(false)
      await reopened.freezeWritesAsync()
      reopened = (await start()).store
      expect(reopened.getBots().find((entry) => entry.id === bot.id)?.folder).toBe(
        before ? 'old' : 'new'
      )
      expect(statSync(expected, { bigint: true }).ino).toBe(identity.ino)
      expect(readFileSync(join(expected, 'items-sentinel'), 'utf8')).toBe('preserved')
      expect(existsSync(before ? next : old)).toBe(false)
      if (commit === 'before') {
        await reopened.freezeWritesAsync()
        const nextAuthority = new ProfileStateSqliteAuthority(
          profileStateDatabaseFile(testState.dir),
          'persistence-test'
        )
        nextAuthority.readInitialState().takeParsedState?.()
        client = new ProfileStateWriteWorkerClient(nextAuthority.retireForWorker(), {
          workerPath: writer.path
        })
        await client.ready
        const secondIntent = {
          ...intent,
          newFolder: 'another',
          generation: createHash('sha256').update('second-synthetic-operation').digest('hex')
        }
        await client.prepareBotHomeRename(
          botsRoot,
          program,
          join(root, 'credentials'),
          secondIntent
        )
        const later = join(botsRoot, 'another')
        expect(statSync(later, { bigint: true }).ino).toBe(identity.ino)
        const oldMarker = join(
          coordination.path,
          'bot-home-admission',
          `${key}.${intent.generation}.marker`
        )
        const lock = join(coordination.path, 'bot-home-admission', `${key}.lock`)
        const late = spawnSync(
          program,
          [
            '--guarded-rename',
            lock,
            oldMarker,
            botFolderRenameOperationToken(intent),
            old,
            next,
            String(identity.dev),
            String(identity.ino),
            'forward'
          ],
          { input: 'commit\n', encoding: 'utf8' }
        )
        expect(late.status).toBe(4)
        expect(statSync(later, { bigint: true }).ino).toBe(identity.ino)
        await client.abort()
        client = undefined
        reopened = (await start()).store
        expect(statSync(old, { bigint: true }).ino).toBe(identity.ino)
        expect(existsSync(later)).toBe(false)
      }
    } finally {
      if (stoppedPid !== undefined) {
        try {
          process.kill(stoppedPid, 'SIGCONT')
        } catch {}
      }
      vi.unstubAllEnvs()
      useBotToolCredentialsRoot(null)
      await client?.close().catch(() => {})
      await reopened?.freezeWritesAsync()
      await closeTestStores()
      rmSync(root, { recursive: true, force: true })
    }
  },
  15_000
)
