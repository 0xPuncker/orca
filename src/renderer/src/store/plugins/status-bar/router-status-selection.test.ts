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

it('does not present an enforced policy as proof that usage is healthy', async () => {
  const { collectPluginStatusBarItems } = await import('./plugin-status-bar-items')
  const router = {
    pluginKey: 'local.0xrouter',
    consentFingerprint: null,
    name: '0xRouter',
    version: '1',
    publisher: 'local',
    status: 'running' as const,
    needsReconsent: false,
    isDev: false,
    official: false,
    bundled: false,
    capabilities: [],
    commands: [],
    hasWorker: true,
    restarts: 0,
    panels: [
      { id: '0xrouter', title: '0xRouter', tabKey: 'plugin:local.0xrouter/0xrouter' as const }
    ],
    statusBarItems: [{ id: 'status', text: '0xrouter: enforce', tone: 'success' as const }]
  }
  expect(collectPluginStatusBarItems([router], {})[0]).toMatchObject({
    text: '0xRouter',
    tone: 'neutral'
  })
})
