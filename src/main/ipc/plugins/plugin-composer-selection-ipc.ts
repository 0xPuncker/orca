import { BrowserWindow, ipcMain } from 'electron'
import {
  EMPTY_PLUGIN_COMPOSER_SELECTION_SNAPSHOT,
  PLUGIN_COMPOSER_SELECTION_CHANGED_CHANNEL,
  PLUGIN_COMPOSER_SELECTION_UNSTABLE,
  isNonEmptyComposerSelection,
  pluginComposerSelectionResolveRequestSchema,
  resolvePushedComposerSelection,
  type PluginComposerSelection
} from '../../../shared/plugins/contributions/plugin-composer-selection'
import { composerSelectionResolveHookPayloadSchema } from '../../../shared/plugins/events/plugin-hook-payloads'
import type { PluginService } from '../../plugins/plugin-service'
import { pluginStatusBarRevision } from '../../plugins/status-bar/plugin-status-bar-state'
import { pluginHookWanted, runPluginHook } from '../../plugins/hooks/plugin-hook-dispatch'
import {
  isInvalidDiscoveredPlugin,
  type ValidDiscoveredPlugin
} from '../../plugins/discovery/plugin-discovery'
import { pluginApprovedRevision } from '../../plugins/workers/worker-admission/plugin-resident-worker'

function resolverHookStateFor(pluginService: PluginService): {
  hasHook: boolean
  fingerprint: string
} {
  if (!pluginService.options.isPluginSystemEnabled()) {
    return { hasHook: false, fingerprint: '' }
  }
  const participants = pluginService
    .getDiscovered()
    .filter(
      (plugin): plugin is ValidDiscoveredPlugin =>
        !isInvalidDiscoveredPlugin(plugin) &&
        plugin.manifest.main !== undefined &&
        plugin.manifest.capabilities.some((capability) => capability.kind === 'composer:write') &&
        plugin.manifest.contributes.hooks.some(
          (hook) => hook.event === 'composer.selection.resolve'
        ) &&
        pluginService.isApprovedPlugin(plugin, true)
    )
    .map((plugin) => `${plugin.pluginKey}:${pluginApprovedRevision(plugin)}`)
    .sort()
  return {
    hasHook: participants.length > 0 && pluginHookWanted('composer.selection.resolve'),
    fingerprint: participants.join('|')
  }
}

/** Resolves effective plugin composer selection for a workspace: pushed baseline + pull hook. */
export async function resolvePluginComposerSelectionForRequest(
  pluginService: { options: Pick<PluginService['options'], 'composerSelection'> },
  rawRequest: unknown
): Promise<PluginComposerSelection | null> {
  const parsed = pluginComposerSelectionResolveRequestSchema.safeParse(rawRequest)
  if (!parsed.success) {
    return null
  }
  const request = parsed.data
  const state = pluginService.options.composerSelection
  for (let attempt = 0; attempt < 3; attempt++) {
    const snapshot = state?.snapshot()
    const pushed = snapshot
      ? resolvePushedComposerSelection(snapshot.selections, {
          workspaceId: request.workspaceId,
          workspaceIdentityKey: request.workspaceIdentityKey
        })
      : null

    if (!pluginHookWanted('composer.selection.resolve')) {
      return pushed
    }

    try {
      const decided = await runPluginHook(
        'composer.selection.resolve',
        composerSelectionResolveHookPayloadSchema,
        {
          workspaceId: request.workspaceId,
          ...(request.workspaceIdentityKey !== undefined
            ? { workspaceIdentityKey: request.workspaceIdentityKey }
            : {}),
          ...(request.hostId !== undefined ? { hostId: request.hostId } : {}),
          ...(request.path !== undefined ? { path: request.path } : {}),
          ...(pushed?.allow ? { allow: [...pushed.allow] } : {}),
          ...(pushed?.agent !== undefined ? { agent: pushed.agent } : {}),
          ...(pushed?.model !== undefined ? { model: pushed.model } : {}),
          ...(pushed?.effort !== undefined ? { effort: pushed.effort } : {}),
          ...(pushed?.mode !== undefined ? { mode: pushed.mode } : {}),
          ...(pushed?.reason !== undefined ? { reason: pushed.reason } : {})
        }
      )
      if (snapshot && state?.snapshot().version !== snapshot.version) {
        continue
      }
      const resolved: PluginComposerSelection = {
        ...(pushed?.pluginKey ? { pluginKey: pushed.pluginKey } : {}),
        ...(decided.agent !== undefined ? { agent: decided.agent } : {}),
        ...(decided.model !== undefined ? { model: decided.model } : {}),
        ...(decided.effort !== undefined ? { effort: decided.effort } : {}),
        ...(decided.allow !== undefined ? { allow: decided.allow } : {}),
        ...(decided.mode !== undefined ? { mode: decided.mode } : {}),
        ...(decided.reason !== undefined ? { reason: decided.reason } : {})
      }
      return isNonEmptyComposerSelection(resolved) ? resolved : null
    } catch {
      if (snapshot && state?.snapshot().version !== snapshot.version) {
        continue
      }
      // Fail open when the resolver fails.
      return pushed
    }
  }
  throw new Error(PLUGIN_COMPOSER_SELECTION_UNSTABLE)
}

/** Desktop windows read plugin composer selections and hear live push/prune/refresh snapshots. */
export function registerPluginComposerSelectionHandlers(pluginService: PluginService): void {
  const { composerSelection } = pluginService.options
  const reconcile = (): void => {
    composerSelection?.reconcilePlugins((pluginKey) => {
      const plugin = pluginService.findApprovedPlugin(pluginKey, true)
      return plugin ? pluginStatusBarRevision(plugin) : null
    }, resolverHookStateFor(pluginService))
  }

  ipcMain.handle('plugins:composerSelectionState', () => {
    reconcile()
    return composerSelection?.snapshot() ?? EMPTY_PLUGIN_COMPOSER_SELECTION_SNAPSHOT
  })
  ipcMain.handle('plugins:resolveComposerSelection', async (_event, rawRequest: unknown) => {
    await pluginService.whenReady()
    return resolvePluginComposerSelectionForRequest(pluginService, rawRequest)
  })

  if (!composerSelection) {
    return
  }
  reconcile()
  pluginService.onChanged(reconcile)
  composerSelection.onChanged((snapshot) => {
    for (const window of BrowserWindow.getAllWindows()) {
      if (!window.isDestroyed()) {
        window.webContents.send(PLUGIN_COMPOSER_SELECTION_CHANGED_CHANNEL, snapshot)
      }
    }
  })
}
