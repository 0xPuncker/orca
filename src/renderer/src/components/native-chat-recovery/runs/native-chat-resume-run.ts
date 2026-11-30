import type { ResumeCandidate } from '../tree/native-chat-resume-on-restart-grouping'
import type { RestartContinuationOutcome } from './native-chat-restart-continuation-outcomes'
import type { AgentSessionStatusSummary } from '../../../../../shared/agent-session/agent-session-wire'

export type ResumeRunHostStatus = Pick<
  AgentSessionStatusSummary,
  'restartResume' | 'hostExecutionPhase'
>

/** Who started a run: this launch's "resume automatically" preference, or the user's own click. */
export type ResumeRunStarter = 'launch' | 'user'

export type ResumeRunEntry = Readonly<{
  candidate: ResumeCandidate
  observedStatus?: ResumeRunHostStatus
  /** Its action already answered while another action keeps the run in flight; the outcome is in
   *  `observedStatus`, and `skipped` there means it leaves the run when the run settles. */
  settled?: true
}>

/** Selection and history belong to this window; live progress and failures belong to the host. */
export type ResumeRun = Readonly<{
  startedAt: number
  startedBy: ResumeRunStarter
  entries: readonly ResumeRunEntry[]
  /** While any action is in flight. Overlapping actions share the run; each settles its own chats. */
  inFlight: boolean
  continued?: readonly RestartContinuationOutcome[]
  finishedViewShown?: boolean
  /** While a retry is in flight: chats earlier runs resumed that it does not retry. Settling folds
   *  them back into entries, so a settled run reads like any other. */
  resumedBefore?: readonly ResumeCandidate[]
}>

function progressRank(status: ResumeRunHostStatus | undefined): number {
  const phase = status?.restartResume?.phase
  if (phase === 'starting') {
    return status?.hostExecutionPhase === 'ready' ? 4 : 3
  }
  if (phase === 'queued') {
    return 2
  }
  if (phase === 'skipped') {
    return 1
  }
  return phase === 'continued' || phase === 'refused' || phase === 'unconfirmed' ? 5 : 0
}

/** Clearing live fields cannot undo progress this action already showed. `indices` limits the check to entries an update touched. */
export function observeResumeRun(
  run: ResumeRun,
  statusFor: (sessionId: string) => ResumeRunHostStatus | undefined,
  indices: Iterable<number> = run.entries.keys()
): ResumeRun {
  if (!run.inFlight) {
    return run
  }
  let entries: ResumeRun['entries'][number][] | null = null
  for (const index of indices) {
    const entry = run.entries[index]
    if (!entry || entry.settled) {
      continue
    }
    const status = statusFor(entry.candidate.sessionId)
    if (progressRank(status) <= progressRank(entry.observedStatus)) {
      continue
    }
    entries ??= [...run.entries]
    entries[index] = {
      ...entry,
      observedStatus: {
        restartResume: status?.restartResume,
        hostExecutionPhase: status?.hostExecutionPhase
      }
    }
  }
  return entries ? { ...run, entries } : run
}

export function resumeRunInFlight(run: ResumeRun | null): boolean {
  return run?.inFlight ?? false
}

export function isResumeRunPendingPhase(
  phase: NonNullable<ResumeRunHostStatus['restartResume']>['phase'] | undefined
): boolean {
  return phase === undefined || phase === 'queued' || phase === 'starting'
}

export function isResumeRunSessionStarting(run: ResumeRun | null, sessionId: string): boolean {
  if (!run?.inFlight) {
    return false
  }
  const entry = run.entries.find(({ candidate }) => candidate.sessionId === sessionId)
  return (
    entry !== undefined &&
    !entry.settled &&
    entry.candidate.surface !== 'terminal' &&
    isResumeRunPendingPhase(entry.observedStatus?.restartResume?.phase)
  )
}

export function beginResumeRun(
  candidates: readonly ResumeCandidate[],
  now: number,
  startedBy: ResumeRunStarter
): ResumeRun {
  return {
    startedAt: now,
    startedBy,
    entries: candidates.map((candidate) => ({ candidate })),
    inFlight: true
  }
}

/** A retry replaces a settled run; what earlier runs already resumed stays reported unless retried.
 *  An action begun while another is in flight joins its run, so neither chat waits on the other. */
export function nextResumeRun(
  previous: ResumeRun | null,
  candidates: readonly ResumeCandidate[],
  now: number,
  startedBy: ResumeRunStarter
): ResumeRun {
  if (previous?.inFlight) {
    return joinResumeRun(previous, candidates)
  }
  const next = beginResumeRun(candidates, now, startedBy)
  if (!previous) {
    return next
  }
  const retried = new Set(candidates.map((candidate) => candidate.sessionId))
  const continued = new Set(
    previous.inFlight
      ? []
      : previous.continued
          ?.filter((entry) => entry.outcome === 'continued')
          .map((entry) => entry.sessionId)
  )
  const carried = new Map<string, ResumeCandidate>()
  for (const candidate of [
    ...(previous.resumedBefore ?? []),
    ...previous.entries
      .map((entry) => entry.candidate)
      .filter((candidate) => continued.has(candidate.sessionId))
  ]) {
    if (!retried.has(candidate.sessionId)) {
      carried.set(candidate.sessionId, candidate)
    }
  }
  return carried.size > 0 ? { ...next, resumedBefore: [...carried.values()] } : next
}

