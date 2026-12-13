import { expect, it } from 'vitest'
import { compactRouterStatus } from './router-status-selection'

it('condenses known router cooldowns and preserves error and unknown statuses', () => {
  expect(compactRouterStatus('0xrouter: cooling grok,antigravity,claude', 'Router')).toEqual({
    text: '0xRouter · 3 cooling',
    tooltip: 'Router · 0xrouter: cooling grok,antigravity,claude'
  })
  expect(compactRouterStatus('0xrouter: observe', 'Router').text).toBe('0xRouter')
  expect(compactRouterStatus('0xrouter: policy error', 'Router').text).toBe(
    '0xRouter: policy error'
  )
  expect(compactRouterStatus('0xrouter: cooling unknown name', 'Router').text).toBe(
    '0xRouter: cooling unknown name'
  )
})
