import { execFileSync } from 'node:child_process'
import {
  chmodSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { isProfileStateWriterRequest } from '../persistence/profile-state/writer/profile-state-writer-protocol'
import {
  botFolderRenameIntentPath,
  botFolderRenameOperationToken,
  classifyBotFolderRenameRecovery,
  readBotFolderRenameIntent,
  writeBotFolderRenameIntent,
  type BotFolderRenameIntent
} from './bot-folder-rename-intent'

const intent: BotFolderRenameIntent = {
  version: 1,
  botId: 'bot-1',
  workspaceId: 'workspace-1',
  oldFolder: 'dwight',
  newFolder: 'boss',
  identity: { device: '42', inode: '123' }
}

it('validates a bound writer intent before dispatch', () => {
  const bound = {
    ...intent,
    version: 2 as const,
    profileId: 'profile-1',
    rootIdentity: { device: '42', inode: '91' },
    generation: 'a'.repeat(64)
  }
  const request = (value: unknown) => ({
    id: 1,
    command: 'prepare-bot-home-rename',
    root: '/bots',
    helper: '/helper',
    credentialRoot: '/credentials',
    intent: value
  })
  expect(isProfileStateWriterRequest(request(bound))).toBe(true)
  for (const invalid of [
    { ...bound, extra: 'secret' },
    { ...bound, newFolder: '../escape' },
    { ...bound, newFolder: bound.oldFolder },
    { ...bound, profileId: '' },
    { ...bound, generation: 'invalid' },
    { ...bound, identity: { device: '42', inode: '0' } },
    { ...bound, rootIdentity: { ...bound.rootIdentity, extra: 1 } }
  ]) {
    expect(isProfileStateWriterRequest(request(invalid))).toBe(false)
  }
})

it('round trips a root and profile bound recovery intent without secret fields', async () => {
  if (process.platform === 'win32') {
    return
  }
  const root = mkdtempSync(join(tmpdir(), 'orca-bound-intent-'))
  try {
    const bound = {
      ...intent,
      version: 2 as const,
      profileId: 'profile-1',
      rootIdentity: { device: '42', inode: '91' },
      generation: 'a'.repeat(64)
    }
    await writeBotFolderRenameIntent(root, bound)
    expect(await readBotFolderRenameIntent(root, intent.botId)).toEqual(bound)
    expect(botFolderRenameOperationToken(bound)).toBe(
      '4dc961ed29996e90afd6f180794617fed34f4385dc8eee68c2fffc7b362fa738'
    )
    expect(botFolderRenameOperationToken({ ...bound, profileId: 'other' })).not.toBe(
      botFolderRenameOperationToken(bound)
    )
    expect(() => botFolderRenameOperationToken(intent)).toThrow('bot_folder_intent_unbound')
    expect(
      botFolderRenameOperationToken({ ...bound, rootIdentity: { device: '42', inode: '92' } })
    ).not.toBe(botFolderRenameOperationToken(bound))
    const path = botFolderRenameIntentPath(root, intent.botId)
    writeFileSync(path, JSON.stringify({ ...bound, generation: 'not-a-generation' }))
    await expect(readBotFolderRenameIntent(root, intent.botId)).rejects.toThrow()
    writeFileSync(path, JSON.stringify({ ...bound, credential: 'synthetic-secret' }))
    await expect(readBotFolderRenameIntent(root, intent.botId)).rejects.toThrow()
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

it('publishes a bounded intent once and rejects corrupt or mismatched records', async () => {
  const root = mkdtempSync(join(tmpdir(), 'orca-rename-intent-'))
  try {
    if (process.platform === 'win32') {
      await expect(writeBotFolderRenameIntent(root, intent)).rejects.toThrow(
        'bot_folder_intent_unsupported'
      )
      return
    }
    expect(await readBotFolderRenameIntent(root, intent.botId)).toBeNull()
    await writeBotFolderRenameIntent(root, intent)
    expect(await readBotFolderRenameIntent(root, intent.botId)).toEqual(intent)
    const path = botFolderRenameIntentPath(root, intent.botId)
    const before = readFileSync(path, 'utf8')
    await expect(
      writeBotFolderRenameIntent(root, { ...intent, newFolder: 'other' })
    ).rejects.toThrow('bot_folder_intent_exists')
    expect(readFileSync(path, 'utf8')).toBe(before)
    await expect(
      writeBotFolderRenameIntent(root, { ...intent, botId: 'other', newFolder: '../escape' })
    ).rejects.toThrow()
    for (const folder of ['con', 'com1', 'lpt9', 'group-team']) {
      await expect(
        writeBotFolderRenameIntent(root, { ...intent, newFolder: folder })
      ).rejects.toThrow()
    }
    const alias = join(root, 'alias')
    linkSync(path, alias)
    await expect(readBotFolderRenameIntent(root, intent.botId)).rejects.toThrow(
      'bot_folder_intent_unavailable'
    )
    rmSync(alias)
    writeFileSync(path, JSON.stringify({ ...intent, botId: 'another-bot' }))
    await expect(readBotFolderRenameIntent(root, intent.botId)).rejects.toThrow(
      'bot_folder_intent_mismatch'
    )
    writeFileSync(path, JSON.stringify({ ...intent, secret: 'not-allowed' }))
    await expect(readBotFolderRenameIntent(root, intent.botId)).rejects.toThrow()
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

it('blocks an interrupted legacy hard-link publication without removing either name', async () => {
  const root = mkdtempSync(join(tmpdir(), 'orca-rename-intent-'))
  try {
    if (process.platform === 'win32') {
      await expect(writeBotFolderRenameIntent(root, intent)).rejects.toThrow(
        'bot_folder_intent_unsupported'
      )
      return
    }
    const target = botFolderRenameIntentPath(root, intent.botId)
    mkdirSync(join(root, 'bot-folder-rename-intents'), { mode: 0o700 })
    const stage = `${target}.interrupted.tmp`
    execFileSync('node', [
      '-e',
      `const fs = require('node:fs'); fs.writeFileSync(process.argv[1], process.argv[3]); fs.linkSync(process.argv[1], process.argv[2]); process.exit(0)`,
      stage,
      target,
      JSON.stringify(intent)
    ])
    await expect(readBotFolderRenameIntent(root, intent.botId)).rejects.toThrow(
      'bot_folder_intent_unavailable'
    )
    expect(readFileSync(stage, 'utf8')).toBe(readFileSync(target, 'utf8'))
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

it('reads a published intent in a fresh process', async () => {
  const root = mkdtempSync(join(tmpdir(), 'orca-rename-intent-'))
  try {
    if (process.platform === 'win32') {
      await expect(writeBotFolderRenameIntent(root, intent)).rejects.toThrow(
        'bot_folder_intent_unsupported'
      )
      return
    }
    await writeBotFolderRenameIntent(root, intent)
    const script = `import { readBotFolderRenameIntent } from './src/main/bots/bot-folder-rename-intent.ts';
      console.log(JSON.stringify(await readBotFolderRenameIntent(process.argv[1], process.argv[2])))`
    const result = execFileSync(
      'node',
      ['--import', 'tsx', '--input-type=module', '-e', script, root, intent.botId],
      { encoding: 'utf8' }
    )
    expect(JSON.parse(result)).toEqual(intent)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

it('fails closed when the intent directory permits access to other users', async () => {
  const root = mkdtempSync(join(tmpdir(), 'orca-rename-intent-'))
  try {
    if (process.platform === 'win32') {
      await expect(writeBotFolderRenameIntent(root, intent)).rejects.toThrow(
        'bot_folder_intent_unsupported'
      )
      return
    }
    const directory = join(root, 'bot-folder-rename-intents')
    mkdirSync(directory, { mode: 0o700 })
    chmodSync(directory, 0o755)
    await expect(writeBotFolderRenameIntent(root, intent)).rejects.toThrow(
      'bot_folder_intent_unavailable'
    )
    expect(await readBotFolderRenameIntent(root, intent.botId)).toBeNull()
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

it('only classifies recovery when the recorded bot and unique directory identity agree', () => {
  const recorded = {
    botId: 'bot-1',
    workspaceId: 'workspace-1',
    folder: 'dwight',
    workspaceFolderName: 'dwight'
  }
  const present = { kind: 'present' as const, identity: { device: '42', inode: '123' } }
  const missing = { kind: 'missing' as const }
  expect(classifyBotFolderRenameRecovery(intent, recorded, present, missing)).toBe('old')
  expect(classifyBotFolderRenameRecovery(intent, recorded, missing, present)).toBe('rollback')
  expect(
    classifyBotFolderRenameRecovery(
      intent,
      { ...recorded, folder: 'boss', workspaceFolderName: 'boss' },
      missing,
      present
    )
  ).toBe('new')
  expect(classifyBotFolderRenameRecovery(intent, recorded, present, present)).toBe('blocked')
  expect(classifyBotFolderRenameRecovery(intent, recorded, missing, { kind: 'unknown' })).toBe(
    'blocked'
  )
  expect(
    classifyBotFolderRenameRecovery(
      intent,
      { ...recorded, workspaceFolderName: 'boss' },
      missing,
      present
    )
  ).toBe('blocked')
  expect(
    classifyBotFolderRenameRecovery(intent, recorded, missing, {
      kind: 'present',
      identity: { device: '42', inode: '999' }
    })
  ).toBe('blocked')
  expect(
    classifyBotFolderRenameRecovery(intent, { ...recorded, botId: 'other' }, present, missing)
  ).toBe('blocked')
  expect(classifyBotFolderRenameRecovery(intent, recorded, missing, present)).toBe('rollback')
})
