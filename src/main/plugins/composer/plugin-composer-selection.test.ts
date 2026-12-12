import { parsePluginManifest } from '../../../shared/plugins/manifest/plugin-manifest'
import { pluginHookParticipants } from '../hooks/plugin-hook-participants'
import type { ValidDiscoveredPlugin } from '../discovery/plugin-discovery'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { PluginComposerSelectionState } from './plugin-composer-selection-state'
import { executePluginHostCall } from '../workers/host-api/plugin-host-methods'
import type { PluginHostServices } from '../workers/host-api/plugin-host-method-bindings'
import {
  PLUGIN_COMPOSER_DEFAULT_KEY,
  resolvePushedComposerSelection
} from '../../../shared/plugins/contributions/plugin-composer-selection'
import { setPluginHookRunner } from '../hooks/plugin-hook-dispatch'
import { runPluginHookChain } from '../../../shared/plugins/workers/plugin-hook-chain'
import { resolvePluginComposerSelectionForRequest } from '../../ipc/plugins/plugin-composer-selection-ipc'

function fakeServices(state: PluginComposerSelectionState, revision = 'rev-1'): PluginHostServices {
  return {
    resolveActiveWorktreeContext: async () => null,
    listWorktreeTerminals: async () => [],
    listAgentStatuses: () => [],
    sendTerminalText: async () => ({ accepted: false }),
    dispatchPluginNotification: async () => ({ delivered: false }),
    storage: {
      get: () => undefined,
      set: () => ({ ok: true }),
      delete: () => undefined,
      keys: () => []
    },
    secrets: {
      get: () => ({ ok: true, value: null }),
      set: () => ({ ok: true }),
      delete: () => undefined,
      protection: () => 'unavailable'
    },
    settings: {
      getAll: () => ({}),
      set: () => ({ ok: true })
    },
    composer: {
      setSelection: (pluginId, workspaceId, patch) =>
        state.setSelection(pluginId, revision, workspaceId, patch),
      clearSelection: (pluginId, workspaceId) =>
        state.clearSelection(pluginId, revision, workspaceId),
      refresh: () => state.refresh()
    }
  }
}

afterEach(() => {
  setPluginHookRunner(null)
})

describe('plugin composer selection host API gating and state', () => {
  it('enforces approval, composer:write capability, worker-only surface, and strict params', async () => {
    const state = new PluginComposerSelectionState()
    const audit = { record: vi.fn(async () => undefined) }
    const services = fakeServices(state)

    const unapproved = await executePluginHostCall({
      pluginId: 'local.0xrouter',
      method: 'composer.setSelection',
      params: { workspaceId: 'ws-1', agent: 'codex' },
      surface: 'worker',
      grantedCapabilities: null,
      services,
      audit
    })
    expect(unapproved).toMatchObject({ ok: false, code: 'consent_required' })

    const missingCap = await executePluginHostCall({
      pluginId: 'local.0xrouter',
      method: 'composer.setSelection',
      params: { workspaceId: 'ws-1', agent: 'codex' },
      surface: 'worker',
      grantedCapabilities: ['workspace:read'],
      services,
      audit
    })
    expect(missingCap).toMatchObject({ ok: false, code: 'capability_denied' })

    const wrongSurface = await executePluginHostCall({
      pluginId: 'local.0xrouter',
      method: 'composer.setSelection',
      params: { workspaceId: 'ws-1', agent: 'codex' },
      surface: 'panel',
      grantedCapabilities: ['composer:write'],
      services,
      audit
    })
    expect(wrongSurface).toMatchObject({ ok: false, code: 'not_permitted' })

    const unknownField = await executePluginHostCall({
      pluginId: 'local.0xrouter',
      method: 'composer.setSelection',
      params: { workspaceId: 'ws-1', agent: 'codex', bogus: true },
      surface: 'worker',
      grantedCapabilities: ['composer:write'],
      services,
      audit
    })
    expect(unknownField).toMatchObject({ ok: false, code: 'invalid_params' })

    const ok = await executePluginHostCall({
      pluginId: 'local.0xrouter',
      method: 'composer.setSelection',
      params: {
        workspaceId: 'identity:host/ws-1',
        agent: 'codex',
        model: 'gpt-5.4',
        effort: 'high',
        allow: ['codex', 'claude'],
        mode: 'enforce',
        reason: '0xRouter: claude cooling'
      },
      surface: 'worker',
      grantedCapabilities: ['composer:write'],
      services,
      audit
    })
    expect(ok).toEqual({ ok: true, value: { ok: true } })

    const resolved = resolvePushedComposerSelection(state.snapshot().selections, {
      workspaceId: 'repo::/tmp/ws-1',
      workspaceIdentityKey: 'host/ws-1'
    })
    expect(resolved).toEqual({
      pluginKey: 'local.0xrouter',
      agent: 'codex',
      model: 'gpt-5.4',
      effort: 'high',
      allow: ['codex', 'claude'],
      mode: 'enforce',
      reason: '0xRouter: claude cooling'
    })
  })

  it('prunes pushed selections and notifies listeners when a plugin is disabled or updated', async () => {
    const state = new PluginComposerSelectionState()
    const snapshots: ReturnType<PluginComposerSelectionState['snapshot']>[] = []
    state.onChanged((snap) => snapshots.push(snap))

    state.setSelection('local.0xrouter', 'rev-1', null, {
      agent: 'claude',
      model: 'claude-sonnet-4-6',
      effort: 'medium'
    })
    state.setSelection('local.0xrouter', 'rev-1', 'ws-1', {
      agent: 'codex',
      model: 'gpt-5.4',
      effort: 'high'
    })
    expect(
      state.snapshot().selections['local.0xrouter']?.[PLUGIN_COMPOSER_DEFAULT_KEY]?.agent
    ).toBe('claude')

    // Clear one workspace keeps global default.
    state.clearSelection('local.0xrouter', 'rev-1', 'ws-1')
    expect(
      resolvePushedComposerSelection(state.snapshot().selections, { workspaceId: 'ws-1' })?.agent
    ).toBe('claude')

    // Disabling the plugin prunes everything immediately and bumps version.
    const versionBeforePrune = state.snapshot().version
    state.reconcilePlugins(() => null, { hasHook: false, fingerprint: '' })
    expect(state.snapshot().selections).toEqual({})
    expect(state.snapshot().version).toBeGreaterThan(versionBeforePrune)
    expect(snapshots.at(-1)?.selections).toEqual({})
  })
})

