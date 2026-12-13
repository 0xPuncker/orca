import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { spawnProcess } from '@orca/process-host'
import { journalLegacyFileLockPath } from '../native-chat/agent-session-journal/journal-native-helper-path'
import { acquireBotHomeAdmission, resolveBotHomeCoordinationRoot } from './bot-home-admission'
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
    const profileA = join(root, 'profile-a')
    const profileB = join(root, 'profile-b')
    symlinkSync(root, profileA)
    symlinkSync(root, profileB)
    const resolved = await resolveBotHomeCoordinationRoot(profileA)
    expect(await resolveBotHomeCoordinationRoot(profileB, resolved.identity)).toEqual(resolved)
    const other = join(root, 'other')
    mkdirSync(other)
    await expect(resolveBotHomeCoordinationRoot(other, resolved.identity)).rejects.toThrow(
      'bot_home_root_mismatch'
    )
    const lease = await acquireBotHomeAdmission(profileA, 'bot-1', signal)
    try {
      await expect(acquireBotHomeAdmission(profileB, 'bot-1', signal)).rejects.toMatchObject({
        failure: { delete_step: 'lock', delete_errno: 'EBUSY' }
      })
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
    await mkdir(join(root, '.orca-coordination', 'bot-folder-rename-intents'))
    writeFileSync(
      botFolderRenameIntentPath(join(root, '.orca-coordination'), 'bot-1'),
      JSON.stringify(intent),
      { mode: 0o600 }
    )
    await expect(acquireBotHomeAdmission(root, 'bot-1', signal)).rejects.toThrow(
      'bot_home_recovery_pending'
    )
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

// Bounds startup and cleanup of the real helper process.
it('allows a new holder after a separate holder is killed', async () => {
  mkdirSync(join(process.cwd(), '.tmp'), { recursive: true })
  const root = mkdtempSync(join(process.cwd(), '.tmp', 'orca-admission-'))
  const signal = new AbortController().signal
  let child: ReturnType<typeof spawnProcess> | undefined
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
    const path = join(root, '.orca-coordination', 'bot-home-admission', `${name}.lock`)
    child = spawnProcess({
      program: await journalLegacyFileLockPath(),
      args: [path],
      stdio: 'pipe'
    })
    child.stderr?.resume()
    const holder = child
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('helper readiness timeout')), 3000)
      holder.once('error', (error) => {
        clearTimeout(timer)
        reject(error)
      })
      holder.once('close', () => {
        clearTimeout(timer)
        reject(new Error('helper exited before readiness'))
      })
      if (!holder.stdout) {
        clearTimeout(timer)
        reject(new Error('helper stdout unavailable'))
        return
      }
      holder.stdout.once('data', (data) => {
        clearTimeout(timer)
        if (data.toString() === 'locked\n') {
          resolve()
        } else {
          reject(new Error('unexpected helper response'))
        }
      })
    })
    const exited = new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('helper exit timeout')), 3000)
      holder.once('close', () => {
        clearTimeout(timer)
        resolve()
      })
    })
    await expect(acquireBotHomeAdmission(root, 'bot-1', signal)).rejects.toMatchObject({
      failure: { delete_step: 'lock', delete_errno: 'EBUSY' }
    })
    child.kill('SIGKILL')
    await exited
    const recovered = await acquireBotHomeAdmission(root, 'bot-1', signal)
    await recovered.close()
  } finally {
    if (child && child.exitCode === null && child.signalCode === null) {
      const closed = new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('helper cleanup timeout')), 3000)
        child?.once('close', () => {
          clearTimeout(timer)
          resolve()
        })
      })
      child.kill('SIGKILL')
      await closed
    }
    rmSync(root, { recursive: true, force: true })
  }
}, 10_000)