/** Adds an overlapping action's chats to the run in flight. A chat an earlier action already
 *  answered for starts over; its old outcome no longer describes it. */
function joinResumeRun(run: ResumeRun, candidates: readonly ResumeCandidate[]): ResumeRun {
  const joining = new Map(candidates.map((candidate) => [candidate.sessionId, candidate]))
  const entries = run.entries.map((entry) => {
    const candidate = joining.get(entry.candidate.sessionId)
    if (!candidate) {
      return entry
    }
    joining.delete(entry.candidate.sessionId)
    return { candidate }
  })
  const retried = new Set(candidates.map((candidate) => candidate.sessionId))
  const resumedBefore = run.resumedBefore?.filter((candidate) => !retried.has(candidate.sessionId))
  return {
    startedAt: run.startedAt,
    startedBy: run.startedBy,
    entries: [...entries, ...[...joining.values()].map((candidate) => ({ candidate }))],
    inFlight: true,
    ...(run.continued
      ? { continued: run.continued.filter((entry) => !retried.has(entry.sessionId)) }
      : {}),
    ...(resumedBefore && resumedBefore.length > 0 ? { resumedBefore } : {})
  }
}

/** Each chat belongs to one action at a time: a chat already resuming is never sent again, while
 *  another chat's resume goes out beside it. */
export function unsentResumeIds(
  run: ResumeRun | null,
  sessionIds: readonly string[]
): readonly string[] {
  const pending = new Set(resumeRunPendingIds(run))
  return [...new Set(sessionIds)].filter((sessionId) => !pending.has(sessionId))
}

/** The action's reply: what it skipped leaves the run, and earlier successes rejoin it. */
export function settledResumeRun(
  run: ResumeRun,
  attempted: ReadonlySet<string>,
  skipped: ReadonlySet<string>,
  continued: readonly RestartContinuationOutcome[]
): ResumeRun {
  return settleResumeRunAction(
    run,
    new Set(run.entries.map((entry) => entry.candidate.sessionId)),
    attempted,
    skipped,
    continued
  )
}

function settledPhase(
  outcome: RestartContinuationOutcome['outcome'] | undefined
): NonNullable<ResumeRunHostStatus['restartResume']>['phase'] {
  return outcome === 'continued' ? 'continued' : outcome === 'refused' ? 'refused' : 'unconfirmed'
}

/**
 * One action's reply. While another action still holds chats of the run, only this action's
 * chats settle: each shows its outcome at once. The last reply settles the run: what any action
 * skipped leaves it, and earlier successes rejoin it.
 */
export function settleResumeRunAction(
  run: ResumeRun,
  selection: ReadonlySet<string>,
  attempted: ReadonlySet<string>,
  skipped: ReadonlySet<string>,
  continued: readonly RestartContinuationOutcome[]
): ResumeRun {
  const kept = (sessionId: string) => attempted.has(sessionId) && !skipped.has(sessionId)
  const mine = (entry: ResumeRunEntry) => !entry.settled && selection.has(entry.candidate.sessionId)
  const othersInFlight = run.entries.some((entry) => !entry.settled && !mine(entry))
  if (othersInFlight) {
    const outcomes = new Map(continued.map((entry) => [entry.sessionId, entry.outcome]))
    return {
      ...run,
      entries: run.entries.map((entry) => {
        if (!mine(entry)) {
          return entry
        }
        const { sessionId } = entry.candidate
        const phase = kept(sessionId) ? settledPhase(outcomes.get(sessionId)) : 'skipped'
        return {
          ...entry,
          observedStatus: { ...entry.observedStatus, restartResume: { phase } },
          settled: true
        }
      }),
      continued: [...(run.continued ?? []), ...continued]
    }
  }
  const { resumedBefore = [], ...rest } = run
  return {
    ...rest,
    entries: [
      ...resumedBefore.map((candidate) => ({ candidate })),
      ...run.entries.flatMap(({ settled, ...entry }) => {
        const stays = settled
          ? entry.observedStatus?.restartResume?.phase !== 'skipped'
          : kept(entry.candidate.sessionId)
        return stays ? [entry] : []
      })
    ],
    inFlight: false,
    continued: [
      ...resumedBefore.map((candidate) => ({
        sessionId: candidate.sessionId,
        outcome: 'continued' as const
      })),
      ...(run.continued ?? []),
      ...continued
    ]
  }
}

const NONE: readonly string[] = []
/** Keep each selection protected until its action's authoritative reply has been published. */
export function resumeRunPendingIds(run: ResumeRun | null): readonly string[] {
  return run?.inFlight
    ? run.entries.filter((entry) => !entry.settled).map((entry) => entry.candidate.sessionId)
    : NONE
}

/** Drops dismissed chats from a settled run; no ids means every chat was dismissed. */
export function withoutResumeRunSessions(
  run: ResumeRun,
  sessionIds: readonly string[] | undefined
): ResumeRun | null {
  if (sessionIds === undefined) {
    return null
  }
  const dismissed = new Set(sessionIds)
  const entries = run.entries.filter((entry) => !dismissed.has(entry.candidate.sessionId))
  if (entries.length === 0) {
    return null
  }
  return {
    ...run,
    entries,
    continued: run.continued?.filter((entry) => !dismissed.has(entry.sessionId))
  }
}
