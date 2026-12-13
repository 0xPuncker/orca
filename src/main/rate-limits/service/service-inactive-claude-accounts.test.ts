import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import { providerLiveUsageAccounts } from '../../providers/accounts/provider-live-usage-accounts'
import { getDefaultSettings } from '../../../shared/orca-profiles/constants'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { OAuthUsageError } from '../providers/claude/claude-oauth-usage-error'
import { fetchClaudeOAuthUsage } from '../providers/claude/claude-oauth-usage-request'
import { RateLimitService } from './rate-limit-service'

const fixture = vi.hoisted(() => ({ root: '' }))
const credentials = vi.hoisted(() => ({
  token: 'expired-token',
  expiresAt: Date.parse('2026-11-28T11:00:00Z')
}))

vi.mock('../providers/claude/claude-oauth-credentials', () => ({
  readClaudeOAuthCredentials: async () => ({
    token: credentials.token,
    accessTokenExpiresAt: credentials.expiresAt,
    hasRefreshableCredentials: true,
    source: 'credentials-file'
  }),
  resolveClaudeOAuthCredentialReadOptions: () => undefined
}))
vi.mock('../providers/claude/claude-oauth-usage-request', () => ({
  fetchClaudeOAuthUsage: vi.fn()
}))
vi.mock('../../claude-accounts/profiles/routing/claude-profile-installed-router', () => ({
  getClaudeProfileRouter: () => ({
    systemDefaultHome: () => join(fixture.root, 'system'),
    accountHome: (id: string) => join(fixture.root, id),
    accountUsagePreparation: (id: string) => ({
      configDir: join(fixture.root, id),
      envPatch: { CLAUDE_CONFIG_DIR: join(fixture.root, id) },
      provenance: 'managed',
      readingAccount: { accountId: id, runtime: 'host', wslDistro: null }
    })
  }),
  getClaudeWslProfileRouter: () => null
}))

vi.mock('../../minimax/minimax-cookie-store', () => ({
  hasMiniMaxSessionCookie: async () => false
}))
vi.mock('../../minimax/minimax-api-key-store', () => ({ hasMiniMaxApiKey: async () => false }))
vi.mock('../../zcode/zcode-plan-api-key-store', () => ({ hasZcodePlanApiKey: async () => false }))

const start = Date.parse('2026-11-28T12:00:00Z')

beforeEach(() => {
  fixture.root = mkdtempSync(join(tmpdir(), 'orca-quota-accounts-'))
  for (const id of ['alice', 'bob', 'idle', 'system']) {
    const home = join(fixture.root, id)
    mkdirSync(home)
    writeFileSync(join(home, '.credentials.json'), '{}')
  }
})

afterEach(() => {
  vi.useRealTimers()
  rmSync(fixture.root, { recursive: true, force: true })
  vi.mocked(fetchClaudeOAuthUsage).mockReset()
  credentials.token = 'expired-token'
  credentials.expiresAt = Date.parse('2026-11-28T11:00:00Z')
})

it('does not re-send an inactive account token the usage server rejected', async () => {
  vi.useFakeTimers()
  vi.setSystemTime(start)
  vi.mocked(fetchClaudeOAuthUsage).mockRejectedValue(
    new OAuthUsageError('OAuth API returned 401', 401, true)
  )
  const service = new RateLimitService()
  service.setInactiveClaudeAccountsResolver(() => [{ id: 'idle' }])

  for (let pass = 0; pass < 3; pass++) {
    vi.setSystemTime(start + pass * 61_000)
    await service.fetchInactiveClaudeAccountsOnOpen()
  }
  expect(fetchClaudeOAuthUsage).toHaveBeenCalledTimes(1)
  const { inactiveClaudeAccounts } = await service.getState()
  expect(inactiveClaudeAccounts[0]?.rateLimits?.usageMetadata?.failureKind).toBe('stale-token')

  // An explicit forced refresh bypasses the per-read rejected-token hold and renews it on 401.
  vi.setSystemTime(start + 180_000)
  await service.fetchInactiveClaudeAccountsOnOpen(false, true)
  expect(fetchClaudeOAuthUsage).toHaveBeenCalledTimes(2)
  expect(vi.mocked(fetchClaudeOAuthUsage).mock.calls[1]?.[0]).toBe('expired-token')

  // A wrongly stored expiry still gets one try an hour after the renewed rejection.
  vi.setSystemTime(start + 3_780_000)
  await service.fetchInactiveClaudeAccountsOnOpen()
  expect(fetchClaudeOAuthUsage).toHaveBeenCalledTimes(3)

  credentials.token = 'refreshed-token'
  vi.setSystemTime(start + 3_841_000)
  await service.fetchInactiveClaudeAccountsOnOpen()
  expect(fetchClaudeOAuthUsage).toHaveBeenCalledTimes(4)
  expect(vi.mocked(fetchClaudeOAuthUsage).mock.calls[3]?.[0]).toBe('refreshed-token')
})

