import { createHash } from 'node:crypto'
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  statSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
  existsSync
} from 'node:fs'
import { join } from 'node:path'
import { spawnProcess } from '@orca/process-host'
import { expect, it } from 'vitest'
import { journalLegacyFileLockPath } from '../native-chat/agent-session-journal/journal-native-helper-path'

// Allows bounded startup and cleanup of several real helper processes.
it('fences competing and stale guarded moves and never replaces a destination', async () => {
  mkdirSync(join(process.cwd(), '.tmp'), { recursive: true })
  const root = mkdtempSync(join(process.cwd(), '.tmp', 'orca-guarded-'))
  const children: ReturnType<typeof spawnProcess>[] = []
  try {
    if (process.platform === 'win32') {
      return
    }
    const lock = join(root, 'lock')
    const marker = join(root, 'marker')
    const source = join(root, 'old')
    const target = join(root, 'new')
    const token = createHash('sha256').update('operation-1').digest('hex')
    writeFileSync(lock, '', { mode: 0o600 })
    mkdirSync(source)
    const identity = statSync(source, { bigint: true })
    const payload = (generation: string, destination: string, direction = 'forward') =>
      `${generation}\n${source}\n${destination}\n${identity.dev}\n${identity.ino}\n${direction}\n`
    writeFileSync(marker, payload(token, target), { mode: 0o600 })
    const program = await journalLegacyFileLockPath()
    const start = (
      destination = target,
      operationMarker = marker,
      direction = 'forward',
      operationSource = source,
      operation = '--guarded-rename',
      operationLock = lock,
      generation = token
    ) => {
      const child = spawnProcess({
        program,
        args: [
          operation,
          operationLock,
          operationMarker,
          generation,
          operationSource,
          destination,
          String(identity.dev),
          String(identity.ino),
          direction
        ],
        stdio: 'pipe'
      })
      children.push(child)
      child.stderr.resume()
      return child
    }
    const ready = (child: ReturnType<typeof start>) =>
      new Promise<string>((resolve, reject) => {
        const timeout = setTimeout(() => {
          child.kill('SIGKILL')
          reject(new Error('helper readiness timeout'))
        }, 3000)
        child.once('error', (error) => {
          clearTimeout(timeout)
          reject(error)
        })
        child.once('close', () => {
          clearTimeout(timeout)
          reject(new Error('helper exited before readiness'))
        })
        child.stdout.once('data', (data) => {
          clearTimeout(timeout)
          resolve(data.toString())
        })
      })
    const result = (child: ReturnType<typeof start>) =>
      new Promise<number | null>((resolve, reject) => {
        const timeout = setTimeout(() => {
          child.kill('SIGKILL')
          reject(new Error('helper exit timeout'))
        }, 3000)
        child.once('error', (error) => {
          clearTimeout(timeout)
          reject(error)
        })
        child.once('close', (code) => {
          clearTimeout(timeout)
          resolve(code)
        })
      })
    for (const reserved of [
      '.orca-coordination',
      '.ORCA-COORDINATION.',
      'nested/.orca-coordination'
    ]) {
      const forbidden = start(join(root, reserved))
      expect(await result(forbidden)).toBe(4)
      const forbiddenSource = start(target, marker, 'forward', join(root, reserved))
      expect(await result(forbiddenSource)).toBe(4)
      expect(existsSync(source)).toBe(true)
    }
    const coordination = join(root, '.orca-coordination')
    const alias = join(root, 'move-alias')
    mkdirSync(coordination)
    symlinkSync(root, alias)
    const redirectedTarget = join(alias, 'redirected')
    writeFileSync(marker, payload(token, redirectedTarget))
    const redirected = start(redirectedTarget)
    expect(await ready(redirected)).toBe('locked\n')
    const redirectedResult = result(redirected)
    unlinkSync(alias)
    symlinkSync(coordination, alias)
    redirected.stdin.end('commit\n')
    expect(await redirectedResult).toBe(4)
    expect(existsSync(source)).toBe(true)
    expect(existsSync(join(coordination, 'redirected'))).toBe(false)
    writeFileSync(marker, payload(token, target))
    const disconnected = start()
    expect(await ready(disconnected)).toBe('locked\n')
    const disconnectedResult = result(disconnected)
    disconnected.stdin.end()
    expect(await disconnectedResult).toBe(8)
    expect(existsSync(source)).toBe(true)
    const coordinator = spawnProcess({
      program: 'node',
      args: [
        '-e',
        `const {spawn}=require('node:child_process'); const child=spawn(process.argv[1], process.argv.slice(2), {stdio:['pipe','inherit','inherit']}); process.stdin.resume();`,
        program,
        '--guarded-rename',
        lock,
        marker,
        token,
        source,
        target,
        String(identity.dev),
        String(identity.ino),
        'forward'
      ],
      stdio: 'pipe'
    })
    children.push(coordinator)
    coordinator.stderr.resume()
    expect(await ready(coordinator)).toBe('locked\n')
    const coordinatorResult = result(coordinator)
    coordinator.kill('SIGKILL')
    await coordinatorResult
    expect(existsSync(source)).toBe(true)
    const first = start()
    expect(await ready(first)).toBe('locked\n')
    const rival = start()
    const rivalResult = result(rival)
    expect(await rivalResult).toBe(6)
    const firstResult = result(first)
    first.kill('SIGKILL')
    await firstResult
    expect(existsSync(source)).toBe(true)
    const profileA = join(root, 'profile-a')
    const profileB = join(root, 'profile-b')
    symlinkSync(root, profileA)
    symlinkSync(root, profileB)
    const firstProfile = start(
      target,
      join(profileA, 'marker'),
      'forward',
      source,
      '--guarded-rename',
      join(profileA, 'lock')
    )
    expect(await ready(firstProfile)).toBe('locked\n')
    const secondProfile = start(
      target,
      join(profileB, 'marker'),
      'forward',
      source,
      '--guarded-rename',
      join(profileB, 'lock')
    )
    const secondProfileResult = result(secondProfile)
    expect(await secondProfileResult).toBe(6)
    const firstProfileResult = result(firstProfile)
    firstProfile.stdin.end()
    expect(await firstProfileResult).toBe(8)
    const mismatchedProfile = start(
      join(profileB, 'new'),
      join(profileB, 'marker'),
      'forward',
      join(profileB, 'old'),
      '--guarded-rename',
      join(profileB, 'lock')
    )
    expect(await ready(mismatchedProfile)).toBe('locked\n')
    const mismatchResult = result(mismatchedProfile)
    mismatchedProfile.stdin.end('commit\n')
    expect(await mismatchResult).toBe(4)
    expect(existsSync(source)).toBe(true)
    for (let attempt = 0; attempt < 2; attempt++) {
      const recovery = start(target, marker, 'forward', source, '--guarded-invalidate')
      expect(await ready(recovery)).toBe('locked\n')
      const recoveryResult = result(recovery)
      recovery.stdin.end('commit\n')
      expect(await recoveryResult).toBe(0)
    }
    const stale = start()
    expect(await ready(stale)).toBe('locked\n')
    const staleResult = result(stale)
    stale.stdin.end('commit\n')
    expect(await staleResult).toBe(4)
    expect(existsSync(source)).toBe(true)
    writeFileSync(marker, payload(token, target))
    writeFileSync(lock, payload(token, target))
    const aliased = start(target, lock)
    expect(await ready(aliased)).toBe('locked\n')
    const aliasedResult = result(aliased)
    aliased.stdin.end('commit\n')
    expect(await aliasedResult).toBe(4)
    expect(existsSync(source)).toBe(true)
    mkdirSync(target)
    const conflict = start()
    expect(await ready(conflict)).toBe('locked\n')
    const conflictResult = result(conflict)
    conflict.stdin.end('commit\n')
    expect(await conflictResult).toBe(9)
    expect(existsSync(source)).toBe(true)
    expect(statSync(target).isDirectory()).toBe(true)
    const secondTarget = join(root, 'final')
    const changedTarget = start(secondTarget)
    expect(await ready(changedTarget)).toBe('locked\n')
    const changedTargetResult = result(changedTarget)
    changedTarget.stdin.end('commit\n')
    expect(await changedTargetResult).toBe(4)
    expect(existsSync(source)).toBe(true)
    mkdirSync(join(root, 'alias'))
    const changedSource = start(target, marker, 'forward', `${root}/alias/../old`)
    expect(await ready(changedSource)).toBe('locked\n')
    const changedSourceResult = result(changedSource)
    changedSource.stdin.end('commit\n')
    expect(await changedSourceResult).toBe(4)
    expect(existsSync(source)).toBe(true)
    const changedDirection = start(target, marker, 'rollback')
    expect(await ready(changedDirection)).toBe('locked\n')
    const changedDirectionResult = result(changedDirection)
    changedDirection.stdin.end('commit\n')
    expect(await changedDirectionResult).toBe(4)
    writeFileSync(marker, payload(token, secondTarget))
    const winner = start(secondTarget)
    expect(await ready(winner)).toBe('locked\n')
    const winnerResult = result(winner)
    winner.stdin.end('commit\n')
    expect(await winnerResult).toBe(0)
    expect(existsSync(source)).toBe(false)
    expect(existsSync(secondTarget)).toBe(true)
    const afterMove = start(secondTarget, marker, 'forward', source, '--guarded-invalidate')
    expect(await ready(afterMove)).toBe('locked\n')
    const afterMoveResult = result(afterMove)
    afterMove.stdin.end('commit\n')
    expect(await afterMoveResult).toBe(0)
    const delayed = start(secondTarget)
    expect(await ready(delayed)).toBe('locked\n')
    const delayedResult = result(delayed)
    delayed.stdin.end('commit\n')
    expect(await delayedResult).toBe(4)
    expect(existsSync(secondTarget)).toBe(true)
    const rollbackToken = createHash('sha256').update('operation-rollback').digest('hex')
    writeFileSync(
      marker,
      `${rollbackToken}\n${secondTarget}\n${source}\n${identity.dev}\n${identity.ino}\nrollback\n`
    )
    const rollback = start(
      source,
      marker,
      'rollback',
      secondTarget,
      '--guarded-rename',
      lock,
      rollbackToken
    )
    expect(await ready(rollback)).toBe('locked\n')
    const rollbackResult = result(rollback)
    rollback.stdin.end('commit\n')
    expect(await rollbackResult).toBe(0)
    expect(existsSync(source)).toBe(true)
    for (let attempt = 0; attempt < 2; attempt++) {
      const recovery = start(
        source,
        marker,
        'rollback',
        secondTarget,
        '--guarded-invalidate',
        lock,
        rollbackToken
      )
      expect(await ready(recovery)).toBe('locked\n')
      const recoveryResult = result(recovery)
      recovery.stdin.end('commit\n')
      expect(await recoveryResult).toBe(0)
    }
  } finally {
    for (const child of children) {
      if (child.exitCode === null && child.signalCode === null) {
        const closed = new Promise<void>((resolve, reject) => {
          const timeout = setTimeout(() => reject(new Error('helper cleanup timeout')), 3000)
          child.once('close', () => {
            clearTimeout(timeout)
            resolve()
          })
        })
        child.kill('SIGKILL')
        await closed
      }
    }
    rmSync(root, { recursive: true, force: true })
  }
}, 10_000)

