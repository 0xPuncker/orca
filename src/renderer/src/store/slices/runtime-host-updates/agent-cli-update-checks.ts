import type { StoreApi } from 'zustand'
import type { AppState } from '../../types'
import { runtimeStatusSubscriptionsFor } from '../runtime-status/views/runtime-status-subscriptions'
import {
  AGENT_CLI_UPDATE_AGENTS,
  AGENT_CLI_UPDATE_RUNTIME_CAPABILITY,
  type AgentCliUpdate,
  type AgentCliUpdateAgent
} from '../../../../../shared/agent-launch/installation/agent-cli-update'
import {
  AGENT_CLI_UPDATE_CHECK_TIMEOUT_MS,
  sameAgentCliUpdates,
  type AgentCliUpdateRun,
  type AgentCliUpdateHost
} from '../../../../../shared/agent-launch/installation/agent-cli-update-runs'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import {
  isRuntimeHostContactRevoked,
  lastVerifiedRuntimeStatus
} from '../../../../../shared/remote-runtime/host-status/runtime-host-status'
import {
  compareAppVersions,
  isValidAppVersion
} from '../../../../../shared/app-lifecycle/identity/app-version'
import { withTimeoutResult } from '../../../../../shared/concurrency/promise-timeout-fallback'
import { getRuntimeEnvironmentRegistration } from '@/runtime/rpc/environment-revisions/runtime-environment-revision'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { subscribeRuntimeRpc } from '@/runtime/rpc/subscriptions/runtime-rpc-subscribe'
import {
  agentCliUpdateHostKey,
  agentCliUpdateHostOnline,
  agentCliUpdateHostVerifies
} from './agent-cli-update-target'

// Chat starts come in bursts; one ask per host in this window is enough.
const CHECK_INTERVAL_MS = 10 * 60_000
// Opening the update list checks sooner; a CLI updated in a terminal sends no finish event.
const OPEN_CHECK_INTERVAL_MS = 10_000

const LOCAL_TARGET = { kind: 'local' } as const

