import { expect, it, vi } from 'vitest'
import { callStructuredAgentSession } from '@/runtime/native-chat/requests/structured-agent-session-call'
import { createNativeChatRestartOccurrence } from './native-chat-restart-occurrence'
import { startRestartContinue } from './native-chat-restart-action-turn'
import type { ResumeCandidate } from '../tree/native-chat-resume-on-restart-grouping'

vi.mock('@/runtime/native-chat/requests/structured-agent-session-call', () => ({
  callStructuredAgentSession: vi.fn()
}))
vi.mock('./native-chat-launch-resume-decision', () => ({
  markNativeChatLaunchResumeDecided: () => {}
}))
vi.mock('@/runtime/native-chat/status/structured-agent-session-status-feed', () => ({
  getStructuredAgentSessionStatusFeed: () => ({
    subscribe: () => () => {},
    activate: () => () => {},
    getSnapshot: () => new Map()
  })
}))

function cut(sessionId: string): ResumeCandidate {
  return {
    sessionId,
    workspaceId: 'example-workspace',
    agent: 'claude',
    trigger: 'update',
    latestPrompt: 'Resume this work',
    recordedAt: 1
  }
}

it('keeps an unconfirmed continuation open-only after an idle omission and a missing dismissal receipt', async () => {
  const a = cut('a')
  const b = cut('b')
  let sessions = [a, b]
  const requests: unknown[] = []
  const first = Promise.withResolvers<unknown>()
  const second = Promise.withResolvers<unknown>()
  vi.mocked(callStructuredAgentSession).mockImplementation(async (_target, method, params) => {
    if (method === 'agentSession.restartContinue') {
      requests.push(params)
      return requests.length === 1 ? first.promise : second.promise
    }
    if (method === 'agentSession.restartResumable') {
      return { sessions }
    }
    if (method === 'agentSession.restartResumableDismiss') {
      return {}
    }
    throw new Error(`Unexpected method ${method}`)
  })
  const store = createNativeChatRestartOccurrence({ kind: 'local' }, 'local', new Set())
  try {
    await store.readNativeChatRestartOffer()
    const resumeA = store.continueNativeChatRestartOffer(['a'])
    const resumeB = store.continueNativeChatRestartOffer(['b'])
    const expectedRequests = [{ sessionIds: ['a'] }, { sessionIds: ['b'] }]
    expect(requests).toEqual(expectedRequests)
    // The request reached the host. Its reservation still omits A when both local actions finish.
    sessions = []
    first.reject(new Error('Connection closed'))
    await resumeA
    second.resolve({ sessions, continued: [{ sessionId: 'b', outcome: 'continued' }] })
    await resumeB
    store.markFinishedNativeChatRestartRunShown(store.getNativeChatRestartRun()!)
    store.releaseFinishedNativeChatRestartRun()

    sessions = [a]
    await store.readNativeChatRestartOffer()
    expect(startRestartContinue(store, ['a'])).toBe('busy')
    await store.dismissNativeChatRestartOffer(['a'])
    expect(startRestartContinue(store, ['a'])).toBe('busy')
    expect(store.getNativeChatRestartOffer().failed).toMatchObject([
      { sessionId: 'a', outcome: 'unconfirmed' }
    ])
    expect(requests).toEqual(expectedRequests)
  } finally {
    store.dispose()
  }
})
