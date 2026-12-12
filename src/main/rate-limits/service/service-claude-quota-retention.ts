import type {
  LiveUsageAccountResolver,
  LiveUsageAccount
} from '../../providers/accounts/provider-live-usage-accounts'
import { isSameUsageSlot } from '../../../shared/agent-usage/rate-limits/account-usage-observations'
import type {
  ProviderRateLimits,
  RateLimitWindow,
  UsageReadingAccount
} from '../../../shared/agent-usage/rate-limits/rate-limit-types'

export function retainClaudeQuotaOnRateLimit(
  fresh: ProviderRateLimits,
  previous: ProviderRateLimits
): ProviderRateLimits | null {
  if (
    fresh.provider !== 'claude' ||
    previous.provider !== 'claude' ||
    fresh.usageMetadata?.failureKind !== 'rate-limited' ||
    previous.usageMetadata?.readingAccount?.accountId == null ||
    !isSameUsageSlot(previous.usageMetadata?.readingAccount, fresh.usageMetadata?.attemptedAccount)
  ) {
    return null
  }
  const exhausted = (window: RateLimitWindow | null): RateLimitWindow | null =>
    window?.resetsAt !== null &&
    window?.resetsAt !== undefined &&
    window.usedPercent === 100 &&
    (window.nativeQuotaExhausted || window.oauthQuotaExhausted)
      ? window
      : null
  return {
    ...fresh,
    updatedAt: previous.updatedAt,
    session: exhausted(previous.session),
    weekly: exhausted(previous.weekly)
  }
}

type ClaudeQuotaWitness = {
  account: UsageReadingAccount
  credentialRevision: string | number
}

const windowWitnesses = new WeakMap<RateLimitWindow, ClaudeQuotaWitness>()

export function rememberClaudeQuotaWindow(
  window: RateLimitWindow | null,
  witness: ClaudeQuotaWitness
): void {
  if (window && witness.account.accountId !== null) {
    windowWitnesses.set(window, witness)
  }
}

export function claudeQuotaWindowMatches(
  window: RateLimitWindow | null,
  witness: ClaudeQuotaWitness
): boolean {
  const known = window && windowWitnesses.get(window)
  return (
    !!known &&
    known.credentialRevision === witness.credentialRevision &&
    isSameUsageSlot(known.account, witness.account)
  )
}

export class ClaudeQuotaContinuity {
  resolve: LiveUsageAccountResolver = () => undefined
  private fetchWitness: ReturnType<LiveUsageAccountResolver>

  capture(home: string | null): void {
    this.fetchWitness = home ? this.resolve('claude', home) : undefined
  }

  remember(
    window: RateLimitWindow | null,
    slot: NonNullable<ReturnType<LiveUsageAccountResolver>>
  ): void {
    rememberClaudeQuotaWindow(window, slot)
  }

  current(reading: ProviderRateLimits, home: string | null | undefined): boolean {
    const slot = home ? this.resolve('claude', home) : undefined
    return this.matches(reading, slot)
  }

  matches(reading: ProviderRateLimits, slot: LiveUsageAccount | undefined): boolean {
    return (
      !!slot &&
      slot.account.accountId !== null &&
      Boolean(reading.session || reading.weekly) &&
      isSameUsageSlot(slot.account, reading.usageMetadata?.readingAccount) &&
      (!reading.session || claudeQuotaWindowMatches(reading.session, slot)) &&
      (!reading.weekly || claudeQuotaWindowMatches(reading.weekly, slot))
    )
  }

  prepare(
    fresh: ProviderRateLimits,
    previous: ProviderRateLimits | null,
    home: string | null | undefined
  ): ProviderRateLimits | null {
    const slot = home ? this.resolve('claude', home) : undefined
    return this.prepareSlot(fresh, previous, slot, this.fetchWitness)
  }

  prepareSlot(
    fresh: ProviderRateLimits,
    previous: ProviderRateLimits | null,
    slot: LiveUsageAccount | undefined,
    fetchWitness: LiveUsageAccount | undefined
  ): ProviderRateLimits | null {
    if (
      fresh.status === 'ok' &&
      slot &&
      fetchWitness &&
      slot.credentialRevision === fetchWitness.credentialRevision &&
      isSameUsageSlot(slot.account, fetchWitness.account) &&
      isSameUsageSlot(slot.account, fresh.usageMetadata?.readingAccount)
    ) {
      this.remember(fresh.session, slot)
      this.remember(fresh.weekly, slot)
    }
    if (fresh.usageMetadata?.failureKind !== 'rate-limited' || !previous) {
      return previous
    }
    if (
      !slot ||
      slot.account.accountId === null ||
      !isSameUsageSlot(slot.account, fresh.usageMetadata?.attemptedAccount)
    ) {
      return null
    }
    const session = claudeQuotaWindowMatches(previous.session, slot) ? previous.session : null
    const weekly = claudeQuotaWindowMatches(previous.weekly, slot) ? previous.weekly : null
    if ((session || weekly) && session === previous.session && weekly === previous.weekly) {
      return previous
    }
    return {
      ...fresh,
      updatedAt: previous.updatedAt,
      usageMetadata: previous.usageMetadata,
      session,
      weekly
    }
  }
}
