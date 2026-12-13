import { expect, it } from 'vitest'
import { PluginPanelBridge, type PluginPanelBridgeDependencies } from '../plugin-panel-bridge'
import { PluginPanelSessions } from './plugin-panel-sessions'

it('closes only the dismissed compact session and aborts its in-flight request', async () => {
  const deps = {
    findApprovedPlugin: () => ({ manifest: { main: 'worker' } }),
    ensureWorker: async () => ({
      requestFromPanel: ({ signal }: { signal: AbortSignal }) =>
        new Promise((_resolve, reject) => {
          signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true })
        })
    }),
    grantedCapabilities: () => ['workspace:read'],
    runningWorker: () => null,
    log: () => () => {}
  } as unknown as PluginPanelBridgeDependencies
  const bridge = new PluginPanelBridge(deps)
  const sessions = new PluginPanelSessions((id) => bridge.close(id))
  const binding = {
    pluginKey: 'local.0xrouter',
    surface: 'panel' as const,
    contributionId: '0xrouter-status',
    rootDir: '/plugin',
    manifestRevision: 'one'
  }
  const old = sessions.issue('owner', binding)
  const next = sessions.issue('owner', binding)
  const oldSession = sessions.resolve('owner', old)!
  const nextSession = sessions.resolve('owner', next)!
  const oldCaller = {
    id: oldSession.publicId,
    surface: 'panel' as const,
    contributionId: binding.contributionId
  }
  const nextCaller = {
    id: nextSession.publicId,
    surface: 'panel' as const,
    contributionId: binding.contributionId
  }
  const received: string[] = []
  bridge.open(oldCaller, binding.pluginKey, () => received.push('old'))
  bridge.open(nextCaller, binding.pluginKey, () => received.push('next'))
  bridge.subscribe(binding.pluginKey, oldCaller.id, 'workspace.changed')
  bridge.subscribe(binding.pluginKey, nextCaller.id, 'workspace.changed')
  const pending = bridge.request({
    pluginKey: binding.pluginKey,
    caller: oldCaller,
    name: 'status',
    input: null
  })
  await Promise.resolve()
  await Promise.resolve()
  sessions.revoke('owner', old)
  await expect(pending).rejects.toThrow('aborted')
  expect(sessions.resolve('owner', old)).toBeNull()
  expect(sessions.resolve('owner', next)?.publicId).toBe(nextSession.publicId)
  bridge.onWorkerPost(binding.pluginKey, { event: 'status', payload: null })
  expect(received).toEqual(['next'])
  received.length = 0
  expect(bridge.publishEvent('workspace.changed', { context: null })).toBe(1)
  expect(received).toEqual(['next'])
  sessions.revoke('owner', next)
  bridge.dispose()
})
