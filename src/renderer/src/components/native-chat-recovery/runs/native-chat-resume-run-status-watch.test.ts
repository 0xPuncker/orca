import { expect, it, vi } from 'vitest'
import type { ResumeCandidate } from '../tree/native-chat-resume-on-restart-grouping'
import type { StructuredAgentSessionStatusChange } from '@/runtime/native-chat/status/structured-agent-session-status-dispatch'
import { nextResumeRun, type ResumeRun } from './native-chat-resume-run'
import { watchResumeRunStatus } from './native-chat-resume-run-status-watch'

const statuses = new Map<string, { restartResume: { phase: 'starting' } }>()
let notify: (change: StructuredAgentSessionStatusChange) => void = () => {}
vi.mock('@/runtime/native-chat/status/structured-agent-session-status-feed', () => ({
  getStructuredAgentSessionStatusFeed: () => ({
    subscribe: (listener: typeof notify) => {
      notify = listener
      return () => {}
    },
    activate: () => () => {},
    getSnapshot: () => statuses
  })
}))

const chat = (sessionId: string): ResumeCandidate => ({
  sessionId,
  workspaceId: 'example-workspace',
  agent: 'claude',
  trigger: 'update',
  latestPrompt: 'Example prompt',
  recordedAt: 1
})

it('follows a chat that joined the run after the watch indexed it', () => {
  let run: ResumeRun = nextResumeRun(null, [chat('a')], 1, 'user')
  const release = watchResumeRunStatus(
    () => run,
    (next) => {
      run = next
    }
  )
  statuses.set('a', { restartResume: { phase: 'starting' } })
  notify(new Set(['a']))
  expect(run.entries[0]?.observedStatus?.restartResume?.phase).toBe('starting')

  // Same start time, one more chat: the index must be rebuilt, or b's progress is lost.
  run = nextResumeRun(run, [chat('b')], 2, 'user')
  statuses.set('b', { restartResume: { phase: 'starting' } })
  notify(new Set(['b']))
  expect(run.entries[1]?.observedStatus?.restartResume?.phase).toBe('starting')
  release()
})