it.each([
  [
    'a server error',
    new OAuthUsageError('OAuth API returned 500', 500, false),
    credentials.expiresAt
  ],
  [
    'a missing scope',
    new OAuthUsageError('requires user:profile scope', 403, true),
    credentials.expiresAt
  ],
  [
    'a 401 before the stored expiry',
    new OAuthUsageError('OAuth API returned 401', 401, true),
    start + 3_600_000
  ]
])('keeps re-sending an inactive account token after %s', async (_label, error, expiresAt) => {
  vi.useFakeTimers()
  credentials.expiresAt = expiresAt
  vi.mocked(fetchClaudeOAuthUsage).mockRejectedValue(error)
  const service = new RateLimitService()
  service.setInactiveClaudeAccountsResolver(() => [{ id: 'idle' }])

  for (let pass = 0; pass < 2; pass++) {
    vi.setSystemTime(start + pass * 61_000)
    await service.fetchInactiveClaudeAccountsOnOpen()
  }
  expect(fetchClaudeOAuthUsage).toHaveBeenCalledTimes(2)
})

it('forces retry past retryAtMs holds and coalesces concurrent forced refreshes', async () => {
  vi.useFakeTimers()
  vi.setSystemTime(start)
  const service = new RateLimitService()
  service.setInactiveClaudeAccountsResolver(() => [{ id: 'idle' }])

  vi.mocked(fetchClaudeOAuthUsage).mockRejectedValueOnce(
    new OAuthUsageError('Claude usage is rate limited right now.', 429, true, 300_000)
  )
  await service.fetchInactiveClaudeAccountsOnOpen()
  expect(fetchClaudeOAuthUsage).toHaveBeenCalledTimes(1)

  // Non-forced open respects active Retry-After.
  vi.setSystemTime(start + 61_000)
  await service.fetchInactiveClaudeAccountsOnOpen()
  expect(fetchClaudeOAuthUsage).toHaveBeenCalledTimes(1)

  // Forced refresh bypasses active Retry-After directly.
  vi.mocked(fetchClaudeOAuthUsage).mockResolvedValueOnce({
    provider: 'claude',
    session: { usedPercent: 40, windowMinutes: 300, resetsAt: null, resetDescription: null },
    weekly: null,
    updatedAt: start + 61_500,
    error: null,
    status: 'ok'
  })
  await service.fetchInactiveClaudeAccountsOnOpen(false, true)
  expect(fetchClaudeOAuthUsage).toHaveBeenCalledTimes(2)
  expect(
    (await service.getState()).inactiveClaudeAccounts[0]?.rateLimits?.session?.usedPercent
  ).toBe(40)

  // Forced refresh arriving mid-non-forced pass queues a single forced pass and resolves per pass.
  const nonForcedPass = Promise.withResolvers<Awaited<ReturnType<typeof fetchClaudeOAuthUsage>>>()
  vi.mocked(fetchClaudeOAuthUsage)
    .mockImplementationOnce(() => nonForcedPass.promise)
    .mockResolvedValueOnce({
      provider: 'claude',
      session: { usedPercent: 25, windowMinutes: 300, resetsAt: null, resetDescription: null },
      weekly: null,
      updatedAt: start + 123_000,
      error: null,
      status: 'ok'
    })
  vi.setSystemTime(start + 122_000)
  const regular = service.fetchInactiveClaudeAccountsOnOpen(false, false)
  const forced1 = service.fetchInactiveClaudeAccountsOnOpen(false, true)
  const forced2 = service.fetchInactiveClaudeAccountsOnOpen(false, true)
  nonForcedPass.resolve({
    provider: 'claude',
    session: { usedPercent: 10, windowMinutes: 300, resetsAt: null, resetDescription: null },
    weekly: null,
    updatedAt: start + 122_500,
    error: null,
    status: 'ok'
  })
  await Promise.all([regular, forced1, forced2])
  expect(fetchClaudeOAuthUsage).toHaveBeenCalledTimes(4)
  expect(
    (await service.getState()).inactiveClaudeAccounts[0]?.rateLimits?.session?.usedPercent
  ).toBe(25)
})

