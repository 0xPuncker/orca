import { z } from 'zod'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import type { PluginPanelActionCall } from '../../../shared/plugins/frames/plugin-frame-bridge'
import type { PluginPanelCaller } from '../../../shared/plugins/workers/plugin-panel-bridge-protocol'
import type { PluginHostCaller } from '../runtime/plugin-service-host-call'
import type { PluginHostCallOutcome } from '../../../shared/plugins/frames/plugin-protocol'

const statusSchema = lazyZodSchema(() =>
  z.strictObject({
    model: z.string().min(1).max(128).nullable(),
    provider: z.string().min(1).max(128).nullable(),
    providers: z
      .array(
        z.strictObject({
          name: z.string().min(1).max(128),
          availability: z.enum(['below-limit', 'cooling', 'unknown']),
          resetAt: z.number().finite().nonnegative().nullable()
        })
      )
      .max(50)
  })
)

export function isRouterStatusPanel(pluginKey: string, contributionId: string): boolean {
  return (
    ['0xpuncker.0xrouter', 'local.0xrouter'].includes(pluginKey) &&
    contributionId === '0xrouter-status'
  )
}

export function isRouterStatusCall(action: string, params: unknown): boolean {
  if (typeof params !== 'object' || params === null || Array.isArray(params)) {
    return false
  }
  if (action === 'plugin.request') {
    return z.strictObject({ name: z.literal('0xrouter.statusSnapshot') }).safeParse(params).success
  }
  if (action === 'events.subscribe') {
    return z.strictObject({ event: z.literal('workspace.changed') }).safeParse(params).success
  }
  return false
}

export function validateRouterStatusOutcome(outcome: PluginHostCallOutcome): PluginHostCallOutcome {
  if (!outcome.ok) {
    return outcome
  }
  const result = z.strictObject({ output: statusSchema }).safeParse(outcome.value)
  return result.success
    ? { ok: true, value: result.data }
    : { ok: false, code: 'action_failed', error: 'Invalid router status' }
}

export async function executeRouterStatusCall(
  pluginKey: string,
  contributionId: string,
  action: string,
  params: unknown,
  run: () => Promise<PluginHostCallOutcome>
): Promise<PluginHostCallOutcome> {
  const statusPanel = isRouterStatusPanel(pluginKey, contributionId)
  if (statusPanel && !isRouterStatusCall(action, params)) {
    return { ok: false, code: 'not_permitted', error: 'Method unavailable in router status' }
  }
  const outcome = await run()
  return statusPanel && action === 'plugin.request' ? validateRouterStatusOutcome(outcome) : outcome
}

export function panelHostCaller(
  origin: { desktop?: boolean; callerWebContentsId?: number },
  click: PluginPanelActionCall['click'],
  panel: PluginPanelCaller
): PluginHostCaller {
  return {
    ...(origin.desktop ? { webContentsId: origin.callerWebContentsId } : {}),
    ...(origin.desktop && click ? { click } : {}),
    panel
  }
}
