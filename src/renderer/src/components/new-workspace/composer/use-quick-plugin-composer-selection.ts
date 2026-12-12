import { useCallback, useMemo, useState } from 'react'
import {
  isTuiAgent,
  TUI_AGENT_CONFIG
} from '../../../../../shared/agent-launch/catalog/tui-agent-config'
import type { TuiAgent } from '../../../../../shared/agent-launch/catalog/tui-agent'
import type { AgentPickerDraft } from '../../../../../shared/agent-launch/picker/agent-launch-picker'
import type { PluginComposerSelection } from '../../../../../shared/plugins/contributions/plugin-composer-selection'
import { useWorkspacePluginComposerSelection } from '@/store/plugins/composer/plugin-composer-selection'

export function useQuickPluginComposerSelection(
  hostId: string | null | undefined,
  path: string | null | undefined
) {
  const selection = useWorkspacePluginComposerSelection({
    workspaceId: null,
    hostId: hostId ?? null,
    path: path ?? null
  })
  return {
    selection,
    preferredAgent: selection?.agent && isTuiAgent(selection.agent) ? selection.agent : undefined
  }
}

export function usePolicyScopedQuickPick<T extends { draft?: AgentPickerDraft }>(
  initial: T,
  signature: string
): readonly [T, (value: T) => void] {
  const [state, setState] = useState(() => ({ value: initial, signature }))
  const update = useCallback((value: T) => setState({ value, signature }), [signature])
  if (state.signature !== signature) {
    const value = { ...state.value, draft: undefined }
    setState({ value, signature })
    return [value, update]
  }
  return [state.value, update]
}

export function useQuickPluginPickerDraft(
  selection: PluginComposerSelection | null | undefined,
  agent: TuiAgent | null,
  manualDraft: AgentPickerDraft | undefined,
  cli: boolean
): AgentPickerDraft | undefined {
  return useMemo(() => {
    if (
      manualDraft ||
      !agent ||
      !selection ||
      (selection.agent && selection.agent !== agent) ||
      (!selection.model && !selection.effort)
    ) {
      return undefined
    }
    return {
      agent,
      surface: cli ? 'terminal' : 'chat',
      choices: {
        ...(selection.model ? { model: selection.model } : {}),
        ...(selection.effort ? { options: { effort: selection.effort } } : {})
      }
    }
  }, [selection, agent, manualDraft, cli])
}

export function isQuickAgentAllowed(
  agent: TuiAgent | null,
  selection: PluginComposerSelection | null | undefined
): boolean {
  return (
    !agent ||
    selection?.mode !== 'enforce' ||
    !selection.allow?.length ||
    selection.allow.includes(agent)
  )
}

export function quickDisabledAgents(
  disabled: readonly TuiAgent[] | undefined,
  selection: PluginComposerSelection | null | undefined
): TuiAgent[] {
  const blocked = Object.keys(TUI_AGENT_CONFIG)
    .filter(isTuiAgent)
    .filter((agent) => !isQuickAgentAllowed(agent, selection))
  return [...new Set([...(disabled ?? []), ...blocked])]
}
