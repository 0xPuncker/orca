import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync, existsSync } from 'node:fs'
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
    writeFileSync(marker, token, { mode: 0o600 })
    mkdirSync(source)
    const identity = statSync(source, { bigint: true })
    const program = await journalLegacyFileLockPath()
    const start = (destination = target, operationMarker = marker) => {
      const child = spawnProcess({
        program,
        args: [
          '--guarded-rename',
          lock,
          operationMarker,
          token,
          source,
          destination,
          String(identity.dev),
          String(identity.ino)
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
    const disconnected = start()
    expect(await ready(disconnected)).toBe('locked\n')
    const disconnectedResult = result(disconnected)
    disconnected.stdin.end()
    expect(await disconnectedResult).toBe(0)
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
        String(identity.ino)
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
    writeFileSync(marker, createHash('sha256').update('operation-2').digest('hex'))
    const stale = start()
    expect(await ready(stale)).toBe('locked\n')
    const staleResult = result(stale)
    stale.stdin.end('commit\n')
    expect(await staleResult).toBe(4)
    expect(existsSync(source)).toBe(true)
    writeFileSync(marker, token)
    writeFileSync(lock, token)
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
    const winner = start(secondTarget)
    expect(await ready(winner)).toBe('locked\n')
    const winnerResult = result(winner)
    winner.stdin.end('commit\n')
    expect(await winnerResult).toBe(0)
    expect(existsSync(source)).toBe(false)
    expect(existsSync(secondTarget)).toBe(true)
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
