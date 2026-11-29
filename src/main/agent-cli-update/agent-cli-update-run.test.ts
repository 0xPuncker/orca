import { beforeEach, describe, expect, it, vi } from 'vitest'

const { findOwnAgentCli, latestAgentCliRelease, readAgentCliVersion, runProcess } = vi.hoisted(
  () => ({
    findOwnAgentCli: vi.fn(),
    latestAgentCliRelease: vi.fn(),
    readAgentCliVersion: vi.fn(),
    runProcess: vi.fn()
  })
)

vi.mock('@orca/process-host', () => ({ runProcess }))
vi.mock('./agent-cli-own-install', () => ({ findOwnAgentCli }))
vi.mock('../agent-launch/preflight/agent-cli-version-probe', () => ({ readAgentCliVersion }))
// The launcher file stays put while the version behind it changes.
vi.mock('../native-chat/agent-model-catalog/agent-model-catalog-input-stamp', () => ({
  agentModelCatalogInputStamp: async () => 'launcher'
}))
vi.mock('../native-chat/agent-model-catalog/agent-model-catalog-store', () => ({
  agentModelCatalogStore: { expireLaunchScopes: () => {} }
}))
vi.mock('./agent-cli-latest-release', () => ({ latestAgentCliRelease }))
vi.mock('./agent-cli-model-requirements', () => ({ readModelsNeedingCliUpdate: async () => [] }))

import { checkAgentCliUpdates, runAgentCliUpdate } from './agent-cli-update-service'

const cliAt = (program: string) => ({
  program,
  realPath: program,
  env: {},
  command: 'claude',
  version: { prefixArgs: [], env: {} }
})

// The CLIs on disk and the one a new chat finds; the updater changes them as a real one would.
let onDisk = new Map<string, string>()
let found = ''
let update = () => {}

beforeEach(() => {
  vi.resetAllMocks()
  findOwnAgentCli.mockImplementation(async () => cliAt(found))
  readAgentCliVersion.mockImplementation(async ({ program }: { program: string }) => ({
    version: onDisk.get(program) ?? null
  }))
  runProcess.mockImplementation(
    async ({ onChildTerminated }: { onChildTerminated: () => void }) => {
      update()
      onChildTerminated()
      return { code: 0, stdout: '', stderr: '', timedOut: false }
    }
  )
  latestAgentCliRelease.mockResolvedValue('2.0.0')
})

