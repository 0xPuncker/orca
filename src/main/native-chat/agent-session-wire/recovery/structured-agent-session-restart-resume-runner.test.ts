import { expect, it } from 'vitest'
import {
  resumeStructuredAgentSessionsFromRestart,
  STRUCTURED_AGENT_SESSION_RESUME_IN_PROGRESS,
  StructuredAgentSessionResumeAdmission,
  type StructuredAgentSessionResumeRunnerDeps
} from './structured-agent-session-restart-resume-runner'
import type { StructuredAgentSessionResumeCandidate } from './structured-agent-session-restart-resume-set'

function candidate(sessionId: string): StructuredAgentSessionResumeCandidate {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the runner reads only sessionId and activity.
  return { sessionId } as StructuredAgentSessionResumeCandidate
}

// Windows resume one chat while another is still starting; the host must let both run, one owner per chat.
it('runs two overlapping resume actions side by side, each owning only its own chat', async () => {
  const admission = new StructuredAgentSessionResumeAdmission(2)
  const started: string[] = []
  let releaseA: () => void = () => {}
  const deps: StructuredAgentSessionResumeRunnerDeps = {
    admission,
    consumeMarker: async () => true,
    resume: (sessionId) => {
      started.push(sessionId)
      // Chat a's provider is slow to take its continuation; b's answers at once.
      return sessionId === 'a'
        ? new Promise<void>((resolve) => {
            releaseA = resolve
          })
        : Promise.resolve()
    }
  }

  const first = resumeStructuredAgentSessionsFromRestart(deps, [candidate('a')], 'window-1:first')
  await Promise.resolve()
  expect(admission.liveOwner('a')).toBe('window-1:first')

  const second = await resumeStructuredAgentSessionsFromRestart(
    deps,
    [candidate('b')],
    'window-1:second'
  )
  expect(second).toEqual([{ sessionId: 'b', outcome: 'resumed' }])
  expect(started).toEqual(['a', 'b'])
  expect(admission.liveOwner('a')).toBe('window-1:first')

  // The same chat stays exclusive: a repeat names the action that holds it.
  const repeat = await resumeStructuredAgentSessionsFromRestart(
    deps,
    [candidate('a')],
    'window-1:repeat'
  )
  expect(repeat).toEqual([
    {
      sessionId: 'a',
      outcome: 'refused',
      reason: STRUCTURED_AGENT_SESSION_RESUME_IN_PROGRESS,
      owner: 'window-1:first'
    }
  ])

  releaseA()
  expect(await first).toEqual([{ sessionId: 'a', outcome: 'resumed' }])
  expect(admission.liveOwner('a')).toBeNull()
})
