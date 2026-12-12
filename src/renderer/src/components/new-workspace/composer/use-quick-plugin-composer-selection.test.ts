import { describe, expect, it } from 'vitest'
import { isQuickAgentAllowed, quickDisabledAgents } from './use-quick-plugin-composer-selection'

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
