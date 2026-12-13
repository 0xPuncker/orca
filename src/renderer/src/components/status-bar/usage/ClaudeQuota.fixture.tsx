import { defineFixture } from '../../../component-fixtures/component-fixture'
import type { ProviderRateLimits } from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { ProviderPanel } from './provider-usage-panel'

const now = Date.now()
const reading: ProviderRateLimits = {
  provider: 'claude',
  session: null,
  weekly: null,
  updatedAt: now - 25 * 60 * 60 * 1000,
  status: 'error',
  error: 'Usage request rate limited',
  usageMetadata: { failureKind: 'rate-limited' }
}

const fixture = (limits: ProviderRateLimits) =>
  defineFixture({
    width: 360,
    render: () => (
      <div className="bg-background p-4 text-foreground">
        <ProviderPanel p={limits} />
      </div>
    )
  })

export const before = fixture(reading)
export const after = fixture({
  ...reading,
  weekly: {
    usedPercent: 100,
    windowMinutes: 10080,
    resetsAt: now + 4 * 24 * 60 * 60 * 1000,
    resetDescription: null
  }
})
