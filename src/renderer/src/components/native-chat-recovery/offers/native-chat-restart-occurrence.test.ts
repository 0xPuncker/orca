import { beforeEach, expect, it, vi } from 'vitest'
import type { ResumeCandidate, ResumeFailure } from '../tree/native-chat-resume-on-restart-grouping'
import type { RestartContinuationBatchResult } from '../runs/native-chat-restart-continuation-chunks'
import type * as HostOffer from './native-chat-restart-host-offer'
import type * as Chunks from '../runs/native-chat-restart-continuation-chunks'
import { startRestartContinue } from './native-chat-restart-action-turn'

const sent: string[][] = []
let reply: (result: RestartContinuationBatchResult) => void = () => {}
/** Each host action's own reply, by the chats it sent, so overlapping actions answer in any order. */
const replyTo = new Map<string, (result: RestartContinuationBatchResult) => void>()
/** Each host action's publish hook, by the chats it sent, to deliver its host snapshot. */
const publishTo = new Map<string, Parameters<typeof Chunks.continueRestartChunks>[2]['publish']>()
const markUnsentTo = new Map<
  string,
  Parameters<typeof Chunks.continueRestartChunks>[2]['markUnsent']
>()
let hostReads = 0
let hostUnreachable = false
/** Set to hold host reads until released. */
let readGate: Promise<void> | null = null

vi.mock('../runs/native-chat-restart-continuation-chunks', async (actual) => ({
  ...(await actual<typeof Chunks>()),
  continueRestartChunks: (
    _target: unknown,
    ids: readonly string[],
    owner: Parameters<typeof Chunks.continueRestartChunks>[2]
  ) => {
    sent.push([...ids])
    publishTo.set(ids.join(','), owner.publish)
    markUnsentTo.set(ids.join(','), owner.markUnsent)
    return new Promise<RestartContinuationBatchResult>((resolve) => {
      reply = resolve
      replyTo.set(ids.join(','), resolve)
    })
  }
}))
vi.mock('../runs/native-chat-resume-run-status-watch', () => ({
  watchResumeRunStatus: () => () => {},
  createResumeRunStatusWatch: () => ({ watch: () => {}, release: () => {} })
}))
const dismissed: (readonly string[] | undefined)[] = []
let dismissReply: () => void = () => {}
vi.mock('./native-chat-restart-host-offer', async (actual) => ({
  ...(await actual<typeof HostOffer>()),
  readRestartHostOffer: async () => {
    hostReads += 1
    await readGate
    return hostUnreachable
      ? { candidates: [], failed: [], available: false }
      : { candidates: offered, failed: hostFailed, available: true }
  },
  dismissRestartHostOffer: (_target: unknown, ids?: readonly string[]) => {
    dismissed.push(ids)
    return new Promise((resolve) => {
      dismissReply = () => resolve({ candidates: [], failed: [], listedAt: 1 })
    })
  }
}))
vi.mock('./native-chat-remote-restart-offer', () => ({
  createRemoteRestartOfferLifecycle: () => ({
    dispose: () => {},
    observeRuntimeStatus: () => {}
  }),
  readDesktopCreatedChatIds: async () => new Set<string>()
}))
vi.mock('./native-chat-resume-offered-chat-watch', () => ({
  createOfferedChatWatch: () => ({ sync: () => {}, release: () => {} })
}))
vi.mock('@/runtime/native-chat/status/structured-agent-session-status-feed', () => ({
  getStructuredAgentSessionStatusFeed: () => undefined
}))
vi.mock('./native-chat-launch-resume-decision', () => ({
  markNativeChatLaunchResumeDecided: () => {}
}))

const chat = (sessionId: string): ResumeCandidate => ({
  sessionId,
  workspaceId: 'example-workspace',
  agent: 'claude',
  trigger: 'update',
  latestPrompt: 'Example prompt',
  recordedAt: 1
})
let offered: ResumeCandidate[] = []
let hostFailed: ResumeFailure[] = []
const refusal = (sessionId: string): ResumeFailure => ({
  ...chat(sessionId),
  failedAt: 2,
  outcome: 'refused',
  reason: 'example'
})

async function occurrence() {
  const { createNativeChatRestartOccurrence } = await import('./native-chat-restart-occurrence')
  const store = createNativeChatRestartOccurrence({ kind: 'local' }, 'local', new Set())
  await store.readNativeChatRestartOffer()
  return store
}

