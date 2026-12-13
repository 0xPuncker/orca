import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { create } from 'zustand'
import {
  EMPTY_PLUGIN_COMPOSER_SELECTION_SNAPSHOT,
  isNonEmptyComposerSelection,
  resolvePushedComposerSelection,
  PLUGIN_COMPOSER_SELECTION_UNSTABLE,
  type PluginComposerSelection,
  type PluginComposerSelectionResolveRequest,
  type PluginComposerSelectionSnapshot
} from '../../../../../shared/plugins/contributions/plugin-composer-selection'
import { parseWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'
import { getRepoExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { useAppStore } from '@/store/index'
import { useShallow } from '@/store/shallow'
import { resolveIndexedWorktreeOwner } from '@/lib/workspace/ownership/worktree-runtime-owner-index'
import { findFolderWorkspaceRecord } from '@/store/folder-workspaces/folder-workspace-record-index'
import {
  selectFolderWorkspaces,
  selectWorktreesByRepo
} from '@/store/workspaces/catalog/workspace-record-fields'
import { resolveIndexedRepoOwner } from '@/lib/workspace/ownership/repo-owner-index'

/** Mirrors main's snapshot of pushed plugin composer selections and resolver-hook availability. */
export const usePluginComposerSelectionStore = create<{
  snapshot: PluginComposerSelectionSnapshot
}>(() => ({
  snapshot: EMPTY_PLUGIN_COMPOSER_SELECTION_SNAPSHOT
}))

let watching = false
let stopWatching: (() => void) | null = null

export function watchPluginComposerSelection(): void {
  const plugins = window.api?.plugins
  if (watching || !plugins?.composerSelectionState || !plugins.onComposerSelectionChanged) {
    return
  }
  watching = true
  stopWatching = plugins.onComposerSelectionChanged((snapshot) => {
    usePluginComposerSelectionStore.setState({ snapshot })
  })
  void plugins
    .composerSelectionState()
    .then((snapshot) => {
      usePluginComposerSelectionStore.setState((state) =>
        snapshot.version >= state.snapshot.version ? { snapshot } : state
      )
    })
    .catch(() => undefined)
}

export function resetPluginComposerSelectionWatchForTests(): void {
  stopWatching?.()
  stopWatching = null
  watching = false
  usePluginComposerSelectionStore.setState({
    snapshot: EMPTY_PLUGIN_COMPOSER_SELECTION_SNAPSHOT
  })
}

export type PluginComposerWorkspaceTarget = {
  workspaceId: string | null
  workspaceIdentityKey?: string | null
  hostId?: string | null
  path?: string | null
}

/** Resolves workspace metadata (`workspaceId`, `workspaceIdentityKey`, `hostId`, `path`) for a worktree/folder key. */
export function usePluginComposerWorkspaceTarget(
  worktreeId: string | null
): PluginComposerWorkspaceTarget {
  return useAppStore(
    useShallow((state): PluginComposerWorkspaceTarget => {
      if (!worktreeId) {
        return { workspaceId: null }
      }
      const parsed = parseWorkspaceKey(worktreeId)
      if (parsed?.type === 'folder') {
        const folder = findFolderWorkspaceRecord(
          selectFolderWorkspaces(state),
          parsed.folderWorkspaceId
        )
        return {
          workspaceId: worktreeId,
          hostId: folder ? getRepoExecutionHostId(folder) : null,
          path: folder?.folderPath ?? null
        }
      }
      const worktreesByRepo = selectWorktreesByRepo(state)
      const resolved = resolveIndexedWorktreeOwner(worktreesByRepo, worktreeId)
      const owner = resolved.kind === 'resolved' ? resolved.owner : undefined
      const worktree = owner
        ? (worktreesByRepo[owner.repoId] ?? []).find((candidate) => candidate.id === owner.id)
        : undefined
      const repoResolution = owner
        ? resolveIndexedRepoOwner(state.repos, owner.repoId)
        : { kind: 'missing' as const }
      const repo = repoResolution.kind === 'resolved' ? repoResolution.owner : undefined
      return {
        workspaceId: worktreeId,
        workspaceIdentityKey: worktree?.identity?.key ?? null,
        hostId: repo ? getRepoExecutionHostId(repo) : null,
        path: worktree?.path ?? null
      }
    })
  )
}

/**
 * Resolves the active plugin composer selection for a workspace.
 * - Reads pushed `composer.setSelection` entries synchronously (zero flicker).
 * - Invokes `composer.selection.resolve` pull hooks when any approved plugin registers one.
 * - Reverts to `null` immediately when plugins are disabled, cleared, error, or return nothing.
 */
export function useWorkspacePluginComposerSelection(
  target: PluginComposerWorkspaceTarget | null
): PluginComposerSelection | null {
  const snapshot = usePluginComposerSelectionStore((state) => state.snapshot)
  useEffect(() => {
    watchPluginComposerSelection()
  }, [])

  const hasTarget = target !== null
  const workspaceId = target?.workspaceId ?? null
  const workspaceIdentityKey = target?.workspaceIdentityKey ?? null
  const hostId = target?.hostId ?? null
  const path = target?.path ?? null

  const pushed = useMemo(
    () =>
      hasTarget
        ? resolvePushedComposerSelection(snapshot.selections, {
            workspaceId,
            workspaceIdentityKey
          })
        : null,
    [snapshot.selections, hasTarget, workspaceId, workspaceIdentityKey]
  )

  const [hookState, setHookState] = useState<{
    targetKey: string
    generation: number
    selection: PluginComposerSelection | null
  } | null>(null)

  const targetKey = `${workspaceId ?? ''}\0${workspaceIdentityKey ?? ''}\0${hostId ?? ''}\0${path ?? ''}`
  const generation = snapshot.resolverGeneration ?? 0
  const requestKey = `${snapshot.version}\0${generation}\0${targetKey}`

  useEffect(() => {
    const resolve = window.api?.plugins?.resolveComposerSelection
    if (!hasTarget || !snapshot.hasResolverHook || !resolve) {
      setHookState(null)
      return
    }
    let cancelled = false
    const request: PluginComposerSelectionResolveRequest = {
      workspaceId,
      ...(workspaceIdentityKey ? { workspaceIdentityKey } : {}),
      ...(hostId ? { hostId } : {}),
      ...(path ? { path } : {})
    }
    void resolve(request)
      .then((selection) => {
        if (!cancelled) {
          setHookState({
            targetKey,
            generation,
            selection: isNonEmptyComposerSelection(selection) ? selection : null
          })
        }
      })
      .catch(() => {
        // Fail open: fall back to pushed selection (or null) when hook resolution fails.
        if (!cancelled) {
          setHookState(null)
        }
      })
    return () => {
      cancelled = true
    }
  }, [
    generation,
    hasTarget,
    hostId,
    path,
    requestKey,
    snapshot.hasResolverHook,
    targetKey,
    workspaceId,
    workspaceIdentityKey
  ])

  if (!target) {
    return null
  }
  if (
    snapshot.hasResolverHook &&
    hookState &&
    hookState.targetKey === targetKey &&
    hookState.generation === generation
  ) {
    return hookState.selection
  }
  return pushed
}

/** Recheck the outgoing agent after asynchronous send preparation. */
export function usePluginComposerSendGuard(
  target: PluginComposerWorkspaceTarget,
  activeAgent: string,
  alive: { current: boolean }
) {
  const latest = useRef({ target, activeAgent })
  const expectedTarget = JSON.stringify(target)
  useLayoutEffect(() => {
    latest.current = { target, activeAgent }
  }, [target, activeAgent])
  return useCallback(
    async (agent: string, explicitlyTargeted = false): Promise<() => boolean> => {
      const contextMatches = () => JSON.stringify(latest.current.target) === expectedTarget
      const agentMatches = () => explicitlyTargeted || latest.current.activeAgent === activeAgent
      for (let attempt = 0; attempt < 3; attempt++) {
        const readSnapshot = window.api?.plugins?.composerSelectionState
        if (readSnapshot) {
          try {
            const fresh = await readSnapshot()
            usePluginComposerSelectionStore.setState((state) =>
              fresh.version > state.snapshot.version ? { snapshot: fresh } : state
            )
          } catch {
            // A disconnected plugin host keeps its last known snapshot.
          }
        }
        const snapshot = usePluginComposerSelectionStore.getState().snapshot
        if (!snapshot.hasResolverHook && Object.keys(snapshot.selections).length === 0) {
          return () => snapshot === usePluginComposerSelectionStore.getState().snapshot
        }
        if (!alive.current || !contextMatches()) {
          return () => false
        }
        const current = latest.current.target
        let selection = resolvePushedComposerSelection(snapshot.selections, current)
        if (snapshot.hasResolverHook && window.api?.plugins?.resolveComposerSelection) {
          try {
            selection = await window.api.plugins.resolveComposerSelection(current)
          } catch (error) {
            if (String(error).includes(PLUGIN_COMPOSER_SELECTION_UNSTABLE)) {
              return () => false
            }
            // Resolver failure leaves the pushed policy in effect.
          }
        }
        if (readSnapshot) {
          try {
            const fresh = await readSnapshot()
            usePluginComposerSelectionStore.setState((state) =>
              fresh.version > state.snapshot.version ? { snapshot: fresh } : state
            )
          } catch {
            // Resolver and snapshot failures retain the last known policy.
          }
        }
        if (
          !alive.current ||
          !contextMatches() ||
          snapshot !== usePluginComposerSelectionStore.getState().snapshot
        ) {
          continue
        }
        const enforcing = selection?.mode === 'enforce' && !!selection.allow?.length
        const allowed = !enforcing || (agentMatches() && selection?.allow?.includes(agent) === true)
        return () =>
          allowed &&
          alive.current &&
          contextMatches() &&
          (!enforcing || agentMatches()) &&
          snapshot === usePluginComposerSelectionStore.getState().snapshot
      }
      return () => false
    },
    [activeAgent, alive, expectedTarget]
  )
}
