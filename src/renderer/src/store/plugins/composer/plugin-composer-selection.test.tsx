// @vitest-environment happy-dom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  resetPluginComposerSelectionWatchForTests,
  usePluginComposerSendGuard,
  usePluginComposerSelectionStore,
  useWorkspacePluginComposerSelection
} from './plugin-composer-selection'
import { usePluginComposerOptionSync } from '@/components/native-chat/session/options/structured/use-plugin-composer-option-sync'
import type {
  SessionOptionDescriptor,
  SessionOptionsSurface
} from '../../../../../shared/native-chat/input/native-chat-session-options'
import type {
  PluginComposerSelection,
  PluginComposerSelectionSnapshot
} from '../../../../../shared/plugins/contributions/plugin-composer-selection'

describe('useWorkspacePluginComposerSelection', () => {
  let listener: ((snapshot: PluginComposerSelectionSnapshot) => void) | null = null
  const composerSelectionState = vi.fn<() => Promise<PluginComposerSelectionSnapshot>>()
  const resolveComposerSelection = vi.fn<() => Promise<PluginComposerSelection | null>>()

  beforeEach(() => {
    resetPluginComposerSelectionWatchForTests()
    listener = null
    composerSelectionState.mockReset()
    resolveComposerSelection.mockReset()
    composerSelectionState.mockResolvedValue({
      version: 0,
      selections: {},
      hasResolverHook: false
    })
    resolveComposerSelection.mockResolvedValue(null)
    Object.defineProperty(window, 'api', {
      configurable: true,
      value: {
        plugins: {
          composerSelectionState,
          resolveComposerSelection,
          onComposerSelectionChanged: (cb: (snapshot: PluginComposerSelectionSnapshot) => void) => {
            listener = cb
            return () => {
              if (listener === cb) {
                listener = null
              }
            }
          }
        }
      }
    })
  })

  afterEach(() => {
    cleanup()
    resetPluginComposerSelectionWatchForTests()
  })

  it('keeps a same-participant policy during refresh but clears it when participants change', async () => {
    resolveComposerSelection.mockResolvedValueOnce({ agent: 'codex', model: 'gpt-5.4' })
    const { result } = renderHook(() =>
      useWorkspacePluginComposerSelection({ workspaceId: 'ws-1' })
    )
    act(() =>
      listener?.({ version: 1, resolverGeneration: 1, hasResolverHook: true, selections: {} })
    )
    await waitFor(() => expect(result.current?.agent).toBe('codex'))
    resolveComposerSelection.mockImplementation(() => new Promise(() => undefined))
    act(() =>
      listener?.({ version: 2, resolverGeneration: 1, hasResolverHook: true, selections: {} })
    )
    expect(result.current?.agent).toBe('codex')
    act(() =>
      listener?.({ version: 3, resolverGeneration: 2, hasResolverHook: true, selections: {} })
    )
    expect(result.current).toBeNull()
  })
})

it('rechecks a changed policy and rejects a stale context before issuing a send', async () => {
  let finish!: (value: PluginComposerSelection | null) => void
  const resolve = vi
    .fn()
    .mockImplementationOnce(
      () =>
        new Promise((done) => {
          finish = done
        })
    )
    .mockResolvedValue({ mode: 'enforce', allow: ['codex'] })
  Object.defineProperty(window, 'api', {
    configurable: true,
    value: { plugins: { resolveComposerSelection: resolve } }
  })
  usePluginComposerSelectionStore.setState({
    snapshot: { version: 1, selections: {}, hasResolverHook: true }
  })
  const { result, rerender, unmount } = renderHook(
    ({ workspaceId }) => usePluginComposerSendGuard({ workspaceId }, 'claude', { current: true }),
    { initialProps: { workspaceId: 'one' } }
  )
  const pending = result.current('claude')
  usePluginComposerSelectionStore.setState({
    snapshot: { version: 2, selections: {}, hasResolverHook: true }
  })
  finish({ mode: 'observe', allow: ['claude'] })
  expect((await pending)()).toBe(false)
  expect((await result.current('codex'))()).toBe(true)
  const ready = await result.current('codex')
  usePluginComposerSelectionStore.setState({
    snapshot: {
      version: 3,
      selections: { 'local.0xrouter': { one: { mode: 'enforce', allow: ['claude'] } } },
      hasResolverHook: false
    }
  })
  expect(ready()).toBe(false)
  expect((await result.current('codex'))()).toBe(false)
  const previous = result.current
  rerender({ workspaceId: 'two' })
  expect((await previous('codex'))()).toBe(false)
  unmount()
  resetPluginComposerSelectionWatchForTests()
})