describe('runAgentCliUpdate', () => {
  it('reads the replacement in the same Homebrew installation', async () => {
    found = '/homebrew/Cellar/opencode/1.0.0/bin/opencode'
    onDisk = new Map([[found, '1.0.0']])
    update = () => {
      found = '/homebrew/Cellar/opencode/2.0.0/bin/opencode'
      onDisk.set(found, '2.0.0')
    }

    expect(await runAgentCliUpdate('opencode', {})).toEqual({ ok: true, verifiedVersion: '2.0.0' })
  })

  it('answers checks asked before and during an update with the updated version', async () => {
    onDisk = new Map([['/slow/bin/claude', '1.0.0']])
    found = '/slow/bin/claude'
    update = () => onDisk.set('/slow/bin/claude', '2.0.0')
    let lookupStarted = () => {}
    const started = new Promise<void>((resolve) => {
      lookupStarted = resolve
    })
    let answerLookup = () => {}
    latestAgentCliRelease.mockImplementationOnce(() => {
      lookupStarted()
      return new Promise((resolve) => {
        answerLookup = () => resolve('2.0.0')
      })
    })

    const before = checkAgentCliUpdates({}, ['claude'])
    await started
    const run = runAgentCliUpdate('claude', {})
    const during = checkAgentCliUpdates({}, ['claude'])
    answerLookup()

    expect(await run).toEqual({ ok: true, verifiedVersion: '2.0.0' })
    expect(await before).toEqual([])
    expect(await during).toEqual([])
  })

  it('reports success when the update fails but the CLI is already the latest', async () => {
    onDisk = new Map([['/b/bin/opencode', '1.0.0']])
    found = '/b/bin/opencode'
    expect(await checkAgentCliUpdates({}, ['opencode'])).toMatchObject([{ agent: 'opencode' }])
    runProcess.mockImplementationOnce(
      async ({ onChildTerminated }: { onChildTerminated: () => void }) => {
        onDisk.set('/b/bin/opencode', '2.0.0')
        onChildTerminated()
        return { code: 1, stdout: '', stderr: 'unsupported', timedOut: false }
      }
    )
    expect(await runAgentCliUpdate('opencode', {})).toEqual({ ok: true, verifiedVersion: '2.0.0' })
  })

  it('does not accept an updater that exits cleanly but leaves its replacement unreadable', async () => {
    found = '/unreadable/bin/claude'
    onDisk = new Map([[found, '1.0.0']])
    update = () => onDisk.delete(found)

    expect(await runAgentCliUpdate('claude', {})).toMatchObject({
      ok: false,
      output: 'Could not verify the installed CLI version. Expected 2.0.0 or newer.'
    })
  })

  it('serializes alias updates and verifies the second request without another install', async () => {
    found = '/alias/bin/opencode'
    onDisk = new Map([[found, '1.0.0']])
    let mutations = 0
    update = () => {
      mutations++
      onDisk.set(found, '2.0.0')
    }

    expect(
      await Promise.all([runAgentCliUpdate('opencode', {}), runAgentCliUpdate('opencode2', {})])
    ).toEqual([
      { ok: true, verifiedVersion: '2.0.0' },
      { ok: true, verifiedVersion: '2.0.0' }
    ])
    expect(mutations).toBe(1)
  })
  it('rejects a launcher retargeted to an unrelated already-current install', async () => {
    let actual = '/install-a/bin/claude'
    const launcher = '/path/bin/claude'
    onDisk = new Map([[launcher, '1.0.0']])
    findOwnAgentCli.mockImplementation(async () => ({ ...cliAt(launcher), realPath: actual }))
    update = () => {
      actual = '/install-b/bin/claude'
      onDisk.set(launcher, '2.0.0')
    }
    expect(await runAgentCliUpdate('claude', {})).toMatchObject({
      ok: false,
      output: 'Could not verify the installed CLI version. Expected 2.0.0 or newer.'
    })
  })

  it('verifies a sibling Claude native version in the same installation', async () => {
    let actual = '/home/fixture/.local/share/claude/versions/1.0.0'
    const launcher = '/path/bin/claude'
    onDisk = new Map([[launcher, '1.0.0']])
    findOwnAgentCli.mockImplementation(async () => ({ ...cliAt(launcher), realPath: actual }))
    update = () => {
      actual = '/home/fixture/.local/share/claude/versions/2.0.0'
      onDisk.set(launcher, '2.0.0')
    }
    expect(await runAgentCliUpdate('claude', {})).toEqual({ ok: true, verifiedVersion: '2.0.0' })
  })

  it('replies to a held alias probe with the post-update version', async () => {
    found = '/alias-check/bin/opencode'
    onDisk = new Map([[found, '1.0.0']])
    update = () => onDisk.set(found, '2.0.0')
    const reading = Promise.withResolvers<void>()
    const finish = Promise.withResolvers<{ version: string }>()
    readAgentCliVersion.mockImplementationOnce(() => {
      reading.resolve()
      return finish.promise
    })
    const check = checkAgentCliUpdates({}, ['opencode2'])
    await reading.promise
    const mutation = runAgentCliUpdate('opencode', {})
    await vi.waitFor(() => expect(findOwnAgentCli).toHaveBeenCalledWith('opencode', {}))
    expect(runProcess).not.toHaveBeenCalled()
    finish.resolve({ version: '1.0.0' })
    expect(await mutation).toEqual({ ok: true, verifiedVersion: '2.0.0' })
    expect(await check).toEqual([])
    expect(await checkAgentCliUpdates({}, ['opencode2'])).toEqual([])
  })
})
