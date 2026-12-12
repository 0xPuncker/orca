import {
  isNonEmptyComposerSelection,
  pluginComposerSelectionSignature,
  type PluginComposerSelection
} from '../../../../../../../shared/plugins/contributions/plugin-composer-selection'
import { isStructuredAgentId } from '../../../../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'
import type { SessionOptionDescriptor } from '../../../../../../../shared/native-chat/input/native-chat-session-options'
import type { NativeChatComposerTargetSelection } from '../../../drafts/native-chat-composer-draft-storage'

/**
 * Precedence rules between an active plugin composer selection and a user's manual pick:
 * 1. Plugin disabled / unapproved / empty / errored (`pluginSelection === null`):
 *    Pure no-op; Orca uses the active session agent and any user manual pick.
 * 2. `mode === 'enforce'` with a non-empty `allow` list:
 *    - Agents outside `allow` are locked out in the composer dropdown.
 *    - A user manual pick pointing to a disallowed agent is ignored in favor of `pluginSelection`.
 * 3. User manual override vs plugin selection:
 *    - When the user manually picks in the composer dropdown, we stamp their override with
 *      `pluginComposerSelectionSignature(pluginSelection)`.
 *    - While that signature is unchanged (and the picked/active agent is allowed), the user's
 *      manual pick wins.
 *    - When the plugin publishes a *new* selection (different agent/model/effort/allow/mode,
 *      e.g. policy edit or provider cooldown auto-switch), the signature changes and the new
 *      plugin selection takes effect automatically.
 */

export function isAgentAllowedByPluginSelection(
  agent: string,
  selection: PluginComposerSelection | null | undefined
): boolean {
  if (
    !selection ||
    selection.mode !== 'enforce' ||
    !selection.allow ||
    selection.allow.length === 0
  ) {
    return true
  }
  return selection.allow.includes(agent)
}

export function resolvePluginComposerHarnessTarget(input: {
  activeAgent: string
  userPicked: NativeChatComposerTargetSelection | undefined
  manualOverrideSignature: string | null
  pluginSelection: PluginComposerSelection | null | undefined
}): {
  source: 'user' | 'plugin'
  selection: NativeChatComposerTargetSelection | undefined
} {
  const { activeAgent, userPicked, manualOverrideSignature, pluginSelection } = input
  const validUserPick =
    userPicked && userPicked.agent !== activeAgent && userPicked.pickedFromAgent === activeAgent
      ? userPicked
      : undefined

  if (!isNonEmptyComposerSelection(pluginSelection)) {
    return { source: 'user', selection: validUserPick }
  }

  const signature = pluginComposerSelectionSignature(pluginSelection)
  const allowedUserPick =
    validUserPick && isAgentAllowedByPluginSelection(validUserPick.agent, pluginSelection)
      ? validUserPick
      : undefined
  const activeAllowed = isAgentAllowedByPluginSelection(activeAgent, pluginSelection)

  // Respect an explicit user override made under this exact policy revision when it stays allowed.
  if (manualOverrideSignature === signature) {
    if (allowedUserPick) {
      return { source: 'user', selection: allowedUserPick }
    }
    if (!validUserPick && activeAllowed) {
      return { source: 'user', selection: undefined }
    }
  }

  // If the user already had a persisted manual pick before policy arrived, keep it in observe mode
  // only when the plugin did not explicitly name another agent, or when explicitly stamped above.
  const targetAgent = pluginSelection.agent
  if (targetAgent && isStructuredAgentId(targetAgent) && targetAgent !== activeAgent) {
    const options: Record<string, string> = {}
    if (pluginSelection.model) {
      options.model = pluginSelection.model
    }
    if (pluginSelection.effort) {
      options.effort = pluginSelection.effort
    }
    return {
      source: 'plugin',
      selection: {
        agent: targetAgent,
        ...(Object.keys(options).length > 0 ? { options } : {}),
        pickedFromAgent: activeAgent
      }
    }
  }

  return { source: 'user', selection: allowedUserPick }
}

/**
 * Computes live `setOption` writes (`model` before `effort`) when a plugin selection targets
 * the session's currently active agent. Fails open by skipping unknown or non-settable options.
 */
export function computePluginSameAgentOptionWrites(
  selection: PluginComposerSelection | null | undefined,
  activeAgent: string,
  snapshot: readonly SessionOptionDescriptor[]
): [id: 'model' | 'effort', value: string, satisfied: boolean][] {
  if (!isNonEmptyComposerSelection(selection)) {
    return []
  }
  if (selection.agent && selection.agent !== activeAgent) {
    return []
  }
  const desired: [id: 'model' | 'effort', value: string | null | undefined][] = [
    ['model', selection.model],
    ['effort', selection.effort]
  ]
  const writes: [id: 'model' | 'effort', value: string, satisfied: boolean][] = []
  for (const [id, value] of desired) {
    if (!value) {
      continue
    }
    const row = snapshot.find((candidate) => candidate.id === id)
    if (!row || !row.settable || row.action || row.kind.type !== 'select') {
      continue
    }
    // Fail open: never dispatch a model/effort id that this session's catalog does not recognize.
    if (row.kind.choices.length > 0 && !row.kind.choices.some((choice) => choice.value === value)) {
      continue
    }
    const currentValue = row.fallbackModel ?? row.kind.currentValue
    writes.push([id, value, row.valueSource !== 'unknown' && currentValue === value])
  }
  return writes
}
