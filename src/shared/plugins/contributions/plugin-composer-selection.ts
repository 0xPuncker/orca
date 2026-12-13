import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { PLUGIN_HOST_ID_MAX_LENGTH } from '../workers/plugin-host-api-workspace-methods'

/** main -> renderer: a new PluginComposerSelectionSnapshot after push, clear, refresh, or plugin lifecycle change. */
export const PLUGIN_COMPOSER_SELECTION_CHANGED_CHANNEL = 'plugins:composerSelectionChanged'

/** Key used when a plugin publishes a default/global selection not scoped to one workspace. */
export const PLUGIN_COMPOSER_DEFAULT_KEY = '*'

export const PLUGIN_COMPOSER_AGENT_MAX_LENGTH = 64
export const PLUGIN_COMPOSER_MODEL_MAX_LENGTH = 256
export const PLUGIN_COMPOSER_EFFORT_MAX_LENGTH = 64
export const PLUGIN_COMPOSER_ALLOW_LIMIT = 32
export const PLUGIN_COMPOSER_REASON_MAX_LENGTH = 500

export const pluginComposerSelectionModeSchema = lazyZodSchema(() => z.enum(['observe', 'enforce']))

export type PluginComposerSelectionMode = z.infer<typeof pluginComposerSelectionModeSchema>

export const pluginComposerSelectionPatchSchema = lazyZodSchema(() =>
  z.strictObject({
    /** Preferred agent id for the composer (e.g. `claude`, `codex`); null clears the suggestion. */
    agent: z.string().min(1).max(PLUGIN_COMPOSER_AGENT_MAX_LENGTH).nullable().optional(),
    /** Preferred model id for that agent; null clears the suggestion. */
    model: z.string().min(1).max(PLUGIN_COMPOSER_MODEL_MAX_LENGTH).nullable().optional(),
    /** Preferred effort level (e.g. `low`, `medium`, `high`, `max`, `default`); null clears. */
    effort: z.string().min(1).max(PLUGIN_COMPOSER_EFFORT_MAX_LENGTH).nullable().optional(),
    /** Agents allowed in this workspace; in `enforce` mode, agents outside this list are disabled. */
    allow: z
      .array(z.string().min(1).max(PLUGIN_COMPOSER_AGENT_MAX_LENGTH))
      .max(PLUGIN_COMPOSER_ALLOW_LIMIT)
      .optional(),
    /** `observe` (default) suggests the selection; `enforce` also locks out agents outside `allow`. */
    mode: pluginComposerSelectionModeSchema.optional(),
    /** Short human-readable reason (shown on disabled agents or tooltips). */
    reason: z.string().min(1).max(PLUGIN_COMPOSER_REASON_MAX_LENGTH).optional()
  })
)

export type PluginComposerSelectionPatch = z.output<typeof pluginComposerSelectionPatchSchema>

/** Resolved composer selection coming from one or more approved plugins. */
export type PluginComposerSelection = {
  /** Last plugin that contributed to this selection (when known). */
  pluginKey?: string
  agent?: string | null
  model?: string | null
  effort?: string | null
  allow?: readonly string[]
  mode?: PluginComposerSelectionMode
  reason?: string
}

/** Pushed selections by pluginKey -> workspaceKey (`workspaceId` or `'*'`). */
export type PluginComposerSelectionMap = Readonly<
  Record<string, Readonly<Record<string, PluginComposerSelection>>>
>

export type PluginComposerSelectionSnapshot = {
  /** Monotonic counter bumped on every push, clear, refresh, or plugin prune. */
  version: number
  /** Selections pushed via `composer.setSelection`, pruned whenever a plugin is disabled/removed. */
  selections: PluginComposerSelectionMap
  /** True when at least one approved plugin registers the `composer.selection.resolve` hook. */
  hasResolverHook: boolean
  /** Changes only when the approved resolver participants change. */
  resolverGeneration?: number
}

export const EMPTY_PLUGIN_COMPOSER_SELECTION_SNAPSHOT: PluginComposerSelectionSnapshot = {
  version: 0,
  selections: {},
  hasResolverHook: false
}

