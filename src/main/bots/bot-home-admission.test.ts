import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { spawnProcess } from '@orca/process-host'
import { journalLegacyFileLockPath } from '../native-chat/agent-session-journal/journal-native-helper-path'
import { acquireBotHomeAdmission } from './bot-home-admission'
import { botFolderRenameIntentPath } from './bot-folder-rename-intent'

it('excludes another process until release and blocks a pending intent', async () => {
  mkdirSync(join(process.cwd(), '.tmp'), { recursive: true })
  const root = mkdtempSync(join(process.cwd(), '.tmp', 'orca-admission-'))
  const signal = new AbortController().signal
  try {
    if (process.platform === 'win32') {
      await expect(acquireBotHomeAdmission(root, 'bot-1', signal)).rejects.toThrow(
        'bot_home_admission_unsupported'
      )
      return
    }
    const lease = await acquireBotHomeAdmission(root, 'bot-1', signal)
    try {
      await expect(acquireBotHomeAdmission(root, 'bot-1', signal)).rejects.toThrow()
      expect(lease.held()).toBe(true)
    } finally {
      await lease.close()
    }
    const next = await acquireBotHomeAdmission(root, 'bot-1', signal)
    await next.close()
    const intent = {
      version: 1,
      botId: 'bot-1',
      workspaceId: 'workspace-1',
      oldFolder: 'old',
      newFolder: 'new',
      identity: { device: '42', inode: '123' }
    }
    const { mkdir } = await import('node:fs/promises')
    await mkdir(join(root, 'bot-folder-rename-intents'))
    writeFileSync(botFolderRenameIntentPath(root, 'bot-1'), JSON.stringify(intent), { mode: 0o600 })
    await expect(acquireBotHomeAdmission(root, 'bot-1', signal)).rejects.toThrow(
      'bot_home_recovery_pending'
    )
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

it('allows a new holder after a separate holder is killed', async () => {
  mkdirSync(join(process.cwd(), '.tmp'), { recursive: true })
  const root = mkdtempSync(join(process.cwd(), '.tmp', 'orca-admission-'))
  const signal = new AbortController().signal
  try {
    if (process.platform === 'win32') {
      await expect(acquireBotHomeAdmission(root, 'bot-1', signal)).rejects.toThrow(
        'bot_home_admission_unsupported'
      )
      return
    }
    const initial = await acquireBotHomeAdmission(root, 'bot-1', signal)
    await initial.close()
    const name = createHash('sha256').update('bot-1').digest('hex')
    const path = join(root, 'bot-home-admission', `${name}.lock`)
    const child = spawnProcess({
      program: await journalLegacyFileLockPath(),
      args: [path],
      stdio: 'pipe'
    })
    child.stderr.resume()
    await new Promise<void>((resolve, reject) => {
      child.once('error', reject)
      child.stdout.once('data', () => resolve())
    })
    const exited = new Promise<void>((resolve) => child.once('close', () => resolve()))
    await expect(acquireBotHomeAdmission(root, 'bot-1', signal)).rejects.toThrow()
    child.kill('SIGKILL')
    await exited
    const recovered = await acquireBotHomeAdmission(root, 'bot-1', signal)
    await recovered.close()
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
