import {
  claudeFileWitnessOf,
  sameClaudeFileWitness,
  type LiveUsageAccountResolver,
  type LiveUsageAccount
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
  file: ReturnType<typeof claudeFileWitnessOf>
}

const windowWitnesses = new WeakMap<RateLimitWindow, ClaudeQuotaWitness>()

export function rememberClaudeQuotaWindow(
  window: RateLimitWindow | null,
  witness: ClaudeQuotaWitness
): void {
  if (window && witness.file && witness.account.accountId !== null) {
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
    sameClaudeFileWitness(known.file, witness.file) &&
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
    slot: NonNullable<ReturnType<LiveUsageAccountResolver>>,
    source: object
  ): void {
    rememberClaudeQuotaWindow(window, { ...slot, file: claudeFileWitnessOf(source) })
  }

  current(reading: ProviderRateLimits, home: string | null | undefined, source: object): boolean {
    const slot = home ? this.resolve('claude', home) : undefined
    return this.matches(reading, slot, source)
  }

  matches(
    reading: ProviderRateLimits,
    slot: LiveUsageAccount | undefined,
    source: object
  ): boolean {
    if (
      !reading.session?.nativeQuotaExhausted &&
      !reading.session?.oauthQuotaExhausted &&
      !reading.weekly?.nativeQuotaExhausted &&
      !reading.weekly?.oauthQuotaExhausted
    ) {
      return true
    }
    if (
      !slot ||
      slot.account.accountId === null ||
      !isSameUsageSlot(slot.account, reading.usageMetadata?.readingAccount)
    ) {
      return false
    }
    const witness = { ...slot, file: claudeFileWitnessOf(source) }
    return (
      (!reading.session ||
        (!reading.session.nativeQuotaExhausted && !reading.session.oauthQuotaExhausted) ||
        claudeQuotaWindowMatches(reading.session, witness)) &&
      (!reading.weekly ||
        (!reading.weekly.nativeQuotaExhausted && !reading.weekly.oauthQuotaExhausted) ||
        claudeQuotaWindowMatches(reading.weekly, witness))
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
      this.remember(fresh.session, slot, fresh)
      this.remember(fresh.weekly, slot, fresh)
    }
    if (fresh.usageMetadata?.failureKind !== 'rate-limited' || !previous) {
      return previous
    }
    const witness = slot ? { ...slot, file: claudeFileWitnessOf(fresh) } : undefined
    const retain = (window: RateLimitWindow | null): RateLimitWindow | null => {
      if (!window || (!window.nativeQuotaExhausted && !window.oauthQuotaExhausted)) {
        return window
      }
      if (
        witness &&
        witness.account.accountId !== null &&
        isSameUsageSlot(witness.account, fresh.usageMetadata?.attemptedAccount) &&
        claudeQuotaWindowMatches(window, witness)
      ) {
        return window
      }
      if (window.nativeQuotaExhausted) {
        return null
      }
      const { oauthQuotaExhausted: _unverified, ...ordinary } = window
      return ordinary
    }
    const session = retain(previous.session)
    const weekly = retain(previous.weekly)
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
