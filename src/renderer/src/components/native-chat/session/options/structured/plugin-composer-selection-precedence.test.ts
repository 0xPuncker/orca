import { describe, expect, it } from 'vitest'
import { pluginComposerSelectionSignature } from '../../../../../../../shared/plugins/contributions/plugin-composer-selection'
import { resolvePluginComposerHarnessTarget } from './plugin-composer-selection-precedence'

describe('plugin composer policy precedence', () => {
  it('keeps a manual pick until a changed policy selects the running agent', () => {
    const oldPolicy = {
      agent: 'claude',
      model: 'opus',
      mode: 'enforce' as const,
      allow: ['claude', 'codex']
    }
    const picked = {
      agent: 'codex',
      options: { model: 'fixture-manual' },
      pickedFromAgent: 'claude'
    }
    const manualOverrideSignature = pluginComposerSelectionSignature(oldPolicy)
    expect(
      resolvePluginComposerHarnessTarget({
        activeAgent: 'claude',
        userPicked: picked,
        manualOverrideSignature,
        pluginSelection: oldPolicy
      })
    ).toEqual({ source: 'user', selection: picked })
    expect(
      resolvePluginComposerHarnessTarget({
        activeAgent: 'claude',
        userPicked: picked,
        manualOverrideSignature,
        pluginSelection: { ...oldPolicy, model: 'sonnet' }
      })
    ).toEqual({ source: 'plugin', selection: undefined })
  })
})