describe('composer.selection.resolve pull hook dispatch and fail-open fallback', () => {
  it('resolves selection through composer.selection.resolve layered over pushed baseline', async () => {
    const state = new PluginComposerSelectionState()
    state.setSelection('local.0xrouter', 'rev-1', null, {
      agent: 'claude',
      model: 'claude-sonnet-4-6',
      mode: 'observe'
    })

    setPluginHookRunner({
      wants: (event) => event === 'composer.selection.resolve',
      run: (event, payload) =>
        runPluginHookChain({
          event,
          payload,
          participants: ['local.0xrouter'],
          invoke: async (_pluginKey, current) => ({
            decision: 'continue',
            payload: {
              ...(typeof current === 'object' && current !== null ? current : {}),
              agent: 'codex',
              model: 'gpt-5.4',
              effort: 'high',
              allow: ['codex', 'claude'],
              mode: 'enforce',
              reason: 'Group work policy'
            }
          }),
          log: () => undefined,
          now: () => 0
        })
    })

    const resolved = await resolvePluginComposerSelectionForRequest(
      { options: { composerSelection: state } },
      {
        workspaceId: 'repo::/work/app',
        hostId: 'local',
        path: '/work/app'
      }
    )
    expect(resolved).toEqual({
      pluginKey: 'local.0xrouter',
      agent: 'codex',
      model: 'gpt-5.4',
      effort: 'high',
      allow: ['codex', 'claude'],
      mode: 'enforce',
      reason: 'Group work policy'
    })
  })

  it('does not return a cleared baseline after an asynchronous hook', async () => {
    const state = new PluginComposerSelectionState()
    state.setSelection('local.0xrouter', 'rev-1', null, {
      agent: 'claude',
      mode: 'enforce',
      allow: ['claude']
    })
    let release!: () => void
    let started!: () => void
    const waiting = new Promise<void>((resolve) => {
      release = resolve
    })
    const began = new Promise<void>((resolve) => {
      started = resolve
    })
    setPluginHookRunner({
      wants: () => true,
      run: async (_event, payload) => {
        started()
        await waiting
        return { kind: 'continue', payload }
      }
    })
    const pending = resolvePluginComposerSelectionForRequest(
      { options: { composerSelection: state } },
      { workspaceId: 'ws-1' }
    )
    await began
    state.clearSelection('local.0xrouter', 'rev-1')
    release()
    expect(await pending).toBeNull()
  })

  it('signals unstable policy after every resolver snapshot changes', async () => {
    const state = new PluginComposerSelectionState()
    setPluginHookRunner({
      wants: () => true,
      run: async (_event, payload) => {
        state.refresh()
        return { kind: 'continue', payload }
      }
    })
    await expect(
      resolvePluginComposerSelectionForRequest(
        { options: { composerSelection: state } },
        { workspaceId: 'ws-1' }
      )
    ).rejects.toThrow('COMPOSER_SELECTION_UNSTABLE')
  })

  it('fails open to pushed baseline (or null) when hook throws, times out, or returns malformed data', async () => {
    const state = new PluginComposerSelectionState()
    const logs: string[] = []

    setPluginHookRunner({
      wants: (event) => event === 'composer.selection.resolve',
      run: (event, payload) =>
        runPluginHookChain({
          event,
          payload,
          participants: ['local.throwing', 'local.slow', 'local.malformed'],
          deadlineMs: 25,
          invoke: async (pluginKey) => {
            if (pluginKey === 'local.throwing') {
              throw new Error('policy file corrupted')
            }
            if (pluginKey === 'local.slow') {
              return new Promise(() => undefined)
            }
            return { decision: 'continue', payload: { agent: 12345 } }
          },
          log: (key, line) => logs.push(`${key}: ${line}`),
          now: () => 0
        })
    })

    const resolved = await resolvePluginComposerSelectionForRequest(
      { options: { composerSelection: state } },
      {
        workspaceId: 'repo::/work/app'
      }
    )
    expect(resolved).toBeNull()
    expect(logs.some((line) => line.includes('local.throwing'))).toBe(true)
    expect(logs.some((line) => line.includes('local.slow') && line.includes('timed out'))).toBe(
      true
    )
  })
})