beforeEach(() => {
  sent.length = 0
  dismissed.length = 0
  replyTo.clear()
  publishTo.clear()
  hostReads = 0
  offered = [chat('a'), chat('b'), chat('failed')]
  hostFailed = []
  hostUnreachable = false
  readGate = null
  markUnsentTo.clear()
  vi.useRealTimers()
})

it('sends a chat once when Retry is activated again before its action settles', async () => {
  const store = await occurrence()
  void store.continueNativeChatRestartOffer(['failed'])
  void store.continueNativeChatRestartOffer(['failed'])
  void store.continueNativeChatRestartOffer(['b', 'failed'])

  expect(sent).toEqual([['failed'], ['b']])
  store.dispose()
})

const answered = (ids: readonly string[]): RestartContinuationBatchResult => ({
  attempted: [...ids],
  continued: ids.map((sessionId) => ({ sessionId, outcome: 'continued' as const })),
  skipped: new Set()
})

it("resumes a second chat while the first chat's start has not answered", async () => {
  const store = await occurrence()
  // Chat a's host action stays open (a slow cold start): the person resumes chat b meanwhile.
  const first = store.continueNativeChatRestartOffer(['a'])
  const second = store.continueNativeChatRestartOffer(['b'])
  expect(sent).toEqual([['a'], ['b']])
  expect(store.getNativeChatRestartResuming()).toEqual(['a', 'b'])

  // b answers first: it settles on its own while a keeps resuming.
  replyTo.get('b')!(answered(['b']))
  await second
  const midway = store.getNativeChatRestartRun()
  expect(midway?.inFlight).toBe(true)
  expect(store.getNativeChatRestartResuming()).toEqual(['a'])
  expect(
    midway?.entries.map((entry) => [
      entry.candidate.sessionId,
      entry.observedStatus?.restartResume?.phase
    ])
  ).toEqual([
    ['a', undefined],
    ['b', 'continued']
  ])

  replyTo.get('a')!(answered(['a']))
  await first
  const run = store.getNativeChatRestartRun()
  expect(run?.inFlight).toBe(false)
  expect(run?.entries.map((entry) => entry.candidate.sessionId)).toEqual(['a', 'b'])
  expect(run?.continued).toEqual([
    { sessionId: 'b', outcome: 'continued' },
    { sessionId: 'a', outcome: 'continued' }
  ])
  expect(store.getNativeChatRestartResuming()).toEqual([])
  store.dispose()
})

it('never lets an older overlapping answer undo a newer one, and re-reads once idle', async () => {
  const store = await occurrence()
  const first = store.continueNativeChatRestartOffer(['a'])
  const second = store.continueNativeChatRestartOffer(['b'])
  // b's answer is the newer host snapshot: b is gone and now fails.
  publishTo.get('b')!({
    candidates: [chat('a')],
    failed: [{ ...chat('b'), failedAt: 2, outcome: 'refused', reason: 'example' }],
    listedAt: 2
  })
  // a's answer was taken earlier, before b was consumed: it still offers b and knows no failure.
  publishTo.get('a')!({ candidates: [chat('b')], failed: [], listedAt: 3 })
  const shown = store.getNativeChatRestartOffer()
  expect(shown.candidates.map((row) => row.sessionId)).toEqual(['failed'])
  expect(shown.failed.map((row) => row.sessionId)).toEqual(['b'])

  const readsBefore = hostReads
  replyTo.get('b')!(answered(['b']))
  await second
  expect(hostReads).toBe(readsBefore)
  offered = [chat('failed')]
  replyTo.get('a')!(answered(['a']))
  await first
  // The last overlapping action settles with one authoritative read of the host.
  expect(hostReads).toBe(readsBefore + 1)
  expect(store.getNativeChatRestartOffer().candidates.map((row) => row.sessionId)).toEqual([
    'failed'
  ])
  store.dispose()
})

it('sends only chats the run can track, so it never settles while one is in flight', async () => {
  const store = await occurrence()
  void store.continueNativeChatRestartOffer(['a'])
  expect(startRestartContinue(store, ['not-offered'])).toBe('busy')
  void store.continueNativeChatRestartOffer(['b', 'not-offered'])
  expect(sent).toEqual([['a'], ['b']])
  store.dispose()
})

