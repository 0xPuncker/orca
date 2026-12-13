// @vitest-environment happy-dom
import { act, renderHook } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import type { AgentPickerDraft } from '../../../../../shared/agent-launch/picker/agent-launch-picker'
import {
  isQuickAgentAllowed,
  quickDisabledAgents,
  usePolicyScopedQuickPick
} from './use-quick-plugin-composer-selection'

describe('quick workspace plugin policy', () => {
  it('blocks disallowed agents only while an enforcing allow list is active', () => {
    const policy = { mode: 'enforce' as const, allow: ['codex'] }
    expect(isQuickAgentAllowed('codex', policy)).toBe(true)
    expect(isQuickAgentAllowed('claude', policy)).toBe(false)
    expect(isQuickAgentAllowed(null, policy)).toBe(true)
    expect(quickDisabledAgents([], policy)).toContain('claude')
    expect(quickDisabledAgents([], policy)).not.toContain('codex')
    expect(isQuickAgentAllowed('claude', { ...policy, mode: 'observe' })).toBe(true)
  })
})

it('discards a manual picker draft after a policy changes and does not restore it when policy cycles back', () => {
  const { result, rerender } = renderHook(
    ({ signature }) =>
      usePolicyScopedQuickPick<{ agent: string; draft?: AgentPickerDraft }>(
        { agent: 'codex', draft: undefined },
        signature
      ),
    { initialProps: { signature: 'policy-a' } }
  )
  act(() =>
    result.current[1]({
      agent: 'codex',
      draft: { agent: 'codex', surface: 'chat', choices: { model: 'manual-b' } }
    })
  )
  expect(result.current[0].draft?.choices.model).toBe('manual-b')
  rerender({ signature: 'policy-c' })
  expect(result.current[0].draft).toBeUndefined()
  rerender({ signature: 'policy-a' })
  expect(result.current[0].draft).toBeUndefined()
})
