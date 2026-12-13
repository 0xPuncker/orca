import {
  linkSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  renameSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { pinRecoveryNodes } from './bot-home-prepare-worker'

it('pins a directory despite changing link counts and refuses replacement', () => {
  if (process.platform === 'win32') {
    return
  }
  const root = mkdtempSync(join(tmpdir(), 'orca-recovery-node-'))
  const directory = join(root, 'admission')
  mkdirSync(directory)
  const observed = lstatSync(directory, { bigint: true })
  const previous = observed
  Object.defineProperty(previous, 'nlink', { value: observed.nlink + 1n })
  try {
    const pinned = pinRecoveryNodes([[directory, previous]])
    try {
      writeFileSync(join(directory, 'marker'), 'synthetic')
      expect(() => pinned.verify()).not.toThrow()
      renameSync(directory, join(root, 'original'))
      mkdirSync(directory)
      expect(() => pinned.verify()).toThrow('bot_home_recovery_ambiguous')
    } finally {
      pinned.close()
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

it('refuses another hard link to a pinned regular file', () => {
  if (process.platform === 'win32') {
    return
  }
  const root = mkdtempSync(join(tmpdir(), 'orca-recovery-file-'))
  const path = join(root, 'state')
  try {
    writeFileSync(path, 'synthetic')
    const pinned = pinRecoveryNodes([[path, lstatSync(path, { bigint: true })]])
    try {
      linkSync(path, join(root, 'other'))
      expect(() => pinned.verify()).toThrow('bot_home_recovery_ambiguous')
    } finally {
      pinned.close()
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