it('reports to the person once the last overlapping action settles, not before', async () => {
  const {
    consumeNativeChatResumeOnRestartDialogRequest,
    getNativeChatResumeOnRestartDialogRequest
  } = await import('../dialogs/native-chat-resume-on-restart-dialog')
  const store = await occurrence()
  const first = store.continueNativeChatRestartOffer(['a'])
  const second = store.continueNativeChatRestartOffer(['b'])
  consumeNativeChatResumeOnRestartDialogRequest('local')
  replyTo.get('b')!(answered(['b']))
  await second
  expect(getNativeChatResumeOnRestartDialogRequest('local')).toBe(false)
  replyTo.get('a')!(answered(['a']))
  await first
  expect(getNativeChatResumeOnRestartDialogRequest('local')).toBe(true)
  store.dispose()
})

it('re-reads the host after an overlap even when the first re-read is lost', async () => {
  const store = await occurrence()
  const first = store.continueNativeChatRestartOffer(['a'])
  const second = store.continueNativeChatRestartOffer(['b'])
  replyTo.get('b')!(answered(['b']))
  await second
  hostUnreachable = true
  const readsBefore = hostReads
  replyTo.get('a')!(answered(['a']))
  await first
  expect(hostReads).toBe(readsBefore + 1)

  // The obligation outlives the failed read: the next settle at idle reads again and publishes.
  hostUnreachable = false
  offered = [chat('later')]
  const third = store.continueNativeChatRestartOffer(['failed'])
  replyTo.get('failed')!(answered(['failed']))
  await third
  expect(hostReads).toBe(readsBefore + 2)
  expect(store.getNativeChatRestartOffer().candidates.map((row) => row.sessionId)).toEqual([
    'later'
  ])
  store.dispose()
})

it('keeps every unsent mark when overlapping actions both lose their reply', async () => {
  const store = await occurrence()
  void store.continueNativeChatRestartOffer(['a'])
  void store.continueNativeChatRestartOffer(['b'])
  markUnsentTo.get('a')!(['a'], 5)
  markUnsentTo.get('b')!(['b'], 6)
  // A fresh host read still offers both: neither may come back as a plain Resume.
  await store.readNativeChatRestartOffer()
  const shown = store.getNativeChatRestartOffer()
  expect(shown.candidates.map((row) => row.sessionId)).toEqual(['failed'])
  expect(shown.failed.map((row) => [row.sessionId, row.outcome])).toEqual([
    ['a', 'unconfirmed'],
    ['b', 'unconfirmed']
  ])
  store.dispose()
})

it('never sends again a chat a reply said continued, may have continued, or left open only', async () => {
  const store = await occurrence()
  const first = store.continueNativeChatRestartOffer(['a', 'b', 'failed'])
  replyTo.get('a,b,failed')!({
    attempted: ['a', 'b', 'failed'],
    continued: [
      { sessionId: 'a', outcome: 'continued' },
      { sessionId: 'b', outcome: 'unknown' },
      { sessionId: 'failed', outcome: 'refused' }
    ],
    skipped: new Set()
  })
  await first
  // The host still lists all three, with no failure filed for the refusal.
  expect(startRestartContinue(store, ['a'])).toBe('busy')
  expect(startRestartContinue(store, ['b'])).toBe('busy')
  expect(startRestartContinue(store, ['failed'])).toBe('busy')
  expect(sent).toEqual([['a', 'b', 'failed']])
  store.dispose()
})

it('never offers again a chat that may have continued once a later run replaces its run', async () => {
  const store = await occurrence()
  const first = store.continueNativeChatRestartOffer(['a'])
  replyTo.get('a')!({
    attempted: ['a'],
    continued: [{ sessionId: 'a', outcome: 'unknown' }],
    skipped: new Set()
  })
  await first
  // Another chat's resume replaces the settled run, which forgets a's outcome.
  const second = store.continueNativeChatRestartOffer(['b'])
  replyTo.get('b')!(answered(['b']))
  await second
  // The host still lists a: it reads as unconfirmed, and Resume never sends it again.
  await store.readNativeChatRestartOffer()
  expect(
    store.getNativeChatRestartOffer().failed.map((row) => [row.sessionId, row.outcome])
  ).toEqual([['a', 'unconfirmed']])
  expect(startRestartContinue(store, ['a'])).toBe('busy')
  expect(sent).toEqual([['a'], ['b']])
  store.dispose()
})

