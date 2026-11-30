import { expect, it } from 'vitest'
import type { ResumeCandidate } from '../tree/native-chat-resume-on-restart-grouping'
import type { RestartContinuationOutcome } from '../runs/native-chat-restart-continuation-outcomes'
import {
  nextResumeRun,
  settleResumeRunAction,
  type ResumeRun
} from '../runs/native-chat-resume-run'
import { resumeRunFailures } from '../runs/native-chat-resume-run-view'
import { resumeToastView } from './native-chat-resume-toast-view'

const chat = (sessionId: string): ResumeCandidate => ({
  sessionId,
  workspaceId: 'example-workspace',
  agent: 'claude',
  trigger: 'update',
  latestPrompt: 'Example prompt',
  recordedAt: 1
})

/** Chat a keeps resuming; the action that took chat b has answered with `outcome`. */
function bAnswered(outcome: RestartContinuationOutcome['outcome'] | 'skipped'): ResumeRun {
  const joined = nextResumeRun(nextResumeRun(null, [chat('a')], 1, 'user'), [chat('b')], 2, 'user')
  return outcome === 'skipped'
    ? settleResumeRunAction(joined, new Set(['b']), new Set(['b']), new Set(['b']), [])
    : settleResumeRunAction(joined, new Set(['b']), new Set(['b']), new Set(), [
        { sessionId: 'b', outcome }
      ])
}

function rowB(run: ResumeRun, offered: readonly ResumeCandidate[] = [chat('a'), chat('b')]) {
  const view = resumeToastView(run, offered, resumeRunFailures(run, []))
  expect(view.phase).toBe('resuming')
  return view.rows.find((row) => row.candidate.sessionId === 'b')
}

// Mid-run, a chat whose action already answered must read exactly as it will once the run settles.
it('shows an answered chat the way the settled run will, while another chat still resumes', () => {
  // Maybe delivered: a failure to check, never a bare Resume that could send it twice.
  expect(rowB(bAnswered('unknown'))).toMatchObject({
    state: 'needs-you',
    failure: { outcome: 'unconfirmed' }
  })
  expect(rowB(bAnswered('pending'))?.failure?.outcome).toBe('unconfirmed')
  // Refused with no failure on file: open only, as in a settled run.
  expect(rowB(bAnswered('refused'))).toMatchObject({ state: 'needs-you', openOnly: true })
  expect(rowB(bAnswered('continued'))?.state).toBe('resumed')
  // Skipped by the host and still offered: an ordinary row the person can resume again.
  const skipped = rowB(bAnswered('skipped'))
  expect(skipped).toMatchObject({ state: 'needs-you' })
  expect(skipped?.failure).toBeUndefined()
  expect(skipped?.openOnly).toBeUndefined()
})

it('keeps a chat left for the person resumable while other chats resume', () => {
  const run = nextResumeRun(null, [chat('a')], 1, 'launch')
  const view = resumeToastView(run, [chat('a'), chat('waits')], new Map())
  expect(view.rows.find((row) => row.candidate.sessionId === 'waits')?.state).toBe('needs-you')
})
