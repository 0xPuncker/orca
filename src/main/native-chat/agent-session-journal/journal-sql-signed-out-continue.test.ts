import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import {
  readClaudeFileWitness,
  rememberClaudeFileWitness
} from '../../providers/accounts/provider-live-usage-accounts'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ClaudeUsageLimits } from '../../claude/structured/journal/claude-usage-limits'
import { RateLimitService } from '../../rate-limits/service/rate-limit-service'
import {
  bindClaudeQuotaCut,
  forgetClaudeQuotaCut,
  reportClaudeQuotaCut
} from '../agent-session-wire/observations/structured-agent-session-claude-quota'
import { agentSessionFailureFact } from '../../../shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureWords } from '../../../shared/agent-session/failures/agent-session-failure-words'
import type { AgentJournalItemBody } from '../../../shared/agent-session/journal/agent-session-journal-types'
import {
  agentJournalItemKey,
  agentJournalSubmissionKey
} from '../../../shared/agent-session/journal/agent-session-journal-item-key'
import { agentSessionSendBodyFingerprint } from '../../../shared/agent-session/requests/structured-agent-session-send-mutation'
import { ensureAgentSessionAttachmentClaimTables } from '../agent-session-attachments/agent-session-attachment-claims'
import Database from '../../sqlite/sync-database'
import {
  usageLimitContinueMessageId,
  usageLimitContinueTag
} from '../agent-session-wire/recovery/structured-agent-session-usage-limit-chain'
import { applyJournalDomainDispatch } from './journal-domain-dispatch'
import { applyJournalDomainItem } from './journal-domain-item'
import { migrateJournalDomainSchema } from './journal-domain-schema'
import { applyJournalDomainSubmission } from './journal-domain-submission-admission'
import { JournalSqlScope } from './journal-sql-scope'
import { JournalSqlStatusContext } from './journal-sql-status-context'
import { readJournalSqlUsageLimitCut } from './journal-sql-status-cuts'
import {
  readJournalSqlSignedOutContinue,
  readJournalSqlSweepCut
} from './journal-sql-signed-out-continue'

const NOW = 1_800_000_000_000
const HOUR = 60 * 60_000
const target = { sessionId: 'chat-1', epoch: 'e' }
const facts = {
  identity: {
    ...target,
    workspaceId: 'workspace',
    hostId: 'host',
    agent: 'codex' as const,
    providerHandle: null
  }
}

let dir = ''
let db: Database

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'orca-signed-out-continue-'))
  db = new Database(join(dir, 'journal.db'))
  migrateJournalDomainSchema(db)
  ensureAgentSessionAttachmentClaimTables(db)
  db.prepare(
    `INSERT INTO journal_chat_state(workspace_id,session_id,epoch,last_sequence,highest_fence)
     VALUES('workspace','chat-1','e',10,1)`
  ).run()
})

afterEach(() => {
  db.close()
  rmSync(dir, { recursive: true, force: true })
})

const inWriter = (write: () => void) => {
  db.exec('BEGIN IMMEDIATE')
  write()
  db.exec('COMMIT')
}

function appendItem(
  itemId: string,
  body: AgentJournalItemBody,
  fence: number,
  turnItemId?: string
): string {
  const identity = { provider: 'codex' as const, threadId: 't', turnId: itemId, ordinal: 0 }
  inWriter(() =>
    applyJournalDomainItem(
      db,
      target,
      {
        kind: 'item',
        identity,
        body,
        options: {
          fence,
          turnScope: turnItemId ? { kind: 'turn', turnItemId } : { kind: 'thread' }
        }
      },
      NOW
    )
  )
  return agentJournalItemKey(identity)
}

function submit(
  clientMessageId: string,
  origin: 'host' | 'client',
  fence: number,
  state: 'accepted' | 'rejected',
  at: number
): void {
  const body = {
    kind: 'message' as const,
    role: 'user' as const,
    blocks: [{ type: 'text' as const, text: 'go' }]
  }
  inWriter(() => {
    applyJournalDomainSubmission(
      db,
      dir,
      target,
      {
        kind: 'submission',
        input: {
          clientMessageId,
          body,
          payloadFingerprint: agentSessionSendBodyFingerprint('chat-1', body),
          fence,
          handoverRecorded: true,
          origin,
          source: { kind: 'user' }
        }
      },
      facts,
      at
    )
    applyJournalDomainDispatch(
      db,
      target,
      {
        kind: 'dispatch',
        input:
          state === 'accepted'
            ? { clientMessageId, fence, state: 'accepted', providerIdentity: null }
            : {
                clientMessageId,
                fence,
                state: 'rejected',
                ...agentSessionFailureWords(agentSessionFailureFact('notSignedIn'), {
                  surface: 'rejection'
                })
              }
      },
      at
    )
  })
}