it('never offers again a chat that continued once its summary is closed', async () => {
  const store = await occurrence()
  const first = store.continueNativeChatRestartOffer(['a'])
  replyTo.get('a')!(answered(['a']))
  await first
  store.markFinishedNativeChatRestartRunShown(store.getNativeChatRestartRun()!)
  store.releaseFinishedNativeChatRestartRun()
  expect(store.getNativeChatRestartRun()).toBeNull()
  // A host that still lists a (its record not yet retired) must not get it back as an offer.
  await store.readNativeChatRestartOffer()
  expect(store.getNativeChatRestartOffer().candidates.map((row) => row.sessionId)).toEqual([
    'b',
    'failed'
  ])
  expect(startRestartContinue(store, ['a'])).toBe('busy')
  expect(sent).toEqual([['a']])
  store.dispose()
})

function closeSummary(store: Awaited<ReturnType<typeof occurrence>>): void {
  store.markFinishedNativeChatRestartRunShown(store.getNativeChatRestartRun()!)
  store.releaseFinishedNativeChatRestartRun()
}

it('keeps a lost reply marked when the renderer becomes idle before the host releases its reservation', async () => {
  const store = await occurrence()
  const first = store.continueNativeChatRestartOffer(['a'])
  const second = store.continueNativeChatRestartOffer(['b'])
  // The transport lost A's reply while the host still holds its cut.
  offered = [chat('failed')]
  markUnsentTo.get('a')!(['a'], 5)
  replyTo.get('a')!({
    attempted: ['a'],
    continued: [{ sessionId: 'a', outcome: 'unknown' }],
    skipped: new Set()
  })
  await first
  replyTo.get('b')!(answered(['b']))
  await second
  closeSummary(store)
  // The idle reconciliation omitted A, but the same cut is listed when its reservation expires.
  offered = [chat('a'), chat('failed')]
  await store.readNativeChatRestartOffer()
  expect(startRestartContinue(store, ['a'])).toBe('busy')
  expect(sent).toEqual([['a'], ['b']])
  store.dispose()
})

it('keeps a retried failure that may have continued out of Retry after its summary closes', async () => {
  offered = [chat('b')]
  hostFailed = [refusal('a'), refusal('c')]
  const store = await occurrence()
  const first = store.continueNativeChatRestartOffer(['a'])
  replyTo.get('a')!({
    attempted: ['a'],
    continued: [{ sessionId: 'a', outcome: 'unknown' }],
    skipped: new Set()
  })
  await first
  // c's reply is lost on the way back: it may have continued too.
  const second = store.continueNativeChatRestartOffer(['c'])
  markUnsentTo.get('c')!(['c'], 5_000)
  replyTo.get('c')!({ attempted: ['c'], continued: [], skipped: new Set() })
  await second
  closeSummary(store)
  // The host still lists both under their old, retryable failure.
  await store.readNativeChatRestartOffer()
  expect(
    store.getNativeChatRestartOffer().failed.map((row) => [row.sessionId, row.outcome])
  ).toEqual([
    ['a', 'unconfirmed'],
    ['c', 'unconfirmed']
  ])
  expect(startRestartContinue(store, ['a'])).toBe('busy')
  expect(startRestartContinue(store, ['c'])).toBe('busy')
  expect(sent).toEqual([['a'], ['c']])
  store.dispose()
})

it('keeps a continued chat hidden until the host stops listing it, then offers it if listed anew', async () => {
  const store = await occurrence()
  const first = store.continueNativeChatRestartOffer(['a'])
  replyTo.get('a')!(answered(['a']))
  await first
  closeSummary(store)
  // No clock is compared: while the host still lists a, as an offer or a failure, it stays hidden.
  hostFailed = [refusal('a')]
  await store.readNativeChatRestartOffer()
  expect(store.getNativeChatRestartOffer().candidates.map((row) => row.sessionId)).toEqual([
    'b',
    'failed'
  ])
  expect(store.getNativeChatRestartOffer().failed).toEqual([])
  expect(startRestartContinue(store, ['a'])).toBe('busy')
  // Once the host stops listing it, the mark ends; a later offer of a is the host's new fact.
  offered = [chat('b')]
  hostFailed = []
  await store.readNativeChatRestartOffer()
  offered = [chat('a'), chat('b')]
  await store.readNativeChatRestartOffer()
  expect(store.getNativeChatRestartOffer().candidates.map((row) => row.sessionId)).toEqual([
    'a',
    'b'
  ])
  expect(startRestartContinue(store, ['a'])).toBe('accepted')
  store.dispose()
})

