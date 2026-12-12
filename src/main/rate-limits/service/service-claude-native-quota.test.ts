import { afterEach, expect, it, vi } from 'vitest'
import { RateLimitService } from './rate-limit-service'
import { readClaudeRateLimitEventWindows } from '../../claude/structured/lifecycle/claude-structured-acquisition-message'
import type { ProviderRateLimits } from '../../../shared/agent-usage/rate-limits/rate-limit-types'

class TestService extends RateLimitService {
  setupWitness(revision: () => number): void {
    this.setLiveUsageAccountResolver(() => ({
      account,
      selectedOnHost: true,
      credentialRevision: revision()
    }))
    this.lastClaudeAuthSnapshot = {
      configDir: '/fixture',
      home: '/fixture',
      provenance: 'profile:alice',
      readingAccount: account
    }
    this.claudeQuota.capture('/fixture')
  }

  verified(reading: ProviderRateLimits): ProviderRateLimits {
    return this.applyStalePolicy(reading, null)
  }

  merge(fresh: ProviderRateLimits, previous: ProviderRateLimits): ProviderRateLimits {
    return this.applyStalePolicy(fresh, previous)
  }
}

const now = Date.parse('2026-06-02T12:00:00Z')
const account = { accountId: 'alice', runtime: 'host' as const, wslDistro: null }
const failure = (): ProviderRateLimits => ({
  provider: 'claude',
  session: null,
  weekly: null,
  updatedAt: now,
  status: 'error',
  error: '429',
  usageMetadata: { failureKind: 'rate-limited', attemptedAccount: account }
})
const previous = (): ProviderRateLimits => ({
  provider: 'claude',
  session: { usedPercent: 30, windowMinutes: 300, resetsAt: now + 3600000, resetDescription: null },
  weekly: {
    usedPercent: 100,
    windowMinutes: 10080,
    resetsAt: now + 86400000,
    resetDescription: null,
    nativeQuotaExhausted: true
  },
  updatedAt: now - 25 * 3600000,
  status: 'ok',
  error: null,
  usageMetadata: { readingAccount: account }
})

afterEach(() => vi.useRealTimers())

it('retains only the known exhausted window for the same account until reset', () => {
  vi.useFakeTimers()
  vi.setSystemTime(now)
  const service = new TestService()
  try {
    let revision = 1
    service.setupWitness(() => revision)
    const first = service.verified(previous())
    const result = service.merge(failure(), first)
    expect(result.session).toBeNull()
    expect(result.weekly?.usedPercent).toBe(100)
    expect(result.weekly?.resetsAt).toBe(now + 86400000)
    expect(
      service.merge(
        {
          ...failure(),
          usageMetadata: {
            failureKind: 'rate-limited',
            attemptedAccount: { ...account, accountId: 'bob' }
          }
        },
        previous()
      ).weekly
    ).toBeNull()
    expect(
      service.merge({ ...failure(), usageMetadata: { failureKind: 'rate-limited' } }, previous())
        .weekly
    ).toBeNull()
    expect(
      service.merge(
        {
          ...failure(),
          status: 'ok',
          weekly: {
            usedPercent: 5,
            windowMinutes: 10080,
            resetsAt: now + 604800000,
            resetDescription: null
          }
        },
        previous()
      ).weekly?.usedPercent
    ).toBe(5)
    const noEvidence = previous()
    noEvidence.weekly = { ...noEvidence.weekly!, nativeQuotaExhausted: false }
    expect(service.merge(failure(), noEvidence).weekly).toBeNull()
    const oauth = {
      ...noEvidence,
      weekly: { ...noEvidence.weekly!, oauthQuotaExhausted: true },
      usageMetadata: { readingAccount: account, source: 'oauth' as const }
    }
    expect(
      service.merge(
        failure(),
        service.verified({ ...oauth, weekly: { ...oauth.weekly, oauthQuotaExhausted: false } })
      ).weekly
    ).toBeNull()
    const once = service.merge(failure(), service.verified(oauth))
    expect(once.weekly?.usedPercent).toBe(100)
    const carried = {
      ...noEvidence,
      weekly: { ...noEvidence.weekly!, oauthQuotaExhausted: true },
      usageMetadata: { readingAccount: account, source: 'live-session' as const }
    }
    expect(service.merge(failure(), service.verified(carried)).weekly?.usedPercent).toBe(100)
    const twice = service.merge(failure(), once)
    expect(twice.weekly?.usedPercent).toBe(100)
    expect(twice.usageMetadata?.readingAccount).toEqual(account)
    const roundedPartial = { ...oauth, weekly: { ...oauth.weekly!, usedPercent: 99.999 } }
    expect(service.merge(failure(), service.verified(roundedPartial)).weekly).toBeNull()
    revision++
    expect(service.merge(failure(), twice).weekly).toBeNull()
    revision--
    vi.setSystemTime(now + 86400000)
    expect(service.merge(failure(), twice).weekly).toBeNull()
  } finally {
    service.stop()
  }
})