export function createAgentCliUpdateChecks(
  get: () => AppState,
  store: StoreApi<AppState>,
  writeHost: (key: string, write: (host: AgentCliUpdateHost) => AgentCliUpdateHost) => void
) {
  const checks = new Map<
    string,
    {
      promise: Promise<void>
      explicit: boolean
      registration: ReturnType<typeof getRuntimeEnvironmentRegistration>
      verify: Partial<Record<AgentCliUpdateAgent, AgentCliUpdateRun>>
    }
  >()
  const checkedAt = new Map<string, number>()
  const rechecking = new Map<string, Promise<void>>()
  let followsLocal = false
  const hostAnswers = (target: RuntimeClientTarget): boolean =>
    target.kind === 'local' ||
    lastVerifiedRuntimeStatus(
      runtimeStatusSubscriptionsFor(store).readStatuses().get(target.environmentId)
    )?.capabilities?.includes(AGENT_CLI_UPDATE_RUNTIME_CAPABILITY) === true
  // An update run from any window re-checks here at once, so this window drops its older answer.
  const followLocal = (): void => {
    if (followsLocal) {
      return
    }
    followsLocal = true
    const lose = (): void => {
      followsLocal = false
    }
    subscribeRuntimeRpc(LOCAL_TARGET, 'agentCliUpdate.subscribe', null, {
      onEvent: (result) => {
        if (typeof result === 'object' && result !== null && 'agent' in result && result.agent) {
          get().recheckAgentCliUpdates(LOCAL_TARGET)
        }
      },
      onError: lose,
      onClose: lose
    }).catch(lose)
  }
  const checkPastInterval = (
    target: RuntimeClientTarget,
    interval: number,
    explicit = false
  ): Promise<void> => {
    const key = agentCliUpdateHostKey(target)
    const state = get()
    const last = checkedAt.get(key)
    const registration = key ? getRuntimeEnvironmentRegistration(key) : undefined
    if (
      (key &&
        (!registration ||
          state.removedRuntimeEnvironmentIds.has(key) ||
          isRuntimeHostContactRevoked(state.runtimeStatusByEnvironmentId.get(key)))) ||
      !hostAnswers(target) ||
      (!explicit && !agentCliUpdateHostOnline(state, key))
    ) {
      return Promise.resolve()
    }
    if (target.kind === 'local') {
      followLocal()
    }
    const initialRuns = state.agentCliUpdates.get(key)?.runs ?? {}
    const verify = agentCliUpdateHostVerifies(state, key)
      ? AGENT_CLI_UPDATE_AGENTS.filter((agent) => {
          const run = initialRuns[agent]
          return run?.phase === 'failed' && !!run.targetVersion
        })
      : []
    const pending = checks.get(key)
    if (
      pending?.registration === registration &&
      pending &&
      (!explicit ||
        (pending.explicit && verify.every((agent) => pending.verify[agent] === initialRuns[agent])))
    ) {
      return pending.promise
    }
    if (!explicit && last !== undefined && !pending && Date.now() - last < interval) {
      return Promise.resolve()
    }
    checkedAt.set(key, Date.now())
    const current = (): boolean =>
      checks.get(key)?.promise === check &&
      (!key || getRuntimeEnvironmentRegistration(key) === registration)
    const check = withTimeoutResult(
      callRuntimeRpc<{
        updates: AgentCliUpdate[]
        verifiedVersions?: Partial<Record<AgentCliUpdateAgent, string>>
      }>(
        target,
        'agentCliUpdate.check',
        { agents: AGENT_CLI_UPDATE_AGENTS, ...(verify.length ? { verify } : {}) },
        {
          timeoutMs: AGENT_CLI_UPDATE_CHECK_TIMEOUT_MS,
          expectedEnvironmentPairingRevision: registration?.revision,
          background: !explicit,
          wake: explicit,
          beforeSend: () => {
            if (
              key &&
              (getRuntimeEnvironmentRegistration(key) !== registration ||
                get().removedRuntimeEnvironmentIds.has(key))
            ) {
              throw new Error('The host pairing changed before the check was sent.')
            }
          }
        }
      ),
      AGENT_CLI_UPDATE_CHECK_TIMEOUT_MS
    )
      .then((reply) => {
        if (!current()) {
          return
        }
        if (!reply.ok || !Array.isArray(reply.value.updates)) {
          checkedAt.set(key, 0)
          return
        }
        const { updates, verifiedVersions } = reply.value
        writeHost(key, (host) => {
          const runs = { ...host.runs }
          let changed = false
          for (const agent of verify) {
            const run = runs[agent]
            const version = verifiedVersions?.[agent]
            if (
              run === initialRuns[agent] &&
              run?.phase === 'failed' &&
              run.targetVersion &&
              typeof version === 'string' &&
              isValidAppVersion(version)
            ) {
              if (compareAppVersions(version, run.targetVersion) >= 0) {
                runs[agent] = { phase: 'verified', attempt: run.attempt, version }
                changed = true
              } else if (run.unknown || run.blocked) {
                runs[agent] = {
                  phase: 'failed',
                  attempt: run.attempt,
                  targetVersion: run.targetVersion,
                  finishedAt: Date.now(),
                  output: `Installed version is ${version}. Expected ${run.targetVersion} or newer.`
                }
                changed = true
              }
            }
          }
          // A response already on the wire must not undo an intervening run.
          const stale = new Set(
            AGENT_CLI_UPDATE_AGENTS.filter((agent) => host.runs[agent] !== initialRuns[agent])
          )
          const reconciled = stale.size
            ? [
                ...updates.filter((update) => !stale.has(update.agent)),
                ...host.updates.filter((update) => stale.has(update.agent))
              ]
            : updates
          const currentUpdates = reconciled.filter((update) => {
            const run = runs[update.agent]
            return (
              run?.phase !== 'verified' ||
              !run.version ||
              compareAppVersions(update.latestVersion, run.version) > 0
            )
          })
          return !changed && sameAgentCliUpdates(host.updates, currentUpdates)
            ? host
            : { updates: currentUpdates, runs }
        })
      })
      .finally(() => {
        if (checks.get(key)?.promise === check) {
          checks.delete(key)
        }
      })
    checks.set(key, {
      promise: check,
      explicit,
      registration,
      verify: Object.fromEntries(verify.map((agent) => [agent, initialRuns[agent]]))
    })
    return check
  }

  return {
    checkAgentCliUpdates: (target: RuntimeClientTarget) =>
      checkPastInterval(target, CHECK_INTERVAL_MS),
    checkAgentCliUpdatesOnOpen: (target: RuntimeClientTarget, explicit?: boolean) =>
      checkPastInterval(target, explicit ? 0 : OPEN_CHECK_INTERVAL_MS, explicit),
    forget: (id: string) => {
      checkedAt.delete(id)
      checks.delete(id)
      rechecking.delete(id)
    },
    recheckAgentCliUpdates: (target: RuntimeClientTarget) => {
      const key = agentCliUpdateHostKey(target)
      // Only a host this window has asked before; an answer still on its way may predate the update.
      if (!checkedAt.has(key) || rechecking.has(key)) {
        return
      }
      const registration = key ? getRuntimeEnvironmentRegistration(key) : undefined
      const pending = (checks.get(key)?.promise ?? Promise.resolve()).then(() => {
        if (rechecking.get(key) !== pending) {
          return
        }
        rechecking.delete(key)
        if (key && getRuntimeEnvironmentRegistration(key) !== registration) {
          return
        }
        checkedAt.set(key, 0)
        return get().checkAgentCliUpdates(target)
      })
      rechecking.set(key, pending)
    }
  }
}