it('shows a chat that may have continued as one unconfirmed row when the host lists it twice', async () => {
  const store = await occurrence()
  const first = store.continueNativeChatRestartOffer(['a'])
  replyTo.get('a')!({
    attempted: ['a'],
    continued: [{ sessionId: 'a', outcome: 'pending' }],
    skipped: new Set()
  })
  await first
  // The host lists a as an offer and as an older retryable failure at once.
  hostFailed = [refusal('a')]
  await store.readNativeChatRestartOffer()
  const shown = store.getNativeChatRestartOffer()
  expect(shown.candidates.map((row) => row.sessionId)).toEqual(['b', 'failed'])
  expect(shown.failed.map((row) => [row.sessionId, row.outcome])).toEqual([['a', 'unconfirmed']])
  expect(startRestartContinue(store, ['a'])).toBe('busy')
  store.dispose()
})

it("keeps a launch follow's unsent mark when it is lost before any host answer", async () => {
  const { createNativeChatRestartOccurrence } = await import('./native-chat-restart-occurrence')
  const store = createNativeChatRestartOccurrence({ kind: 'local' }, 'local', new Set())
  const launch = store.continueNativeChatRestartOffer(['a'], 'launch', [chat('a')])
  await vi.waitFor(() => expect(sent).toEqual([['a']]))
  markUnsentTo.get('a')!(['a'], 5)
  replyTo.get('a')!({ attempted: ['a'], continued: [], skipped: new Set() })
  await launch
  await store.readNativeChatRestartOffer()
  expect(
    store.getNativeChatRestartOffer().failed.map((row) => [row.sessionId, row.outcome])
  ).toEqual([['a', 'unconfirmed']])
  store.dispose()
})

it('never admits an offer the host also lists as a failure a retry cannot help', async () => {
  hostFailed = [{ ...refusal('a'), retryable: false }]
  const store = await occurrence()
  expect(startRestartContinue(store, ['a'])).toBe('busy')
  expect(sent).toEqual([])
  store.dispose()
})

it("keeps a lost reply's mark while the host only omits the chat it is still holding", async () => {
  const store = await occurrence()
  const first = store.continueNativeChatRestartOffer(['a'])
  markUnsentTo.get('a')!(['a'], 5)
  // The action's own answer omits a while the host still holds its reservation.
  publishTo.get('a')!({ candidates: [chat('b'), chat('failed')], failed: [], listedAt: 3 })
  replyTo.get('a')!({ attempted: ['a'], continued: [], skipped: new Set() })
  await first
  // The reservation rolls back: a later full read lists a again, and it must stay unconfirmed.
  await store.readNativeChatRestartOffer()
  const shown = store.getNativeChatRestartOffer()
  expect(shown.candidates.map((row) => row.sessionId)).toEqual(['b', 'failed'])
  expect(shown.failed.map((row) => [row.sessionId, row.outcome])).toEqual([['a', 'unconfirmed']])
  expect(startRestartContinue(store, ['a'])).toBe('busy')
  store.dispose()
})

it("keeps a launch follow's mark when the answer it republishes predates the chat", async () => {
  offered = [chat('b')]
  const store = await occurrence()
  const launch = store.continueNativeChatRestartOffer(['a'], 'launch', [chat('a')])
  await vi.waitFor(() => expect(sent).toEqual([['a']]))
  markUnsentTo.get('a')!(['a'], 5)
  replyTo.get('a')!({ attempted: ['a'], continued: [], skipped: new Set() })
  await launch
  offered = [chat('a'), chat('b')]
  await store.readNativeChatRestartOffer()
  expect(
    store.getNativeChatRestartOffer().failed.map((row) => [row.sessionId, row.outcome])
  ).toEqual([['a', 'unconfirmed']])
  expect(startRestartContinue(store, ['a'])).toBe('busy')
  store.dispose()
})

