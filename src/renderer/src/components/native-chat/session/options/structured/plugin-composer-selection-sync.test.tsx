// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useNativeChatHarnessSwitch } from './use-native-chat-harness-switch'
import { readNativeChatComposerDraft } from '../../../drafts/native-chat-composer-draft-store'
import { clearDraftMemoryForTests } from '../../../drafts/native-chat-composer-draft-memory'
import {
  createMemoryNativeChatComposerDraftStorage,
  setNativeChatComposerDraftStorageForTests
} from '../../../drafts/native-chat-composer-draft-storage'
import { resetNativeChatComposerDraftPersistenceForTests } from '../../../drafts/native-chat-composer-draft-persistence'
import { structuredAgentSessionDraftScopeKey } from '../../../drafts/native-chat-draft-scope'
import {
  hydrateNativeChatComposerDrafts,
  resetNativeChatComposerDraftLoadForTests
} from '../../../drafts/native-chat-composer-draft-load'
import type { PluginComposerSelection } from '../../../../../../../shared/plugins/contributions/plugin-composer-selection'

vi.mock(
  '../../../../../../../shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch-release',
  () => ({
    isAgentSessionProviderSwitchReleased: () => true
  })
)

vi.mock('@/runtime/native-chat/host-capabilities/structured-agent-session-host-capability', () => ({
  useStructuredAgentSessionHostCapabilityState: () => 'supported'
}))

vi.mock('@/store/slices/runtime-status/views/use-runtime-status-view', () => ({
  useRuntimeHostStatusViewSelector: () => null
}))

const BASE_ARGS = {
  sessionId: 'session-sync-1',
  target: { kind: 'local' as const },
  activeAgent: 'claude',
  transportEnabled: true
}

const SCOPE_KEY = structuredAgentSessionDraftScopeKey(BASE_ARGS.sessionId)

beforeEach(async () => {
  setNativeChatComposerDraftStorageForTests(createMemoryNativeChatComposerDraftStorage())
  resetNativeChatComposerDraftLoadForTests()
  await hydrateNativeChatComposerDrafts()
})

afterEach(() => {
  cleanup()
  clearDraftMemoryForTests()
  resetNativeChatComposerDraftPersistenceForTests()
  setNativeChatComposerDraftStorageForTests(null)
})

describe('useNativeChatHarnessSwitch plugin composer sync', () => {
  it('syncs agent/model/effort from an active plugin and reverts cleanly without polluting drafts when disabled', () => {
    const { result, rerender } = renderHook(
      ({ pluginSelection }: { pluginSelection: PluginComposerSelection | null }) =>
        useNativeChatHarnessSwitch({ ...BASE_ARGS, pluginSelection }),
      {
        initialProps: {
          pluginSelection: {
            pluginKey: 'local.0xrouter',
            agent: 'codex',
            model: 'gpt-5.4',
            effort: 'high',
            allow: ['codex', 'claude'],
            mode: 'observe',
            reason: '0xRouter: claude cooling'
          }
        }
      }
    )

    expect(result.current?.selectedAgent).toBe('codex')
    expect(result.current?.pendingSwitch).toEqual({
      agent: 'codex',
      model: 'gpt-5.4',
      effort: 'high'
    })
    expect(result.current?.targetSelection).toEqual({
      agent: 'codex',
      options: { model: 'gpt-5.4', effort: 'high' }
    })
    expect(result.current?.policyDriven).toBe(true)
    // Derived only: plugin selection must not overwrite the user's persisted draft store.
    expect(readNativeChatComposerDraft(SCOPE_KEY).targetSelection).toBeUndefined()

    // Disabling the plugin reverts immediately back to activeAgent.
    rerender({ pluginSelection: null })
    expect(result.current?.selectedAgent).toBe('claude')
    expect(result.current?.pendingSwitch).toBeNull()
    expect(result.current?.targetSelection).toEqual({ agent: 'claude' })
  })

  it('respects manual user override under the same policy signature, then updates on a new policy switch', async () => {
    const initialPolicy: PluginComposerSelection = {
      agent: 'codex',
      model: 'gpt-5.4',
      effort: 'high',
      mode: 'observe'
    }
    const { result, rerender } = renderHook(
      ({ pluginSelection }: { pluginSelection: PluginComposerSelection | null }) =>
        useNativeChatHarnessSwitch({ ...BASE_ARGS, pluginSelection }),
      { initialProps: { pluginSelection: initialPolicy } }
    )

    expect(result.current?.selectedAgent).toBe('codex')

    // User manually switches back to activeAgent (claude) under this policy revision.
    await act(async () => {
      const ok = await result.current?.switchTo('claude')
      expect(ok).toBe(true)
    })
    expect(result.current?.selectedAgent).toBe('claude')
    expect(result.current?.pendingSwitch).toBeNull()

    // Re-rendering with the identical policy values keeps the user's manual override intact.
    rerender({ pluginSelection: { ...initialPolicy } })
    expect(result.current?.selectedAgent).toBe('claude')

    // A genuinely new policy selection (e.g. cooldown auto-switch to gemini) takes effect.
    rerender({
      pluginSelection: {
        agent: 'gemini',
        model: 'gemini-2.5-pro',
        effort: 'medium',
        mode: 'observe'
      }
    })
    expect(result.current?.selectedAgent).toBe('gemini')
    expect(result.current?.pendingSwitch).toEqual({
      agent: 'gemini',
      model: 'gemini-2.5-pro',
      effort: 'medium'
    })
    rerender({ pluginSelection: initialPolicy })
    expect(result.current?.selectedAgent).toBe('codex')
  })

  it('enforces allowed agents in enforce mode and blocks disallowed manual picks', async () => {
    const { result } = renderHook(() =>
      useNativeChatHarnessSwitch({
        ...BASE_ARGS,
        pluginSelection: {
          agent: 'codex',
          model: 'gpt-5.4',
          allow: ['codex'],
          mode: 'enforce',
          reason: 'Group work enforces codex'
        }
      })
    )

    expect(result.current?.policyMode).toBe('enforce')
    expect(result.current?.policyAllow).toEqual(['codex'])
    expect(result.current?.policyReason).toBe('Group work enforces codex')

    // Trying to pick a disallowed agent is refused and leaves policy selection active.
    await act(async () => {
      const ok = await result.current?.switchTo('gemini')
      expect(ok).toBe(false)
    })
    expect(result.current?.selectedAgent).toBe('codex')
  })
})

describe('manual policy override lifetime', () => {
  it('survives the selected agent becoming active until the policy changes', async () => {
    const policy: PluginComposerSelection = { agent: 'codex', mode: 'observe' }
    const { result, rerender } = renderHook(
      ({
        activeAgent,
        pluginSelection
      }: {
        activeAgent: string
        pluginSelection: PluginComposerSelection
      }) => useNativeChatHarnessSwitch({ ...BASE_ARGS, activeAgent, pluginSelection }),
      { initialProps: { activeAgent: 'claude', pluginSelection: policy } }
    )
    await act(async () => {
      await result.current?.switchTo('gemini')
    })
    rerender({ activeAgent: 'gemini', pluginSelection: policy })
    expect(result.current?.selectedAgent).toBe('gemini')
    rerender({
      activeAgent: 'gemini',
      pluginSelection: { agent: 'codex', model: 'new-model', mode: 'observe' }
    })
    expect(result.current?.selectedAgent).toBe('codex')
  })
})