describe('composer resolver approval boundary', () => {
  it('only dispatches to an approved plugin that declares composer:write', () => {
    const parsed = parsePluginManifest({
      manifestVersion: 2,
      id: 'composer-fixture',
      publisher: 'local',
      name: 'Composer fixture',
      version: '1.0.0',
      execution: 'trusted-worker',
      pluginApi: 1,
      engines: { orca: '>=1.4.260' },
      main: 'worker.js',
      contributes: { hooks: [{ event: 'composer.selection.resolve' }] },
      capabilities: [{ kind: 'composer:write' }]
    })
    expect(parsed.ok).toBe(true)
    if (!parsed.ok) {
      throw new Error(parsed.error)
    }
    const plugin: ValidDiscoveredPlugin = {
      pluginKey: 'local.composer-fixture',
      rootDir: '/fixture',
      manifest: parsed.manifest,
      consentFingerprint: 'reviewed',
      contentHash: null,
      isDev: true
    }
    const participants = (approved: boolean, capabilities = plugin.manifest.capabilities) =>
      pluginHookParticipants('composer.selection.resolve', {
        plugins: () => [{ ...plugin, manifest: { ...plugin.manifest, capabilities } }],
        isRuntimeApproved: () => approved
      })
    expect(participants(true)).toHaveLength(1)
    expect(participants(false)).toHaveLength(0)
    expect(participants(true, [])).toHaveLength(0)
  })
})

describe('pushed composer selection lifetime', () => {
  it('preserves explicit workspace clears and removes all entries on worker shutdown', () => {
    const state = new PluginComposerSelectionState()
    state.setSelection('local.router', 'rev-1', null, { agent: 'claude', model: 'model-a' })
    state.setSelection('local.router', 'rev-1', 'workspace-a', { agent: null, model: null })
    expect(
      resolvePushedComposerSelection(state.snapshot().selections, { workspaceId: 'workspace-a' })
    ).toBeNull()
    expect(
      resolvePushedComposerSelection(state.snapshot().selections, { workspaceId: 'workspace-b' })
        ?.agent
    ).toBe('claude')
    state.clearIfStopped('local.router', 'running')
    expect(state.snapshot().selections['local.router']).toBeDefined()
    state.clearIfStopped('local.router', 'restarting')
    expect(state.snapshot().selections).toEqual({})
  })
})

describe('resolver participant revisions', () => {
  it('changes only when the approved resolver set changes', () => {
    const state = new PluginComposerSelectionState()
    state.reconcilePlugins(() => null, { hasHook: true, fingerprint: 'first' })
    const generation = state.snapshot().resolverGeneration
    state.refresh()
    expect(state.snapshot().resolverGeneration).toBe(generation)
    state.reconcilePlugins(() => null, { hasHook: true, fingerprint: 'second' })
    expect(state.snapshot().resolverGeneration).toBe((generation ?? 0) + 1)
  })
})
