import type { AppState } from '../../types'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { lastVerifiedRuntimeStatus } from '../../../../../shared/remote-runtime/host-status/runtime-host-status'
import { AGENT_CLI_UPDATE_VERIFICATION_CAPABILITY } from '../../../../../shared/agent-launch/installation/agent-cli-update'

export function agentCliUpdateHostOnline(
  state: Pick<AppState, 'runtimeStatusByEnvironmentId' | 'removedRuntimeEnvironmentIds'>,
  key: string
): boolean {
  if (key === '') {
    return true
  }
  const host = state.runtimeStatusByEnvironmentId.get(key)
  return (
    !state.removedRuntimeEnvironmentIds.has(key) &&
    !!host?.status &&
    host.snapshot?.transport !== 'disconnected' &&
    !host.snapshot?.retired
  )
}

export function agentCliUpdateCardHostEligible(
  state: Pick<AppState, 'runtimeStatusByEnvironmentId' | 'removedRuntimeEnvironmentIds'>,
  key: string
): boolean {
  return agentCliUpdateHostOnline(state, key) && agentCliUpdateHostVerifies(state, key)
}

/** '' is this computer; otherwise the paired server's environment id. */
export function agentCliUpdateHostKey(target: RuntimeClientTarget): string {
  return target.kind === 'local' ? '' : target.environmentId
}

export function agentCliUpdateHostTarget(key: string): RuntimeClientTarget {
  return key === '' ? { kind: 'local' } : { kind: 'environment', environmentId: key }
}

export function agentCliUpdateHostVerifies(
  state: Pick<AppState, 'runtimeStatusByEnvironmentId'>,
  key: string
): boolean {
  return (
    key === '' ||
    lastVerifiedRuntimeStatus(state.runtimeStatusByEnvironmentId.get(key))?.capabilities?.includes(
      AGENT_CLI_UPDATE_VERIFICATION_CAPABILITY
    ) === true
  )
}
