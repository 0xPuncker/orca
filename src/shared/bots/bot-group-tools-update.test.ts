import { describe, expect, it } from 'vitest'
import { BotGroupUpdate } from './bot-group-command-schemas'

describe('BotGroupUpdate botToolsOff', () => {
  it('keeps the setting when absent and accepts on or off', () => {
    const base = { groupId: 'group', revision: 1 }
    expect(BotGroupUpdate.parse(base).botToolsOff).toBeUndefined()
    expect(BotGroupUpdate.parse({ ...base, botToolsOff: true }).botToolsOff).toBe(true)
    expect(BotGroupUpdate.parse({ ...base, botToolsOff: false }).botToolsOff).toBe(false)
  })

  it('rejects a value that is not a boolean', () => {
    expect(
      BotGroupUpdate.safeParse({ groupId: 'group', revision: 1, botToolsOff: 'yes' }).success
    ).toBe(false)
  })
})
