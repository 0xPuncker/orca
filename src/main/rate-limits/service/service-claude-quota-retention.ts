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
  const exhausted = (window: RateLimitWindow | null): RateLimitWindow | null =>
    window?.nativeQuotaExhausted && window.resetsAt !== null ? window : null
  return {
    ...fresh,
    updatedAt: previous.updatedAt,
    session: exhausted(previous.session),
    weekly: exhausted(previous.weekly)
  }
}
