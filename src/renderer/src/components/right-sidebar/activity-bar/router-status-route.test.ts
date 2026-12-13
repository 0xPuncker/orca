import { expect, it } from 'vitest'
import { recoverRouterStatusRoute } from './router-status-route'

it('recovers only compact router routes to the visible or installed dashboard', () => {
  const compact = 'plugin:local.0xrouter/0xrouter-status' as const
  const full = 'plugin:local.0xrouter/0xrouter' as const
  const preferred = 'plugin:0xpuncker.0xrouter/0xrouter' as const
  expect(recoverRouterStatusRoute(compact, [{ id: preferred }], new Set([full, preferred]))).toBe(
    preferred
  )
  expect(recoverRouterStatusRoute(compact, [], new Set([full]))).toBe(full)
  expect(recoverRouterStatusRoute(full, [{ id: preferred }], new Set([full, preferred]))).toBe(
    preferred
  )
  expect(recoverRouterStatusRoute('explorer', [{ id: preferred }], new Set([full]))).toBe(
    'explorer'
  )
})
