import { PLUGIN_HOST_API } from '../../../../shared/plugins/workers/plugin-host-api'
import type { PluginComposerSelectionPatch } from '../../../../shared/plugins/contributions/plugin-composer-selection'
import { bind, type BoundPluginHostMethod } from './plugin-host-method-bind'
import { PluginHostCallError } from './plugin-host-call-scope'

export type PluginComposerServices = {
  setSelection(
    pluginId: string,
    workspaceId: string | null | undefined,
    patch: PluginComposerSelectionPatch
  ): void
  clearSelection(pluginId: string, workspaceId?: string | null): void
  refresh(pluginId: string, workspaceId?: string | null): void
}

const api = PLUGIN_HOST_API

export const PLUGIN_COMPOSER_HANDLERS = {
  'composer.setSelection': bind(
    api['composer.setSelection'],
    async ({ workspaceId, ...patch }, { pluginId, services, scope }) => {
      if (!services.composer) {
        throw new PluginHostCallError(
          'unavailable',
          'desktop composer selection service is unavailable'
        )
      }
      scope.assertActive()
      services.composer.setSelection(pluginId, workspaceId, patch)
      return { ok: true as const }
    }
  ),
  'composer.clearSelection': bind(
    api['composer.clearSelection'],
    async (params, { pluginId, services, scope }) => {
      if (!services.composer) {
        throw new PluginHostCallError(
          'unavailable',
          'desktop composer selection service is unavailable'
        )
      }
      scope.assertActive()
      services.composer.clearSelection(pluginId, params?.workspaceId)
      return { ok: true as const }
    }
  ),
  'composer.refresh': bind(
    api['composer.refresh'],
    async (params, { pluginId, services, scope }) => {
      if (!services.composer) {
        throw new PluginHostCallError(
          'unavailable',
          'desktop composer selection service is unavailable'
        )
      }
      scope.assertActive()
      services.composer.refresh(pluginId, params?.workspaceId)
      return { ok: true as const }
    }
  )
} satisfies Record<string, BoundPluginHostMethod>
