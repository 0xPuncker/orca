import { compareAppVersions } from '../../shared/app-lifecycle/identity/app-version'
import type {
  AgentCliUpdate,
  AgentCliUpdateAgent
} from '../../shared/agent-launch/installation/agent-cli-update'
import {
  installedVersion,
  installKey,
  latestRelease,
  planCommand,
  updatePlan
} from './agent-cli-install-version'
import { blockedInstalls } from './agent-cli-install-lock'
import { readModelsNeedingCliUpdate } from './agent-cli-model-requirements'
import { agentCliUpdateDefinition } from './agent-cli-update-agents'
import type { OwnAgentCli } from './agent-cli-own-install'

async function behindRelease(
  agent: AgentCliUpdateAgent,
  cli: OwnAgentCli,
  recheck: boolean
): Promise<{ version: string; latest: string } | null> {
  const version = await installedVersion(agent, cli, recheck)
  // Which release line is latest can depend on the installed major.
  const latest = version ? await latestRelease(agent, cli, version) : null
  return version && latest && compareAppVersions(version, latest) < 0 ? { version, latest } : null
}

export async function readAgentCliUpdate(
  agent: AgentCliUpdateAgent,
  cli: OwnAgentCli
): Promise<AgentCliUpdate | null> {
  let behind = await behindRelease(agent, cli, false)
  // A launcher that runs a copy updated elsewhere only looks behind until its version is read again.
  if (behind && agentCliUpdateDefinition(agent).updatesOutsideLauncher) {
    behind = await behindRelease(agent, cli, true)
  }
  if (!behind) {
    return null
  }
  const { version, latest } = behind
  const plan = updatePlan(agent, cli, version)
  const models = await readModelsNeedingCliUpdate(agent, version, latest)
  return {
    agent,
    installedVersion: version,
    latestVersion: latest,
    command: blockedInstalls.has(installKey(cli)) ? '' : planCommand(cli, plan),
    runnable: plan.runnable && !blockedInstalls.has(installKey(cli)),
    ...(models.length > 0 ? { models } : {})
  }
}
