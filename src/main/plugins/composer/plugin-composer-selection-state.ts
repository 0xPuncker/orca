import {
  PLUGIN_COMPOSER_DEFAULT_KEY,
  type PluginComposerSelection,
  type PluginComposerSelectionMap,
  type PluginComposerSelectionPatch,
  type PluginComposerSelectionSnapshot
} from '../../../shared/plugins/contributions/plugin-composer-selection'
import { PLUGIN_WORKSPACE_LIST_LIMIT } from '../../../shared/plugins/workers/plugin-host-api-workspace-methods'

const MAX_SELECTIONS_PER_PLUGIN = PLUGIN_WORKSPACE_LIST_LIMIT + 1

/** Session-only store for worker-pushed composer selections and refresh revisions. */
export class PluginComposerSelectionState {
  private version = 0
  private selections: PluginComposerSelectionMap = {}
  private hasResolverHook = false
  private resolverHookFingerprint = ''
  private resolverGeneration = 0
  private readonly revisions = new Map<string, string>()
  private readonly listeners = new Set<(snapshot: PluginComposerSelectionSnapshot) => void>()

  setSelection(
    pluginKey: string,
    revision: string,
    workspaceId: string | null | undefined,
    patch: PluginComposerSelectionPatch
  ): void {
    const existing = this.revisions.get(pluginKey) === revision ? this.selections[pluginKey] : {}
    this.revisions.set(pluginKey, revision)
    const key = workspaceId ?? PLUGIN_COMPOSER_DEFAULT_KEY
    const nextEntry: PluginComposerSelection = {
      pluginKey,
      ...(patch.agent !== undefined ? { agent: patch.agent } : {}),
      ...(patch.model !== undefined ? { model: patch.model } : {}),
      ...(patch.effort !== undefined ? { effort: patch.effort } : {}),
      ...(patch.allow !== undefined ? { allow: [...patch.allow] } : {}),
      ...(patch.mode !== undefined ? { mode: patch.mode } : {}),
      ...(patch.reason !== undefined ? { reason: patch.reason } : {})
    }
    const pluginEntries = { ...existing }
    if (Object.keys(nextEntry).length === 1) {
      delete pluginEntries[key]
    } else {
      // Bound per-plugin entries so a looping worker cannot grow memory unboundedly.
      if (
        !(key in pluginEntries) &&
        Object.keys(pluginEntries).length >= MAX_SELECTIONS_PER_PLUGIN
      ) {
        const oldest = Object.keys(pluginEntries).find((k) => k !== PLUGIN_COMPOSER_DEFAULT_KEY)
        if (oldest) {
          delete pluginEntries[oldest]
        }
      }
      pluginEntries[key] = nextEntry
    }
    const nextSelections = { ...this.selections }
    if (Object.keys(pluginEntries).length === 0) {
      delete nextSelections[pluginKey]
    } else {
      nextSelections[pluginKey] = pluginEntries
    }
    this.selections = nextSelections
    this.bumpAndEmit()
  }

  clearIfStopped(pluginKey: string, state: string): void {
    if (state !== 'running') {
      this.clearPlugin(pluginKey)
    }
  }

  clearPlugin(pluginKey: string): void {
    const revision = this.revisions.get(pluginKey)
    if (revision !== undefined) {
      this.clearSelection(pluginKey, revision)
    }
  }

  clearSelection(pluginKey: string, revision: string, workspaceId?: string | null): void {
    const existing =
      this.revisions.get(pluginKey) === revision ? this.selections[pluginKey] : undefined
    if (!existing) {
      return
    }
    const nextSelections = { ...this.selections }
    if (workspaceId === undefined) {
      this.revisions.delete(pluginKey)
      delete nextSelections[pluginKey]
    } else {
      const key = workspaceId ?? PLUGIN_COMPOSER_DEFAULT_KEY
      if (!(key in existing)) {
        return
      }
      const pluginEntries = { ...existing }
      delete pluginEntries[key]
      if (Object.keys(pluginEntries).length === 0) {
        this.revisions.delete(pluginKey)
        delete nextSelections[pluginKey]
      } else {
        nextSelections[pluginKey] = pluginEntries
      }
    }
    this.selections = nextSelections
    this.bumpAndEmit()
  }

  refresh(): void {
    this.bumpAndEmit()
  }

  /** Drops pushed selections of disabled/removed/updated plugins and tracks live resolver-hook changes. */
  reconcilePlugins(
    revisionOf: (pluginKey: string) => string | null,
    resolverHookState: { hasHook: boolean; fingerprint: string }
  ): void {
    const stale = [...this.revisions].filter(([key, revision]) => revisionOf(key) !== revision)
    let changed = false
    if (stale.length > 0) {
      const next = { ...this.selections }
      for (const [key] of stale) {
        this.revisions.delete(key)
        delete next[key]
      }
      this.selections = next
      changed = true
    }
    if (
      this.hasResolverHook !== resolverHookState.hasHook ||
      this.resolverHookFingerprint !== resolverHookState.fingerprint
    ) {
      this.hasResolverHook = resolverHookState.hasHook
      this.resolverHookFingerprint = resolverHookState.fingerprint
      this.resolverGeneration += 1
      changed = true
    }
    if (changed) {
      this.bumpAndEmit()
    }
  }

  snapshot(): PluginComposerSelectionSnapshot {
    return {
      version: this.version,
      selections: this.selections,
      hasResolverHook: this.hasResolverHook,
      resolverGeneration: this.resolverGeneration
    }
  }

  onChanged(listener: (snapshot: PluginComposerSelectionSnapshot) => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  private bumpAndEmit(): void {
    this.version += 1
    const current = this.snapshot()
    for (const listener of this.listeners) {
      listener(current)
    }
  }
}