it('leaves a report closed during the closing re-read closed', async () => {
  const {
    consumeNativeChatResumeOnRestartDialogRequest,
    getNativeChatResumeOnRestartDialogRequest
  } = await import('../dialogs/native-chat-resume-on-restart-dialog')
  const store = await occurrence()
  const first = store.continueNativeChatRestartOffer(['a'])
  const second = store.continueNativeChatRestartOffer(['b'])
  replyTo.get('b')!(answered(['b']))
  await second
  let release: () => void = () => {}
  readGate = new Promise((resolve) => {
    release = resolve
  })
  replyTo.get('a')!(answered(['a']))
  await vi.waitFor(() => expect(store.getNativeChatRestartRun()?.inFlight).toBe(false))
  // The person views and closes the finished report while the re-read is out.
  store.markFinishedNativeChatRestartRunShown(store.getNativeChatRestartRun()!)
  store.releaseFinishedNativeChatRestartRun()
  consumeNativeChatResumeOnRestartDialogRequest('local')
  release()
  await first
  expect(getNativeChatResumeOnRestartDialogRequest('local')).toBe(false)
  store.dispose()
})

it('drops a chat its overlapping action skipped once the run settles', async () => {
  const store = await occurrence()
  const first = store.continueNativeChatRestartOffer(['a'])
  const second = store.continueNativeChatRestartOffer(['b'])
  replyTo.get('b')!({ attempted: ['b'], continued: [], skipped: new Set(['b']) })
  await second
  replyTo.get('a')!({
    attempted: ['a'],
    continued: [{ sessionId: 'a', outcome: 'refused' }],
    skipped: new Set()
  })
  await first
  const run = store.getNativeChatRestartRun()
  expect(run?.entries.map((entry) => entry.candidate.sessionId)).toEqual(['a'])
  expect(run?.continued).toEqual([{ sessionId: 'a', outcome: 'refused' }])
  store.dispose()
})

it('reports earlier successes after a retry settles', async () => {
  const store = await occurrence()
  const first = store.continueNativeChatRestartOffer(['a', 'b', 'failed'])
  reply({
    attempted: ['a', 'b', 'failed'],
    continued: [
      { sessionId: 'a', outcome: 'continued' },
      { sessionId: 'b', outcome: 'continued' },
      { sessionId: 'failed', outcome: 'refused' }
    ],
    skipped: new Set()
  })
  await first

  // The host filed a failure for the refusal, which is what makes it retryable.
  offered = []
  hostFailed = [refusal('failed')]
  await store.readNativeChatRestartOffer()
  const retry = store.continueNativeChatRestartOffer(['failed'])
  reply({
    attempted: ['failed'],
    continued: [{ sessionId: 'failed', outcome: 'continued' }],
    skipped: new Set()
  })
  await retry

  const run = store.getNativeChatRestartRun()
  expect(sent).toEqual([['a', 'b', 'failed'], ['failed']])
  expect(run?.entries.map((entry) => entry.candidate.sessionId)).toEqual(['a', 'b', 'failed'])
  expect(run?.continued?.map((entry) => entry.outcome)).toEqual([
    'continued',
    'continued',
    'continued'
  ])
  store.dispose()
})

it('lets neither a dismissal nor a resume start while the other is in flight', async () => {
  const store = await occurrence()
  const resume = store.continueNativeChatRestartOffer(['failed'])
  void store.dismissNativeChatRestartOffer(['b'])
  expect(dismissed).toEqual([])
  reply({
    attempted: ['failed'],
    continued: [{ sessionId: 'failed', outcome: 'continued' }],
    skipped: new Set()
  })
  await resume
  expect(store.getNativeChatRestartRun()?.continued).toEqual([
    { sessionId: 'failed', outcome: 'continued' }
  ])

  const dismissal = store.dismissNativeChatRestartOffer(['b'])
  void store.continueNativeChatRestartOffer(['a'])
  expect(sent).toEqual([['failed']])
  dismissReply()
  await dismissal
  store.dispose()
})

it("follows the host's own launch action once the action in flight settles", async () => {
  const store = await occurrence()
  const dismissal = store.dismissNativeChatRestartOffer(['b'])
  const launch = store.continueNativeChatRestartOffer(['a'], 'launch', [chat('a')])
  await Promise.resolve()
  expect(sent).toEqual([])
  dismissReply()
  await dismissal
  await vi.waitFor(() => expect(sent).toEqual([['a']]))
  reply({
    attempted: ['a'],
    continued: [{ sessionId: 'a', outcome: 'continued' }],
    skipped: new Set()
  })
  await launch
  expect(store.getNativeChatRestartRun()?.continued).toEqual([
    { sessionId: 'a', outcome: 'continued' }
  ])
  store.dispose()
})

