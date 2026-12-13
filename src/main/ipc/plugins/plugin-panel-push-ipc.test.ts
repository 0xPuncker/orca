import { describe, expect, it } from 'vitest'
import { allowRouterStatusPush } from './plugin-panel-push-ipc'

describe('compact router panel pushes', () => {
  it('only admits the status invalidation among plugin messages', () => {
    const privateSnapshot = {
      kind: 'message' as const,
      event: '0xrouter.updated',
      payload: { decisions: ['private'] }
    }
    const invalidation = {
      kind: 'message' as const,
      event: '0xrouter.statusChanged',
      payload: null
    }
    expect(allowRouterStatusPush('0xpuncker.0xrouter', '0xrouter-status', privateSnapshot)).toBe(
      false
    )
    expect(allowRouterStatusPush('0xpuncker.0xrouter', '0xrouter-status', invalidation)).toBe(true)
    expect(
      allowRouterStatusPush('0xpuncker.0xrouter', '0xrouter-status', {
        kind: 'changed',
        area: 'storage',
        key: 'decisions'
      })
    ).toBe(false)
    expect(allowRouterStatusPush('0xpuncker.0xrouter', '0xrouter', privateSnapshot)).toBe(true)
    expect(allowRouterStatusPush('other.plugin', '0xrouter-status', privateSnapshot)).toBe(true)
  })
})
