import { expect, it } from 'vitest'
import {
  beginResumeRun,
  isResumeRunSessionStarting,
  nextResumeRun,
  observeResumeRun,
  resumeRunPendingIds,
  settleResumeRunAction,
  settledResumeRun,
  unsentResumeIds
} from './native-chat-resume-run'
import type { ResumeCandidate } from '../tree/native-chat-resume-on-restart-grouping'

it('detects only chats still pending in the active resume run', () => {
  const chat: ResumeCandidate = {
    sessionId: 'chat-a',
    workspaceId: 'example-workspace',
    agent: 'codex',
    trigger: 'quit',
    latestPrompt: 'Example prompt',
    recordedAt: 1
  }
  const run = beginResumeRun(
    [
      chat,
      { ...chat, sessionId: 'chat-b' },
      { ...chat, sessionId: 'terminal-c', surface: 'terminal' }
    ],
    2,
    'launch'
  )
  const observed = observeResumeRun(run, (id) =>
    id === 'chat-b' ? { restartResume: { phase: 'continued' } } : undefined
  )

  expect(isResumeRunSessionStarting(observed, 'chat-a')).toBe(true)
  expect(isResumeRunSessionStarting(observed, 'chat-b')).toBe(false)
  expect(isResumeRunSessionStarting(observed, 'terminal-c')).toBe(false)
  expect(isResumeRunSessionStarting(observed, 'unrelated')).toBe(false)
  expect(isResumeRunSessionStarting({ ...observed, inFlight: false }, 'chat-a')).toBe(false)
})

const candidate = (sessionId: string): ResumeCandidate => ({
  sessionId,
  workspaceId: 'example-workspace',
  agent: 'claude',
  trigger: 'update',
  latestPrompt: 'Example prompt',
  recordedAt: 1
})

it('never sends a chat already resuming, but sends another chat beside it', () => {
  const first = nextResumeRun(null, [candidate('failed')], 3, 'user')

  expect(unsentResumeIds(null, ['failed', 'failed'])).toEqual(['failed'])
  expect(unsentResumeIds(first, ['failed'])).toEqual([])
  expect(unsentResumeIds(first, ['other', 'failed'])).toEqual(['other'])
  expect(unsentResumeIds({ ...first, inFlight: false }, ['failed'])).toEqual(['failed'])
})

it('joins an overlapping action to the run in flight and settles each action on its own', () => {
  const first = nextResumeRun(null, [candidate('a')], 1, 'launch')
  const joined = nextResumeRun(first, [candidate('b')], 2, 'user')
  expect(joined.startedAt).toBe(1)
  expect(joined.startedBy).toBe('launch')
  expect(joined.entries.map((entry) => entry.candidate.sessionId)).toEqual(['a', 'b'])

  const bSettled = settleResumeRunAction(joined, new Set(['b']), new Set(['b']), new Set(), [
    { sessionId: 'b', outcome: 'refused' }
  ])
  expect(bSettled.inFlight).toBe(true)
  expect(resumeRunPendingIds(bSettled)).toEqual(['a'])
  expect(bSettled.entries[1]).toMatchObject({
    settled: true,
    observedStatus: { restartResume: { phase: 'refused' } }
  })
  // A settled chat keeps its outcome; a stale status frame cannot move it back to starting.
  expect(
    observeResumeRun(bSettled, () => ({ restartResume: { phase: 'starting' } })).entries[1]
  ).toBe(bSettled.entries[1])

  // Retrying b while a still resumes restarts b in place and drops its old outcome.
  const retried = nextResumeRun(bSettled, [candidate('b')], 3, 'user')
  expect(retried.entries[1]).toEqual({ candidate: candidate('b') })
  expect(retried.continued).toEqual([])
  expect(resumeRunPendingIds(retried)).toEqual(['a', 'b'])

  const aSettled = settleResumeRunAction(retried, new Set(['a']), new Set(['a']), new Set(), [
    { sessionId: 'a', outcome: 'continued' }
  ])
  const done = settleResumeRunAction(aSettled, new Set(['b']), new Set(['b']), new Set(), [
    { sessionId: 'b', outcome: 'continued' }
  ])
  expect(done.inFlight).toBe(false)
  expect(done.entries.map((entry) => entry.candidate.sessionId)).toEqual(['a', 'b'])
  expect(done.entries.some((entry) => 'settled' in entry)).toBe(false)
  expect(done.continued).toEqual([
    { sessionId: 'a', outcome: 'continued' },
    { sessionId: 'b', outcome: 'continued' }
  ])
})

it('keeps chats an earlier run resumed in the report when a retry replaces the run', () => {
  const settled = settledResumeRun(
    beginResumeRun([candidate('a'), candidate('b'), candidate('failed')], 1, 'launch'),
    new Set(['a', 'b', 'failed']),
    new Set(),
    [
      { sessionId: 'a', outcome: 'continued' },
      { sessionId: 'b', outcome: 'continued' },
      { sessionId: 'failed', outcome: 'refused' }
    ]
  )
  const retry = nextResumeRun(settled, [candidate('failed')], 2, 'user')
  expect(retry.entries.map((entry) => entry.candidate.sessionId)).toEqual(['failed'])
  expect(retry.resumedBefore?.map((row) => row.sessionId)).toEqual(['a', 'b'])

  const done = settledResumeRun(retry, new Set(['failed']), new Set(), [
    { sessionId: 'failed', outcome: 'continued' }
  ])
  expect(done.resumedBefore).toBeUndefined()
  expect(done.entries.map((entry) => entry.candidate.sessionId)).toEqual(['a', 'b', 'failed'])
  expect(done.continued?.every((entry) => entry.outcome === 'continued')).toBe(true)

  // A retry the host skips still leaves the earlier successes as a settled run.
  const skipped = settledResumeRun(retry, new Set(), new Set(['failed']), [])
  expect(skipped.entries.map((entry) => entry.candidate.sessionId)).toEqual(['a', 'b'])
})