export const pluginComposerSelectionResolveRequestSchema = lazyZodSchema(() =>
  z.strictObject({
    workspaceId: z.string().min(1).max(PLUGIN_HOST_ID_MAX_LENGTH).nullable(),
    workspaceIdentityKey: z.string().min(1).max(PLUGIN_HOST_ID_MAX_LENGTH).nullable().optional(),
    hostId: z.string().min(1).max(PLUGIN_HOST_ID_MAX_LENGTH).nullable().optional(),
    path: z
      .string()
      .min(1)
      .max(32 * 1024)
      .nullable()
      .optional()
  })
)

export type PluginComposerSelectionResolveRequest = z.output<
  typeof pluginComposerSelectionResolveRequestSchema
>

export function isNonEmptyComposerSelection(
  selection: PluginComposerSelection | null | undefined
): selection is PluginComposerSelection {
  if (!selection) {
    return false
  }
  return (
    Boolean(selection.agent) ||
    Boolean(selection.model) ||
    Boolean(selection.effort) ||
    (Array.isArray(selection.allow) && selection.allow.length > 0) ||
    selection.mode !== undefined
  )
}

/** Merges `patch` over `base`. Explicit `null` clears that field; `undefined` preserves `base`. */
export function mergePluginComposerSelection(
  base: PluginComposerSelection | null,
  patch: PluginComposerSelection | null | undefined
): PluginComposerSelection | null {
  if (!patch) {
    return base
  }
  const next: PluginComposerSelection = { ...base }
  if (patch.pluginKey !== undefined) {
    next.pluginKey = patch.pluginKey
  }
  if (patch.agent !== undefined) {
    next.agent = patch.agent
  }
  if (patch.model !== undefined) {
    next.model = patch.model
  }
  if (patch.effort !== undefined) {
    next.effort = patch.effort
  }
  if (patch.allow !== undefined) {
    next.allow = [...patch.allow]
  }
  if (patch.mode !== undefined) {
    next.mode = patch.mode
  }
  if (patch.reason !== undefined) {
    next.reason = patch.reason
  }
  return isNonEmptyComposerSelection(next) ? next : null
}

/** Candidate lookup keys for a workspace (raw id, `identity:<key>`, and explicit identity key). */
export function workspaceComposerLookupKeys(target: {
  workspaceId?: string | null
  workspaceIdentityKey?: string | null
}): string[] {
  const keys: string[] = []
  const add = (value: string | null | undefined): void => {
    if (value && !keys.includes(value)) {
      keys.push(value)
    }
  }
  add(target.workspaceId)
  if (target.workspaceIdentityKey) {
    add(
      target.workspaceIdentityKey.startsWith('identity:')
        ? target.workspaceIdentityKey
        : `identity:${target.workspaceIdentityKey}`
    )
    add(target.workspaceIdentityKey)
  }
  return keys
}

/** Resolves pushed selections deterministically across plugins for a workspace (exact id beats `'*'`). */
export function resolvePushedComposerSelection(
  selections: PluginComposerSelectionMap,
  target: {
    workspaceId?: string | null
    workspaceIdentityKey?: string | null
  }
): PluginComposerSelection | null {
  const lookupKeys = workspaceComposerLookupKeys(target)
  const pluginKeys = Object.keys(selections).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
  let resolved: PluginComposerSelection | null = null
  for (const pluginKey of pluginKeys) {
    const byWorkspace = selections[pluginKey]
    if (!byWorkspace) {
      continue
    }
    const fallback = byWorkspace[PLUGIN_COMPOSER_DEFAULT_KEY]
    let matched: PluginComposerSelection | undefined
    for (const key of lookupKeys) {
      if (byWorkspace[key]) {
        matched = byWorkspace[key]
        break
      }
    }
    if (fallback) {
      resolved = mergePluginComposerSelection(resolved, { ...fallback, pluginKey })
    }
    if (matched) {
      resolved = mergePluginComposerSelection(resolved, { ...matched, pluginKey })
    }
  }
  return resolved
}

/** Stable structural key used to detect real selection changes without reacting to unrelated state. */
export function pluginComposerSelectionSignature(
  selection: PluginComposerSelection | null | undefined
): string {
  if (!selection || !isNonEmptyComposerSelection(selection)) {
    return ''
  }
  return JSON.stringify({
    agent: selection.agent ?? null,
    model: selection.model ?? null,
    effort: selection.effort ?? null,
    allow: selection.allow ? [...selection.allow] : null,
    mode: selection.mode ?? 'observe',
    reason: selection.reason ?? null
  })
}

export const PLUGIN_COMPOSER_SELECTION_UNSTABLE = 'COMPOSER_SELECTION_UNSTABLE'
