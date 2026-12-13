import {
  readClaudeFileWitness,
  rememberClaudeFileWitness,
  sameClaudeFileWitness
} from '../../../providers/accounts/provider-live-usage-accounts'
import { bindClaudeQuotaCut } from '../../../native-chat/agent-session-wire/observations/structured-agent-session-claude-quota'
import type { ClaudeStreamJsonConnectionHandlers } from '../../claude-stream-json-connection'
import type { StructuredAgentSessionAcquireInput } from '../../../native-chat/agent-session-wire/providers/structured-agent-session-adapter'
import type {
  ClaudeStatusLineRateLimits,
  ClaudeStatusLineWindow
} from '../../../../shared/agent-usage/rate-limits/claude-statusline-rate-limits'
import { CLAUDE_AUTH_ENV_VARS } from '../../../claude-accounts/runtime-auth/environment'
import { claudeRecord } from '../journal/claude-structured-item-translation'
import type { ClaudeStructuredLaunch } from '../launch/claude-structured-launch-resolution'
import type { ClaudeStructuredSessionAdapterDeps } from '../claude-structured-session-state'
import { isRootClaudeFrame } from '../turns/claude-turn-opening'
import {
  claudeForeignFrameRefusesStartup,
  type createClaudeInitProof,
  readClaudeFrameString
} from '../startup/claude-structured-init-proof'

/** Billing that bypasses Claude's account subscription windows. */
export const CLAUDE_NON_SUBSCRIPTION_ENV = [
  ...CLAUDE_AUTH_ENV_VARS,
  'ANTHROPIC_BASE_URL',
  'CLAUDE_CODE_USE_BEDROCK',
  'CLAUDE_CODE_USE_VERTEX'
] as const

/** The stream uses fractional utilization, unlike the status line's percentage. */
export function readClaudeRateLimitEventWindows(message: Record<string, unknown>): {
  fiveHour: ClaudeStatusLineWindow | null
  sevenDay: ClaudeStatusLineWindow | null
} | null {
  const info = claudeRecord(message.rate_limit_info)
  if (!info) {
    return null
  }
  const unified = claudeRecord(info.unifiedWindows)
  const window = (name: 'five_hour' | 'seven_day'): ClaudeStatusLineWindow | null => {
    const raw = claudeRecord(unified?.[name])
    const candidate =
      typeof raw?.utilization === 'number' && Number.isFinite(raw.utilization)
        ? raw
        : info.rateLimitType === name
          ? info
          : null
    const resetsAt = info.resetsAt
    const exhausted =
      info.rateLimitType === name &&
      info.status === 'rejected' &&
      info.overageStatus !== 'allowed' &&
      info.overageStatus !== 'allowed_warning' &&
      info.isUsingOverage !== true &&
      info.overageInUse !== true &&
      typeof resetsAt === 'number' &&
      Number.isFinite(resetsAt) &&
      resetsAt * 1000 > Date.now()
    const explicit =
      typeof candidate?.utilization === 'number' &&
      Number.isFinite(candidate.utilization) &&
      candidate.utilization >= 0
    const inferred = exhausted && candidate?.utilization === undefined
    const utilization = explicit ? candidate.utilization : inferred ? 1 : undefined
    if (typeof utilization !== 'number' || !Number.isFinite(utilization) || utilization < 0) {
      return null
    }
    const windowReset = candidate?.resetsAt ?? (info.rateLimitType === name ? resetsAt : undefined)
    return {
      ...(inferred ? { nativeQuotaExhausted: true } : {}),
      used_percentage: Math.round(utilization * 10_000) / 100,
      ...(typeof windowReset === 'number' && Number.isFinite(windowReset) && windowReset > 0
        ? { resets_at: windowReset }
        : {})
    }
  }
  const fiveHour = window('five_hour')
  const sevenDay = window('seven_day')
  return fiveHour || sevenDay ? { fiveHour, sevenDay } : null
}

export function acceptsClaudeAcquisitionMessage(
  message: Record<string, unknown>,
  launch: ClaudeStructuredLaunch | null,
  initProof: ReturnType<typeof createClaudeInitProof>
): boolean {
  if (readClaudeFrameString(message, 'session_id') === launch?.providerSessionId) {
    return true
  }
  if (launch && claudeForeignFrameRefusesStartup(message, launch)) {
    initProof.refuse()
  }
  return false
}

export async function guardClaudeQuotaReport(
  home: string,
  report: (event: ClaudeStatusLineRateLimits) => void
) {
  const initialWitness = await readClaudeFileWitness(home)
  let active = true
  return {
    revoke: () => {
      active = false
    },
    send: async (event: ClaudeStatusLineRateLimits): Promise<void> => {
      const current = await readClaudeFileWitness(home)
      if (!active) {
        return
      }
      if (sameClaudeFileWitness(initialWitness, current)) {
        rememberClaudeFileWitness(event, initialWitness)
        report(event)
        return
      }
      const fiveHour = event.fiveHour?.nativeQuotaExhausted ? null : event.fiveHour
      const sevenDay = event.sevenDay?.nativeQuotaExhausted ? null : event.sevenDay
      if (fiveHour || sevenDay) {
        report({ ...event, fiveHour, sevenDay })
      }
    }
  }
}

export async function withClaudeAcquisitionUsage<T extends ClaudeStructuredLaunch>(
  input: StructuredAgentSessionAcquireInput,
  bind: ClaudeStructuredSessionAdapterDeps['bindAccountRateLimits'],
  launch: T
): Promise<
  T & { reportUsage?: (message: Record<string, unknown>) => void; revokeQuotaCut?: () => void }
> {
  if (
    !bind ||
    input.launch?.location.executionHostId !== 'local' ||
    input.launch.location.wslDistro !== null ||
    launch.configuredProgram ||
    CLAUDE_NON_SUBSCRIPTION_ENV.some((name) => launch.env?.[name]?.trim())
  ) {
    return launch
  }
  const recipe = launch.accountRecipe
  if (!recipe) {
    return launch
  }
  const report = bind(recipe.home, recipe.route === 'managed' ? recipe.accountId : null)
  if (!report) {
    return launch
  }
  const guarded = await guardClaudeQuotaReport(recipe.home, report)
  const guardedReport: typeof report = (event) => {
    void guarded.send(event)
  }
  const unbindQuotaCut = bindClaudeQuotaCut(
    input.identity.sessionId,
    input.fence,
    recipe.home,
    guardedReport
  )
  const revokeQuotaCut = () => {
    guarded.revoke()
    unbindQuotaCut()
  }
  return {
    ...launch,
    revokeQuotaCut,
    reportUsage(message) {
      if (message.type === 'rate_limit_event' && isRootClaudeFrame(message)) {
        const windows = readClaudeRateLimitEventWindows(message)
        if (windows) {
          guardedReport({
            ...windows,
            configDir: recipe.home,
            paneKey: input.identity.sessionId,
            sessionId: launch.providerSessionId
          })
        }
      }
    }
  }
}

export function withoutKeptClaudeUsage<
  T extends Pick<ClaudeStreamJsonConnectionHandlers, 'onReattach'>
>(handlers: T, launch: Awaited<ReturnType<typeof withClaudeAcquisitionUsage>> | null): T {
  return {
    ...handlers,
    onReattach() {
      // Replay has no proof that the kept process used this launch's credentials.
      delete launch?.reportUsage
      launch?.revokeQuotaCut?.()
      return handlers.onReattach?.()
    }
  }
}