it('keeps independent account witnesses and discards a result when its credential changes in flight', async () => {
  vi.useFakeTimers()
  vi.setSystemTime(start)
  const arrived = Promise.withResolvers<void>()
  const pending = Promise.withResolvers<Awaited<ReturnType<typeof fetchClaudeOAuthUsage>>>()
  const usage = () => ({
    provider: 'claude' as const,
    session: null,
    weekly: {
      usedPercent: 100,
      windowMinutes: 10080,
      resetsAt: start + 5 * 86400000,
      resetDescription: null,
      oauthQuotaExhausted: true
    },
    updatedAt: start,
    status: 'ok' as const,
    error: null
  })
  vi.mocked(fetchClaudeOAuthUsage).mockImplementation(async (_token, _signal, proxy) => {
    if (proxy?.configDir === join(fixture.root, 'alice')) {
      arrived.resolve()
      return pending.promise
    }
    return usage()
  })
  let aliceRevision = 1
  const account = (id: string) => ({
    account: { accountId: id, runtime: 'host' as const, wslDistro: null },
    selectedOnHost: false,
    credentialRevision: id === 'alice' ? aliceRevision : 1
  })
  const resolver = Object.assign(
    (_provider: 'claude' | 'codex', home: string) => {
      const id = home.slice(fixture.root.length + 1)
      return id === 'alice' || id === 'bob' ? account(id) : undefined
    },
    {
      forAccount: (_provider: 'claude' | 'codex', id: string) =>
        id === 'alice' || id === 'bob' ? account(id) : undefined
    }
  )
  const service = new RateLimitService()
  try {
    service.setProviderUsagePolicyResolver(() => 'enabled')
    service.setLiveUsageAccountResolver(resolver)
    service.setInactiveClaudeAccountsResolver(() => [{ id: 'alice' }, { id: 'bob' }])
    const running = service.fetchInactiveClaudeAccountsOnOpen(false, true)
    await arrived.promise
    aliceRevision++
    pending.resolve(usage())
    await running
    const first = (await service.getState()).inactiveClaudeAccounts
    expect(first.find((row) => row.accountId === 'alice')).toBeUndefined()
    expect(first.find((row) => row.accountId === 'bob')?.rateLimits?.weekly?.usedPercent).toBe(100)
    vi.mocked(fetchClaudeOAuthUsage).mockRejectedValue(new OAuthUsageError('429', 429, false))
    vi.setSystemTime(start + 25 * 3600000)
    await service.fetchInactiveClaudeAccountsOnOpen(false, true)
    await service.fetchInactiveClaudeAccountsOnOpen(false, true)
    const second = (await service.getState()).inactiveClaudeAccounts
    expect(second.find((row) => row.accountId === 'bob')?.rateLimits?.weekly?.usedPercent).toBe(100)
    expect(second.find((row) => row.accountId === 'alice')?.rateLimits?.weekly).toBeNull()
  } finally {
    service.stop()
  }
})

it('changes the managed-account witness on sign-out without affecting another account', () => {
  const makeAccount = (id: string) => ({
    id,
    email: `${id}@example.test`,
    managedAuthPath: join(fixture.root, id),
    authMethod: 'subscription-oauth' as const,
    createdAt: 1,
    updatedAt: 1,
    lastAuthenticatedAt: 1
  })
  let settings: GlobalSettings = {
    ...getDefaultSettings('/fixture'),
    claudeManagedAccounts: [makeAccount('alice'), makeAccount('bob')]
  }
  const resolver = providerLiveUsageAccounts(() => settings)
  const alice = resolver.forAccount?.('claude', 'alice')
  const bob = resolver.forAccount?.('claude', 'bob')
  expect(alice?.account.accountId).toBe('alice')
  expect(bob?.account.accountId).toBe('bob')
  settings = {
    ...settings,
    claudeManagedAccounts: [
      { ...settings.claudeManagedAccounts[0]!, signedOutAt: start },
      settings.claudeManagedAccounts[1]!
    ]
  }
  expect(resolver.forAccount?.('claude', 'alice')?.credentialRevision).not.toBe(
    alice?.credentialRevision
  )
  expect(resolver.forAccount?.('claude', 'bob')?.credentialRevision).toBe(bob?.credentialRevision)
})