it("keeps a user resume's results when the host's launch action follows it", async () => {
  const store = await occurrence()
  const resume = store.continueNativeChatRestartOffer(['b'])
  const launch = store.continueNativeChatRestartOffer(['a'], 'launch', [chat('a')])
  expect(sent).toEqual([['b']])
  reply({
    attempted: ['b'],
    continued: [{ sessionId: 'b', outcome: 'continued' }],
    skipped: new Set()
  })
  await resume
  await vi.waitFor(() => expect(sent).toEqual([['b'], ['a']]))
  reply({
    attempted: ['a'],
    continued: [{ sessionId: 'a', outcome: 'continued' }],
    skipped: new Set()
  })
  await launch
  const run = store.getNativeChatRestartRun()
  expect(run?.entries.map((entry) => entry.candidate.sessionId)).toEqual(['b', 'a'])
  expect(run?.continued?.map((entry) => entry.outcome)).toEqual(['continued', 'continued'])
  store.dispose()
})

it('follows a waiting launch action even when another action takes the turn first', async () => {
  const store = await occurrence()
  const first = store.dismissNativeChatRestartOffer(['b'])
  const launch = store.continueNativeChatRestartOffer(['a'], 'launch', [chat('a')])
  let second: Promise<void> = Promise.resolve()
  const handoff = first.then(() => {
    second = store.dismissNativeChatRestartOffer(['c'])
  })
  dismissReply()
  await handoff
  expect(dismissed).toEqual([['b'], ['c']])
  expect(sent).toEqual([])
  dismissReply()
  await second
  await vi.waitFor(() => expect(sent).toEqual([['a']]))
  reply({
    attempted: ['a'],
    continued: [{ sessionId: 'a', outcome: 'continued' }],
    skipped: new Set()
  })
  await launch
  expect(store.getNativeChatRestartRun()?.continued).toEqual([
    { sessionId: 'a', outcome: 'continued' }
  ])
  store.dispose()
})

it('lets a waiting launch action return when the occurrence is disposed', async () => {
  const store = await occurrence()
  void store.dismissNativeChatRestartOffer(['b'])
  const launch = store.continueNativeChatRestartOffer(['a'], 'launch', [chat('a')])
  store.dispose()
  await launch
  expect(sent).toEqual([])
})

it('reports a Resume refused while a dismissal holds the turn with no running row', async () => {
  const store = await occurrence()
  const dismissal = store.dismissNativeChatRestartOffer(['b'])
  expect(store.getNativeChatRestartRun()).toBeNull()
  expect(startRestartContinue(store, ['a'])).toBe('busy')
  expect(sent).toEqual([])
  dismissReply()
  await dismissal
  // Refused, not queued: nothing is sent once the dismissal settles.
  await Promise.resolve()
  expect(sent).toEqual([])
  store.dispose()
})

it("accepts a chat's Resume once and another chat's beside it", async () => {
  const store = await occurrence()
  expect(startRestartContinue(store, ['a'])).toBe('accepted')
  expect(sent).toEqual([['a']])
  expect(startRestartContinue(store, ['a'])).toBe('busy')
  expect(startRestartContinue(store, ['b'])).toBe('accepted')
  expect(sent).toEqual([['a'], ['b']])
  // The host files a failure for a's refusal, so a retry can help.
  publishTo.get('a')!({ candidates: [chat('b')], failed: [refusal('a')], listedAt: 2 })
  replyTo.get('a')!({
    attempted: ['a'],
    continued: [{ sessionId: 'a', outcome: 'refused' }],
    skipped: new Set()
  })
  await vi.waitFor(() => expect(store.getNativeChatRestartResuming()).toEqual(['b']))
  // A chat whose action answered can be retried while another chat still resumes.
  expect(startRestartContinue(store, ['a'])).toBe('accepted')
  expect(sent).toEqual([['a'], ['b'], ['a']])
  expect(store.getNativeChatRestartResuming()).toEqual(['a', 'b'])
  store.dispose()
})

it('has nothing to send for an empty selection and refuses a disposed occurrence', async () => {
  const store = await occurrence()
  expect(startRestartContinue(store, [])).toBe('gone')
  store.dispose()
  expect(startRestartContinue(store, ['a'])).toBe('busy')
  expect(sent).toEqual([])
})