it('reports only a named rejected quota with a future reset as exhausted', () => {
  vi.useFakeTimers()
  vi.setSystemTime(now)
  const read = (info: object) =>
    readClaudeRateLimitEventWindows({ type: 'rate_limit_event', rate_limit_info: info })
  expect(
    read({ status: 'rejected', rateLimitType: 'seven_day', resetsAt: (now + 86400000) / 1000 })
      ?.sevenDay
  ).toEqual({
    used_percentage: 100,
    resets_at: (now + 86400000) / 1000,
    nativeQuotaExhausted: true
  })
  expect(read({ status: 'rejected', resetsAt: (now + 86400000) / 1000 })).toBeNull()
  expect(read({ status: 'rejected', rateLimitType: 'seven_day' })).toBeNull()
  expect(read({ status: 'rejected', rateLimitType: 'seven_day', resetsAt: now / 1000 })).toBeNull()
  expect(
    read({
      status: 'rejected',
      rateLimitType: 'seven_day',
      resetsAt: (now + 86400000) / 1000,
      overageStatus: 'allowed'
    })
  ).toBeNull()
})

it('routes native quota to its launch account and rejects a replaced credential', async () => {
  vi.useFakeTimers()
  vi.setSystemTime(now)
  const service = new TestService()
  try {
    let revision = 1
    let selectedAccount = 'alice'
    service.setAccountUsageDeltasEnabled(() => true)
    service.setProviderUsagePolicyResolver(() => 'enabled')
    service.setLiveUsageAccountResolver(() => ({
      account: { ...account, accountId: selectedAccount },
      credentialRevision: revision,
      selectedOnHost: true
    }))
    const report = service.bindClaudeRateLimits('/fixture', 'alice')
    const send = (reset: number) => {
      const windows = readClaudeRateLimitEventWindows({
        type: 'rate_limit_event',
        rate_limit_info: { status: 'rejected', rateLimitType: 'seven_day', resetsAt: reset / 1000 }
      })
      if (windows) {
        report?.({ ...windows, configDir: '/fixture' })
      }
    }
    send(now + 86400000)
    const reading = (await service.getState()).claude!
    expect(reading.weekly).toMatchObject({
      usedPercent: 100,
      resetsAt: now + 86400000,
      nativeQuotaExhausted: true
    })
    expect(reading.usageMetadata?.readingAccount).toEqual(account)
    revision++
    send(now + 172800000)
    expect((await service.getState()).claude?.weekly?.resetsAt).toBe(now + 86400000)
    selectedAccount = 'bob'
    send(now + 172800000)
    expect((await service.getState()).claude?.usageMetadata?.readingAccount).toEqual(account)
  } finally {
    service.stop()
  }
})

it('rejects late cuts after a newer reading or replaced launch credentials', async () => {
  vi.useFakeTimers()
  vi.setSystemTime(now - 10000)
  const service = new TestService()
  try {
    let revision = 1
    service.setProviderUsagePolicyResolver(() => 'enabled')
    service.setLiveUsageAccountResolver(() => ({
      account,
      credentialRevision: revision,
      selectedOnHost: true
    }))
    const report = service.bindClaudeRateLimits('/fixture', 'alice')
    if (!report) {
      throw new Error('Expected bound report')
    }
    const { bindClaudeQuotaCut, reportClaudeQuotaCut } =
      await import('../../native-chat/agent-session-wire/observations/structured-agent-session-claude-quota')
    const release = bindClaudeQuotaCut('late', 1, '/fixture', report)
    vi.setSystemTime(now)
    report({
      configDir: '/fixture',
      fiveHour: null,
      sevenDay: { used_percentage: 12, resets_at: (now + 86400000) / 1000 }
    })
    reportClaudeQuotaCut(
      'late',
      {
        turnItemId: 'old',
        chain: 0,
        fence: 1,
        window: 'weekly',
        evidence: 'claude-cli-named',
        resetsAt: now + 86400000,
        turnEndedAt: now - 1000
      },
      now
    )
    expect((await service.getState()).claude?.weekly?.usedPercent).toBe(12)
    revision++
    vi.setSystemTime(now + 1000)
    reportClaudeQuotaCut(
      'late',
      {
        turnItemId: 'new',
        chain: 0,
        fence: 1,
        window: 'weekly',
        evidence: 'claude-cli-named',
        resetsAt: now + 86400000,
        turnEndedAt: now + 500
      },
      now + 1000
    )
    expect((await service.getState()).claude?.weekly?.usedPercent).toBe(12)
    release()
  } finally {
    service.stop()
    vi.useRealTimers()
  }
})

it('does not infer or retain system-default exhaustion without a credential witness', () => {
  const service = new TestService()
  try {
    const system = { accountId: null, runtime: 'host' as const, wslDistro: null }
    service.setLiveUsageAccountResolver(() => ({
      account: system,
      credentialRevision: 0,
      selectedOnHost: true
    }))
    expect(service.bindClaudeRateLimits('/fixture', null)).toBeUndefined()
    const old = previous()
    old.usageMetadata = { source: 'oauth', readingAccount: system }
    expect(
      service.merge(
        { ...failure(), usageMetadata: { failureKind: 'rate-limited', attemptedAccount: system } },
        old
      ).weekly
    ).toBeNull()
  } finally {
    service.stop()
  }
})
