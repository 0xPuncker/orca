import { describe, expect, it } from 'vitest'
import { executeRouterStatusCall } from './router-status-panel'

describe('router status panel boundary', () => {
  it('rejects private or mutating calls and malformed projections', async () => {
    const run = async () => ({
      ok: true as const,
      value: { output: { model: null, provider: null, providers: [], decisions: ['secret'] } }
    })
    const call = (action: string, params: unknown) =>
      executeRouterStatusCall('local.0xrouter', '0xrouter-status', action, params, run)
    expect(await call('plugin.request', { name: '0xrouter.snapshot' })).toMatchObject({
      ok: false,
      code: 'not_permitted'
    })
    expect(
      await call('plugin.request', {
        name: '0xrouter.statusSnapshot',
        input: { workspaceId: 'other' }
      })
    ).toMatchObject({ ok: false, code: 'not_permitted' })
    expect(await call('plugin.request', { name: '0xrouter.statusSnapshot' })).toMatchObject({
      ok: false,
      code: 'action_failed'
    })
    expect(await call('events.subscribe', { event: 'workspace.changed' })).toEqual(await run())
    expect(
      await executeRouterStatusCall(
        'other.plugin',
        '0xrouter-status',
        'plugin.request',
        { name: '0xrouter.snapshot' },
        run
      )
    ).toEqual(await run())
  })
})
