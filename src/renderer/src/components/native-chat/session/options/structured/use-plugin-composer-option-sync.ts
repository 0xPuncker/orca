import { useNativeChatPaneMountedRef } from '@/components/native-chat/pane/ownership/native-chat-pane-lifetime'
import { useNativeChatHarnessSwitch } from './use-native-chat-harness-switch'
import {
  usePluginComposerWorkspaceTarget,
  usePluginComposerSendGuard,
  useWorkspacePluginComposerSelection
} from '@/store/plugins/composer/plugin-composer-selection'
import { useEffect, useRef } from 'react'
import {
  pluginComposerSelectionSignature,
  type PluginComposerSelection
} from '../../../../../../../shared/plugins/contributions/plugin-composer-selection'
import type {
  SessionOptionDescriptor,
  SessionOptionsSurface
} from '../../../../../../../shared/native-chat/input/native-chat-session-options'
import { computePluginSameAgentOptionWrites } from './plugin-composer-selection-precedence'

/**
 * Applies plugin-suggested `model` and `effort` to the running session when the plugin targets
 * `activeAgent`. Applies at most once per `(signature, id, value)` so subsequent user edits win
 * until the plugin publishes a new policy revision, and fails open silently on refusal.
 */
export function usePluginComposerOptionSync(args: {
  activeAgent: string
  pluginSelection: PluginComposerSelection | null
  optionsSurface: SessionOptionsSurface | null
  optionSnapshot: readonly SessionOptionDescriptor[]
  manualPolicyOverride?: boolean
}): void {
  const { activeAgent, pluginSelection, optionsSurface, optionSnapshot, manualPolicyOverride } =
    args
  const appliedRef = useRef<{ signature: string; keys: Set<string> }>({
    signature: '',
    keys: new Set()
  })

  const signature = pluginComposerSelectionSignature(pluginSelection)

  useEffect(() => {
    if (!signature || !optionsSurface) {
      if (!signature) {
        appliedRef.current = { signature: '', keys: new Set() }
      }
      return
    }
    if (appliedRef.current.signature !== signature) {
      appliedRef.current = { signature, keys: new Set() }
    }
    const writes = computePluginSameAgentOptionWrites(pluginSelection, activeAgent, optionSnapshot)
    const modelChanging = writes.some(([id, , satisfied]) => id === 'model' && !satisfied)
    for (const [id, value, satisfied] of writes) {
      if (satisfied && (id !== 'effort' || !modelChanging)) {
        appliedRef.current.keys.add(`${id}:${value}`)
      }
    }
    if (manualPolicyOverride) {
      for (const [id, value] of writes) {
        appliedRef.current.keys.add(`${id}:${value}`)
      }
      return
    }
    const pending = writes.filter(
      ([id, value, satisfied]) =>
        !satisfied &&
        (id !== 'effort' || !modelChanging) &&
        !appliedRef.current.keys.has(`${id}:${value}`)
    )
    if (pending.length === 0) {
      return
    }
    let cancelled = false
    void (async () => {
      for (const [id, value] of pending) {
        if (cancelled) {
          return
        }
        appliedRef.current.keys.add(`${id}:${value}`)
        try {
          await optionsSurface.setOption(id, value)
        } catch {
          // Fail open: a session refusal or disconnect must never break the composer.
        }
      }
    })()
    return () => {
      cancelled = true
    }
  }, [
    activeAgent,
    manualPolicyOverride,
    optionSnapshot,
    optionsSurface,
    pluginSelection,
    signature
  ])
}

export function usePluginAwareHarnessSwitch(
  args: Parameters<typeof useNativeChatHarnessSwitch>[0] & {
    optionsSurface: SessionOptionsSurface | null
    optionSnapshot: readonly SessionOptionDescriptor[]
  }
): {
  harnessSwitch: ReturnType<typeof useNativeChatHarnessSwitch>
  composerSendGuard: (agent: string, explicitlyTargeted?: boolean) => Promise<() => boolean>
} {
  const target = usePluginComposerWorkspaceTarget(args.worktreeId ?? null)
  const selection = useWorkspacePluginComposerSelection(target)
  const harnessSwitch = useNativeChatHarnessSwitch({ ...args, pluginSelection: selection })
  usePluginComposerOptionSync({
    ...args,
    pluginSelection: selection,
    manualPolicyOverride: harnessSwitch?.manualPolicyOverride
  })
  const alive = useNativeChatPaneMountedRef()
  const composerSendGuard = usePluginComposerSendGuard(target, args.activeAgent, alive)
  return { harnessSwitch, composerSendGuard }
}
