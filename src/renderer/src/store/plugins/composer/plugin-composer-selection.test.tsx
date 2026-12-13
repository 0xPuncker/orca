// @vitest-environment happy-dom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  resetPluginComposerSelectionWatchForTests,
  useWorkspacePluginComposerSelection
} from './plugin-composer-selection'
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

