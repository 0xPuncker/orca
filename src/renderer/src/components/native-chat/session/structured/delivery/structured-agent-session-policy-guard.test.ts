import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  mocks,
  SESSION,
  target,
  flush,
  sendCalls
} from './structured-agent-session-message-sender.test-fixture'
import { noteStructuredAgentSessionFence } from './structured-agent-session-send-attempt'
import {
  resetStructuredAgentSessionSendsForTests,
  sendStructuredAgentSessionMessage
} from './structured-agent-session-message-sender'

beforeEach(() => {
  vi.useFakeTimers()
  mocks.call.mockReset()
  mocks.handBack.mockClear()
  mocks.compatible.mockResolvedValue(undefined)
  noteStructuredAgentSessionFence(SESSION, 4)
})
afterEach(() => {
  resetStructuredAgentSessionSendsForTests()
  vi.useRealTimers()
})

it('returns the draft if policy changes after resolution and before the RPC', async () => {
  let allow = true
  const pending = sendStructuredAgentSessionMessage({
    sessionId: SESSION,
    target,
    text: 'still here',
    canIssue: async () => {
      void Promise.resolve().then(() => {
        allow = false
      })
      return () => allow
    }
  })!
  await flush()
  expect(await pending.outcome).toBe('returned')
  expect(sendCalls()).toBe(0)
  expect(mocks.handBack).toHaveBeenCalledOnce()
})
