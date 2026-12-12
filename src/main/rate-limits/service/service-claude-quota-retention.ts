import { isSameUsageSlot } from '../../../shared/agent-usage/rate-limits/account-usage-observations'
import type {
  ProviderRateLimits,
  RateLimitWindow
} from '../../../shared/agent-usage/rate-limits/rate-limit-types'

export function retainClaudeQuotaOnRateLimit(
  fresh: ProviderRateLimits,
  previous: ProviderRateLimits
): ProviderRateLimits | null {
  if (
    fresh.provider !== 'claude' ||
    previous.provider !== 'claude' ||
    fresh.usageMetadata?.failureKind !== 'rate-limited' ||
    !isSameUsageSlot(previous.usageMetadata?.readingAccount, fresh.usageMetadata?.attemptedAccount)
  ) {
    return null
  }
  const oauth =
    (previous.usageMetadata?.lastSuccessfulSource ?? previous.usageMetadata?.source) === 'oauth'
  const exhausted = (window: RateLimitWindow | null): RateLimitWindow | null =>
    window?.resetsAt !== null &&
    window?.resetsAt !== undefined &&
    (window.nativeQuotaExhausted ||
      window.oauthQuotaExhausted ||
      (oauth && window.usedPercent === 100))
      ? window
      : null
  return {
    ...fresh,
    updatedAt: previous.updatedAt,
    session: exhausted(previous.session),
    weekly: exhausted(previous.weekly)
  }
}
