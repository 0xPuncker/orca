import { describe, expect, it } from 'vitest'
import { createBotGroupToolsGate } from './bot-group-session-tools'

describe('createBotGroupToolsGate', () => {
  it('reports no change for a session it never launched', () => {
    const gate = createBotGroupToolsGate(() => true)
    expect(gate.changed('never-launched')).toBe(false)
  })

  it('remembers the setting each session launched with', () => {
    const off = new Set(['member-a'])
    const gate = createBotGroupToolsGate((id) => off.has(id))
    expect(gate.launch('member-a')).toBe(true)
    expect(gate.launch('member-b')).toBe(false)
    expect(gate.changed('member-a')).toBe(false)
    expect(gate.changed('member-b')).toBe(false)
  })

  it('wraps launch-tools checks so a switched group relaunches its members', async () => {
    const off = new Set<string>()
    const gate = createBotGroupToolsGate((id) => off.has(id))
    const checks = gate.wrap({
      changed: async (id: string) => id === '',
      outdated: (id: string) => id === ''
    })
    gate.launch('member')
    expect(await checks.changed('member')).toBe(false)
    off.add('member')
    expect(await checks.changed('member')).toBe(true)
    expect(checks.outdated('member')).toBe(true)
  })

  it('reports a change when the group switches tools on or off', () => {
    const off = new Set<string>()
    const gate = createBotGroupToolsGate((id) => off.has(id))
    gate.launch('member')
    off.add('member')
    expect(gate.changed('member')).toBe(true)
    gate.launch('member')
    expect(gate.changed('member')).toBe(false)
    off.delete('member')
    expect(gate.changed('member')).toBe(true)
  })
})
