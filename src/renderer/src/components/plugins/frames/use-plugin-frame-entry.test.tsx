// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { usePluginFrameEntry } from './use-plugin-frame-entry'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

it('releases a compact panel session whose entry arrives after dismissal', async () => {
  let resolve!: (value: { html: string; sessionToken: string }) => void
  const close = vi.fn(async () => {})
  vi.stubGlobal('api', {
    plugins: {
      readPanelEntry: () =>
        new Promise((done) => {
          resolve = done
        }),
      closeRouterStatusPanel: close
    }
  })
  const hook = renderHook(() => usePluginFrameEntry('panel', 'local.0xrouter', '0xrouter-status'))
  hook.unmount()
  await act(async () => {
    resolve({ html: '', sessionToken: 'late-session' })
    await Promise.resolve()
  })
  expect(close).toHaveBeenCalledOnce()
  expect(close).toHaveBeenCalledWith('late-session')
})