function appendFailedTurn(
  id: string,
  clientMessageId: string,
  fence: number,
  completedAt: number,
  failure: ReturnType<typeof agentSessionFailureFact>
): string {
  const turnItemId = appendItem(
    id,
    {
      kind: 'turn',
      turnId: id,
      userItemId: agentJournalSubmissionKey(clientMessageId),
      state: 'completed',
      outcome: 'failure',
      startedAt: completedAt - 400,
      completedAt
    },
    fence
  )
  appendItem(
    `status-${id}`,
    { kind: 'status', ...agentSessionFailureWords(failure, { surface: 'row' }), tone: 'error' },
    fence,
    turnItemId
  )
  return turnItemId
}

const readCuts = () => {
  const ctx = new JournalSqlStatusContext(new JournalSqlScope(db, target.sessionId, target.epoch))
  return {
    usageLimitCut: readJournalSqlUsageLimitCut(ctx),
    signedOutContinue: readJournalSqlSignedOutContinue(ctx)
  }
}

it('sees through signed-out host continues (failed turn, multi-hop, and refused submission) without leaking into usageLimitCut', () => {
  const resetsAt = NOW + 2 * HOUR
  submit('user-1', 'client', 1, 'accepted', NOW - 10_000)
  const turnItemId = appendFailedTurn(
    'turn-1',
    'user-1',
    1,
    NOW - 5_000,
    agentSessionFailureFact('usageLimitReached', { usageLimit: { resetsAt } })
  )
  const tag = usageLimitContinueTag({ turnItemId, resetsAt })
  expect(readCuts().usageLimitCut).toMatchObject({ turnItemId, resetsAt, chain: 0, fence: 1 })
  expect(readCuts().signedOutContinue).toBeNull()

  const continue1 = usageLimitContinueMessageId(NOW, tag, '0000000000000001')
  submit(continue1, 'host', 2, 'accepted', NOW)
  appendFailedTurn('turn-2', continue1, 2, NOW + 500, agentSessionFailureFact('notSignedIn'))
  expect(readCuts()).toEqual({
    usageLimitCut: null,
    signedOutContinue: {
      turnItemId,
      resetsAt,
      chain: 0,
      fence: 1,
      turnEndedAt: NOW - 5_000,
      signedOut: { at: NOW + 500, fence: 2 }
    }
  })

  const continue2 = usageLimitContinueMessageId(NOW + 2_000, tag, '0000000000000002')
  submit(continue2, 'host', 3, 'rejected', NOW + 2_000)
  expect(readCuts()).toEqual({
    usageLimitCut: null,
    signedOutContinue: {
      turnItemId,
      resetsAt,
      chain: 0,
      fence: 1,
      turnEndedAt: NOW - 5_000,
      signedOut: { at: NOW + 2_000, fence: 3 }
    }
  })

  submit('user-after', 'client', 3, 'accepted', NOW + 4_000)
  appendFailedTurn(
    'turn-user',
    'user-after',
    3,
    NOW + 4_500,
    agentSessionFailureFact('notSignedIn')
  )
  expect(readCuts()).toEqual({ usageLimitCut: null, signedOutContinue: null })
})

it('does not repeat request-boundary SQLite queries for healthy completed chats', () => {
  submit('healthy-1', 'client', 1, 'accepted', NOW)
  appendItem(
    'turn-healthy-1',
    {
      kind: 'turn',
      turnId: 'turn-healthy-1',
      userItemId: agentJournalSubmissionKey('healthy-1'),
      state: 'completed',
      outcome: 'success',
      startedAt: NOW,
      completedAt: NOW + 500
    },
    1
  )
  const countRows = (read: (ctx: JournalSqlStatusContext) => unknown) => {
    const scope = new JournalSqlScope(db, target.sessionId, target.epoch)
    read(new JournalSqlStatusContext(scope))
    return scope.work.rows
  }
  const baseRows = countRows(readJournalSqlUsageLimitCut)
  expect(countRows(readJournalSqlSweepCut)).toBe(baseRows)
})

