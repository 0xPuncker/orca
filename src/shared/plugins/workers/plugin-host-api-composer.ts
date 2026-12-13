import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { pluginComposerSelectionPatchSchema } from '../contributions/plugin-composer-selection'
import { PLUGIN_HOST_ID_MAX_LENGTH } from './plugin-host-api-workspace-methods'
import { spec, WORKER_ONLY } from './plugin-host-method-spec'

const workspaceIdParam = lazyZodSchema(() =>
  z.string().min(1).max(PLUGIN_HOST_ID_MAX_LENGTH).nullable().optional()
)

const composerSetSelectionParams = lazyZodSchema(() =>
  z.strictObject({
    /** Target workspace id (as `workspace.list` or `agent.launch.before` reports it); omit or pass null for the plugin's default fallback across workspaces. */
    workspaceId: workspaceIdParam,
    ...pluginComposerSelectionPatchSchema.shape
  })
)

const composerClearSelectionParams = lazyZodSchema(() =>
  z
    .strictObject({
      /** Workspace id to clear; pass null to clear the default fallback; omit to clear every selection this plugin published. */
      workspaceId: workspaceIdParam
    })
    .optional()
)

const composerRefreshParams = lazyZodSchema(() =>
  z
    .strictObject({
      /** Optional workspace id hint; open composers re-run `composer.selection.resolve`. */
      workspaceId: workspaceIdParam
    })
    .optional()
)

const okResult = lazyZodSchema(() => z.object({ ok: z.literal(true) }))

/** Worker-only chat-composer selection methods; spread into PLUGIN_WORKER_ACTIONS_API. */
export const PLUGIN_COMPOSER_API = {
  'composer.setSelection': spec({
    summary:
      'Publishes the suggested chat-composer agent, model, effort and allowed-agent list for one workspace (or a global default when `workspaceId` is omitted or null). Desktop app only; cleared automatically when the plugin is disabled, removed or restarted.',
    since: 11,
    scope: 'any-workspace',
    capability: 'composer:write',
    mutation: true,
    surfaces: WORKER_ONLY,
    params: composerSetSelectionParams,
    result: okResult
  }),
  'composer.clearSelection': spec({
    summary:
      'Clears a previously published composer selection for one workspace, the global default (`workspaceId: null`), or all workspaces (when `workspaceId` is omitted).',
    since: 11,
    scope: 'any-workspace',
    capability: 'composer:write',
    mutation: true,
    surfaces: WORKER_ONLY,
    params: composerClearSelectionParams,
    result: okResult
  }),
  'composer.refresh': spec({
    summary:
      'Signals open chat composers to re-evaluate `composer.selection.resolve` (for example after a policy file reloads or a provider cools down or recovers).',
    since: 11,
    scope: 'desktop',
    capability: 'composer:write',
    mutation: false,
    surfaces: WORKER_ONLY,
    params: composerRefreshParams,
    result: okResult
  })
}
