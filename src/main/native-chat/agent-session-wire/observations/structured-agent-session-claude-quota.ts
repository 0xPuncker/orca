import type { ClaudeStatusLineRateLimits } from '../../../../shared/agent-usage/rate-limits/claude-statusline-rate-limits'
import type { HostUsageLimitCut } from '../recovery/structured-agent-session-usage-limit-chain'

type Binding = {
  fence: number
  startedAt: number
  home: string
  report: (event: ClaudeStatusLineRateLimits) => void
  reported: Set<string>
}

const bindings = new Map<string, Binding>()

export function bindClaudeQuotaCut(
  sessionId: string,
  fence: number,
  home: string,
  report: Binding['report']
): () => void {
  const binding: Binding = { fence, home, report, startedAt: Date.now(), reported: new Set() }
  bindings.set(sessionId, binding)
  return () => {
    if (bindings.get(sessionId) === binding) {
      bindings.delete(sessionId)
    }
  }
}

export function forgetClaudeQuotaCut(sessionId: string): void {
  bindings.delete(sessionId)
}

export function reportClaudeQuotaCut(
  sessionId: string,
  cut: HostUsageLimitCut | null,
  now: number
): void {
  const binding = bindings.get(sessionId)
  if (
    !binding ||
    !cut ||
    cut.fence !== binding.fence ||
    cut.evidence !== 'claude-cli-named' ||
    (cut.window !== 'session' && cut.window !== 'weekly') ||
    cut.turnEndedAt === undefined ||
    !Number.isFinite(cut.turnEndedAt) ||
    cut.turnEndedAt < binding.startedAt ||
    cut.turnEndedAt > now ||
    cut.resetsAt === undefined ||
    !Number.isFinite(cut.resetsAt) ||
    cut.resetsAt <= now ||
    binding.reported.has(cut.turnItemId)
  ) {
    return
  }
  const window = { used_percentage: 100, resets_at: cut.resetsAt, nativeQuotaExhausted: true }
  binding.reported.add(cut.turnItemId)
  binding.report({
    configDir: binding.home,
    paneKey: sessionId,
    observedAt: cut.turnEndedAt,
    fiveHour: cut.window === 'session' ? window : null,
    sevenDay: cut.window === 'weekly' ? window : null
  })
}