it.each(['session', 'weekly'] as const)(
  'projects a named %s limit and ingests it for its launch account',
  async (window) => {
    vi.useFakeTimers()
    vi.setSystemTime(NOW - 10_000)
    const service = new RateLimitService()
    try {
      service.setProviderUsagePolicyResolver(() => 'enabled')
      let revision = 1
      let accountId = 'alice'
      service.setLiveUsageAccountResolver(() => ({
        account: { accountId, runtime: 'host', wslDistro: null },
        selectedOnHost: true,
        credentialRevision: revision
      }))
      const home = join(dir, 'claude')
      mkdirSync(home)
      writeFileSync(join(home, '.credentials.json'), '{}')
      const witness = await readClaudeFileWitness(home)
      if (!witness) {
        return
      }
      const report = service.bindClaudeRateLimits(home, 'alice')
      if (!report) {
        throw new Error('Expected launch binding')
      }
      const release = bindClaudeQuotaCut('chat-1', 1, home, (event) => {
        rememberClaudeFileWitness(event, witness)
        report(event)
      })
      submit('user-1', 'client', 1, 'accepted', NOW - 5_000)
      const row = new ClaudeUsageLimits().assistant(
        {
          type: 'assistant',
          error: 'rate_limit',
          parent_tool_use_id: null,
          message: {
            content: [{ type: 'text', text: `You've hit your ${window} limit · resets 3pm (UTC)` }]
          }
        },
        NOW - 1_000
      )
      if (!row) {
        throw new Error('Expected named quota failure')
      }
      const turnItemId = appendFailedTurn('turn-1', 'user-1', 1, NOW - 1_000, row.failure)
      const cut = readCuts().usageLimitCut
      expect(cut).toMatchObject({
        turnItemId,
        window,
        evidence: 'claude-cli-named',
        resetsAt: NOW + 7 * HOUR,
        fence: 1
      })
      vi.setSystemTime(NOW)
      reportClaudeQuotaCut('chat-1', cut && { ...cut, fence: 2 }, NOW)
      reportClaudeQuotaCut('chat-1', cut && { ...cut, evidence: undefined }, NOW)
      reportClaudeQuotaCut('chat-1', cut && { ...cut, window: undefined }, NOW)
      reportClaudeQuotaCut('chat-1', cut && { ...cut, resetsAt: NOW }, NOW)
      reportClaudeQuotaCut('chat-1', cut && { ...cut, turnEndedAt: NOW - 20_000 }, NOW)
      expect((await service.getState()).claude).toBeNull()
      reportClaudeQuotaCut('chat-1', cut, NOW)
      const result = (await service.getState()).claude
      expect(result?.[window]).toMatchObject({
        usedPercent: 100,
        resetsAt: NOW + 7 * HOUR,
        nativeQuotaExhausted: true
      })
      expect(result?.usageMetadata?.readingAccount?.accountId).toBe('alice')
      revision++
      accountId = 'bob'
      reportClaudeQuotaCut('chat-1', cut && { ...cut, turnItemId: 'later' }, NOW)
      expect((await service.getState()).claude?.usageMetadata?.readingAccount?.accountId).toBe(
        'alice'
      )
      release()
    } finally {
      forgetClaudeQuotaCut('chat-1')
      service.stop()
      vi.useRealTimers()
    }
  }
)

it('reads legacy usage-limit facts without requiring evidence', () => {
  submit('user-legacy', 'client', 1, 'accepted', NOW - 5000)
  appendFailedTurn(
    'turn-legacy',
    'user-legacy',
    1,
    NOW - 1000,
    agentSessionFailureFact('usageLimitReached', {
      usageLimit: { window: 'weekly', resetsAt: NOW + HOUR }
    })
  )
  expect(readCuts().usageLimitCut).toMatchObject({ resetsAt: NOW + HOUR })
  expect(readCuts().usageLimitCut?.window).toBeUndefined()
  expect(readCuts().usageLimitCut?.evidence).toBeUndefined()
})
