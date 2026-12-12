import { useMemo } from 'react'
import { isTuiAgent } from '../../../../../shared/agent-launch/catalog/tui-agent-config'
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
