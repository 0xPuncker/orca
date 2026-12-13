import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { renameDirectoryNoReplace } from './rename-directory-no-replace'

it.skipIf(process.env.ORCA_JOURNAL_NATIVE_LOCK_TEST !== '1')(
  'allows exactly one competing directory move and leaves the other source intact',
  async () => {
    const root = mkdtempSync(join(tmpdir(), 'orca-exclusive-move-'))
    try {
      const first = join(root, 'first')
      const second = join(root, 'second')
      const target = join(root, 'target')
      mkdirSync(first)
      mkdirSync(second)
      writeFileSync(join(first, 'identity'), 'first')
      writeFileSync(join(second, 'identity'), 'second')
      const results = await Promise.allSettled([
        renameDirectoryNoReplace(first, target),
        renameDirectoryNoReplace(second, target)
      ])
      expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1)
      const failure = results.find((result) => result.status === 'rejected')
      expect(failure?.status === 'rejected' && failure.reason.message).toBe('destination_exists')
      const winner = readFileSync(join(target, 'identity'), 'utf8')
      const loser = winner === 'first' ? second : first
      expect(existsSync(loser)).toBe(true)
      expect(readFileSync(join(loser, 'identity'), 'utf8')).not.toBe(winner)
      const empty = join(root, 'empty')
      mkdirSync(empty)
      await expect(renameDirectoryNoReplace(loser, empty)).rejects.toThrow('destination_exists')
      expect(existsSync(loser)).toBe(true)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  }
)