it('leaves advisory and disabled policy unrestricted', async () => {
  usePluginComposerSelectionStore.setState({
    snapshot: {
      version: 3,
      hasResolverHook: false,
      selections: { 'local.0xrouter': { one: { mode: 'observe', allow: ['codex'] } } }
    }
  })
  const { result, unmount } = renderHook(() =>
    usePluginComposerSendGuard({ workspaceId: 'one' }, 'claude', { current: true })
  )
  expect((await result.current('claude'))()).toBe(true)
  usePluginComposerSelectionStore.setState({
    snapshot: { version: 4, hasResolverHook: false, selections: {} }
  })
  expect((await result.current('claude'))()).toBe(true)
  unmount()
  expect((await result.current('claude'))()).toBe(true)
  resetPluginComposerSelectionWatchForTests()
})

it('refuses a send when the host reports unstable policy', async () => {
  Object.defineProperty(window, 'api', {
    configurable: true,
    value: {
      plugins: {
        resolveComposerSelection: async () => {
          throw new Error('COMPOSER_SELECTION_UNSTABLE')
        }
      }
    }
  })
  usePluginComposerSelectionStore.setState({
    snapshot: { version: 1, selections: {}, hasResolverHook: true }
  })
  const { result, unmount } = renderHook(() =>
    usePluginComposerSendGuard({ workspaceId: 'one' }, 'claude', { current: true })
  )
  expect((await result.current('claude'))()).toBe(false)
  unmount()
  resetPluginComposerSelectionWatchForTests()
})

it('keeps an explicitly targeted send valid across an active-agent switch', async () => {
  usePluginComposerSelectionStore.setState({
    snapshot: {
      version: 1,
      hasResolverHook: false,
      selections: { 'local.0xrouter': { one: { mode: 'enforce', allow: ['codex'] } } }
    }
  })
  const alive = { current: true }
  const { result, rerender, unmount } = renderHook(
    ({ activeAgent }) => usePluginComposerSendGuard({ workspaceId: 'one' }, activeAgent, alive),
    { initialProps: { activeAgent: 'claude' } }
  )
  const previous = result.current
  rerender({ activeAgent: 'codex' })
  expect((await previous('codex', true))()).toBe(true)
  expect((await previous('claude', false))()).toBe(false)
  unmount()
  resetPluginComposerSelectionWatchForTests()
})

it('does not restrict an implicit send across an agent switch in advisory mode', async () => {
  usePluginComposerSelectionStore.setState({
    snapshot: {
      version: 1,
      hasResolverHook: false,
      selections: { 'local.0xrouter': { one: { mode: 'observe', allow: ['codex'] } } }
    }
  })
  const alive = { current: true }
  const { result, rerender, unmount } = renderHook(
    ({ activeAgent }) => usePluginComposerSendGuard({ workspaceId: 'one' }, activeAgent, alive),
    { initialProps: { activeAgent: 'claude' } }
  )
  const previous = result.current
  rerender({ activeAgent: 'codex' })
  expect((await previous('claude', false))()).toBe(true)
  unmount()
  resetPluginComposerSelectionWatchForTests()
})

it('keeps manual options after an agent switch until the plugin policy changes', async () => {
  const setOption = vi.fn(async () => ({ snapshot: [] }))
  const surface: SessionOptionsSurface = {
    getSnapshot: () => [],
    setOption,
    invokeAction: async () => ({ snapshot: [] }),
    subscribe: () => () => {}
  }
  const optionSnapshot: SessionOptionDescriptor[] = [
    {
      id: 'model',
      label: 'Model',
      valueSource: 'reported',
      transport: 'agent-session',
      settable: true,
      kind: {
        type: 'select',
        currentValue: 'manual-b',
        choices: [
          { value: 'policy-a', label: 'A' },
          { value: 'manual-b', label: 'B' },
          { value: 'policy-c', label: 'C' }
        ]
      }
    }
  ]
  const initialPolicy: PluginComposerSelection = {
    agent: 'codex',
    model: 'policy-a',
    mode: 'observe'
  }
  const { rerender, unmount } = renderHook(
    ({ pluginSelection, manualPolicyOverride }) =>
      usePluginComposerOptionSync({
        activeAgent: 'codex',
        pluginSelection,
        manualPolicyOverride,
        optionsSurface: surface,
        optionSnapshot
      }),
    { initialProps: { pluginSelection: initialPolicy, manualPolicyOverride: true } }
  )
  expect(setOption).not.toHaveBeenCalled()
  rerender({
    pluginSelection: { ...initialPolicy, model: 'policy-c' },
    manualPolicyOverride: false
  })
  await waitFor(() => expect(setOption).toHaveBeenCalledWith('model', 'policy-c'))
  unmount()
})