it('isolates two concurrent switch checks when one credential is replaced', async () => {
  vi.useFakeTimers()
  vi.setSystemTime(start)
  const arrived = { alice: Promise.withResolvers<void>(), bob: Promise.withResolvers<void>() }
  const pending = {
    alice: Promise.withResolvers<Awaited<ReturnType<typeof fetchClaudeOAuthUsage>>>(),
    bob: Promise.withResolvers<Awaited<ReturnType<typeof fetchClaudeOAuthUsage>>>()
  }
  vi.mocked(fetchClaudeOAuthUsage).mockImplementation(async (_token, _signal, proxy) => {
    const id = proxy?.configDir === join(fixture.root, 'alice') ? 'alice' : 'bob'
    arrived[id].resolve()
    return pending[id].promise
  })
  let aliceRevision = 1
  const account = (id: string) => ({
    account: { accountId: id, runtime: 'host' as const, wslDistro: null },
    selectedOnHost: false,
    credentialRevision: id === 'alice' ? aliceRevision : 1
  })
  const resolver = Object.assign(
    (_provider: 'claude' | 'codex', home: string) => {
      const id = home.slice(fixture.root.length + 1)
      return id === 'alice' || id === 'bob' ? account(id) : undefined
    },
    { forAccount: (_provider: 'claude' | 'codex', id: string) => account(id) }
  )
  const service = new RateLimitService()
  try {
    service.setProviderUsagePolicyResolver(() => 'enabled')
    service.setLiveUsageAccountResolver(resolver)
    service.setInactiveClaudeAccountsResolver(() => [{ id: 'alice' }, { id: 'bob' }])
    const alice = service.verifyAccountForSwitch('claude', 'alice')
    const bob = service.verifyAccountForSwitch('claude', 'bob')
    await Promise.all([arrived.alice.promise, arrived.bob.promise])
    aliceRevision++
    const usage = {
      provider: 'claude' as const,
      session: null,
      weekly: null,
      updatedAt: start,
      status: 'ok' as const,
      error: null
    }
    pending.alice.resolve(usage)
    pending.bob.resolve(usage)
    expect((await alice).kind).toBe('unchecked')
    expect((await bob).kind).toBe('ok')
  } finally {
    service.stop()
  }
})

it('drops only the replaced file-backed account while another remains unchanged', async () => {
  vi.useFakeTimers()
  vi.setSystemTime(start)
  const usage = {
    provider: 'claude' as const,
    session: null,
    weekly: {
      usedPercent: 100,
      windowMinutes: 10080,
      resetsAt: start + 5 * 86400000,
      resetDescription: null,
      oauthQuotaExhausted: true
    },
    updatedAt: start,
    status: 'ok' as const,
    error: null
  }
  vi.mocked(fetchClaudeOAuthUsage).mockResolvedValue(usage)
  const account = (id: string) => ({
    account: { accountId: id, runtime: 'host' as const, wslDistro: null },
    selectedOnHost: false,
    credentialRevision: 1
  })
  const resolver = Object.assign(
    (_provider: 'claude' | 'codex', home: string) => account(home.slice(fixture.root.length + 1)),
    { forAccount: (_provider: 'claude' | 'codex', id: string) => account(id) }
  )
  const service = new RateLimitService()
  try {
    service.setProviderUsagePolicyResolver(() => 'enabled')
    service.setLiveUsageAccountResolver(resolver)
    service.setInactiveClaudeAccountsResolver(() => [{ id: 'alice' }, { id: 'bob' }])
    await service.fetchInactiveClaudeAccountsOnOpen(false, true)
    writeFileSync(join(fixture.root, 'alice', '.credentials.json'), '{"synthetic":true}')
    vi.mocked(fetchClaudeOAuthUsage).mockRejectedValue(new OAuthUsageError('429', 429, false))
    vi.setSystemTime(start + 25 * 3600000)
    await service.fetchInactiveClaudeAccountsOnOpen(false, true)
    const rows = (await service.getState()).inactiveClaudeAccounts
    expect(rows.find((row) => row.accountId === 'alice')?.rateLimits?.weekly).toBeNull()
    expect(rows.find((row) => row.accountId === 'bob')?.rateLimits?.weekly?.usedPercent).toBe(100)
  } finally {
    service.stop()
  }
})