// Runs an instrumented native helper with bounded startup and cleanup.
it('syncs an already-invalid marker before acknowledging an interrupted publication', async () => {
  if (process.platform === 'win32') {
    return
  }
  const { execFileSync, spawn } = await import('node:child_process')
  const { readFileSync } = await import('node:fs')
  mkdirSync(join(process.cwd(), '.tmp'), { recursive: true })
  const root = mkdtempSync(join(process.cwd(), '.tmp', 'orca-invalidation-'))
  const children: ReturnType<typeof spawn>[] = []
  try {
    const binary = join(root, 'helper')
    execFileSync('cc', [
      '-DORCA_JOURNAL_TEST_FAULTS',
      'native/journal-file-lock/main.c',
      '-o',
      binary
    ])
    const lock = join(root, 'lock')
    const marker = join(root, 'marker')
    const source = join(root, 'old')
    const target = join(root, 'new')
    const token = createHash('sha256').update('operation').digest('hex')
    writeFileSync(lock, '', { mode: 0o600 })
    mkdirSync(source)
    const identity = statSync(source, { bigint: true })
    writeFileSync(
      marker,
      `${token}\n${source}\n${target}\n${identity.dev}\n${identity.ino}\nforward\n`,
      { mode: 0o600 }
    )
    const run = (operation: string, failAt?: string) =>
      new Promise<{ code: number | null; output: string }>((resolve, reject) => {
        const child = spawn(
          binary,
          [
            operation,
            lock,
            marker,
            token,
            source,
            target,
            String(identity.dev),
            String(identity.ino),
            'forward'
          ],
          {
            stdio: 'pipe',
            env: { ...process.env, ...(failAt ? { ORCA_TEST_FAIL_SYNC_AT: failAt } : {}) }
          }
        )
        children.push(child)
        child.stderr.resume()
        let output = ''
        let sent = false
        const timer = setTimeout(() => {
          child.kill('SIGKILL')
          reject(new Error('helper timeout'))
        }, 3000)
        child.stdout.on('data', (data) => {
          output += data.toString()
          if (!sent && output.includes('locked\n')) {
            sent = true
            child.stdin.end('commit\n')
          }
        })
        child.once('error', (error) => {
          clearTimeout(timer)
          reject(error)
        })
        child.once('close', (code) => {
          clearTimeout(timer)
          resolve({ code, output })
        })
      })
    const interrupted = await run('--guarded-invalidate', '2')
    expect(interrupted.code).toBe(8)
    expect(readFileSync(marker, 'utf8')).toBe('invalid\n')
    const failedRetry = await run('--guarded-invalidate', '1')
    expect(failedRetry.code).toBe(8)
    expect(failedRetry.output).not.toContain('invalidated')
    const retry = await run('--guarded-invalidate')
    expect(retry).toEqual({ code: 0, output: 'locked\ninvalidated\n' })
    const stale = await run('--guarded-rename')
    expect(stale.code).toBe(4)
    expect(existsSync(source)).toBe(true)
    expect(existsSync(target)).toBe(false)
  } finally {
    for (const child of children) {
      if (child.exitCode === null && child.signalCode === null) {
        const closed = new Promise<void>((resolve, reject) => {
          const timer = setTimeout(() => reject(new Error('helper cleanup timeout')), 3000)
          child.once('close', () => {
            clearTimeout(timer)
            resolve()
          })
        })
        child.kill('SIGKILL')
        await closed
      }
    }
    rmSync(root, { recursive: true, force: true })
  }
}, 10_000)
