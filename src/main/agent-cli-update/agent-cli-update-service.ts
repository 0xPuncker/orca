// Finds and runs updates for the user's own agent CLIs on this host.

import { homedir } from 'node:os'
import {
  isAgentCliUpdateAgent,
  LEGACY_AGENT_CLI_UPDATE_AGENTS,
  type AgentCliUpdate,
  type AgentCliUpdateAgent,
  type AgentCliUpdateRunResult
} from '../../shared/agent-launch/installation/agent-cli-update'
import {
  compareAppVersions,
  isValidAppVersion
} from '../../shared/app-lifecycle/identity/app-version'
import { isTuiAgentEnabled } from '../../shared/agent-launch/catalog/tui-agent-selection'
import { agentModelCatalogStore } from '../native-chat/agent-model-catalog/agent-model-catalog-store'
import {
  findOwnAgentCli,
  type AgentCliUpdateSettings,
  type OwnAgentCli
} from './agent-cli-own-install'
import {
  expireInstallVersions,
  installedVersion,
  installKey,
  latestRelease,
  planCommand,
  updatePlan
} from './agent-cli-install-version'
import { blockedInstalls, withCliInstall } from './agent-cli-install-lock'
import { readAgentCliUpdate } from './agent-cli-update-offer'
import { checkThroughGate, updateThroughGate } from './agent-cli-update-gate'
import { runAgentCliUpdater, type UpdaterRun } from './agent-cli-updater-process'
import { PrioritySemaphore } from '../../shared/concurrency/priority-semaphore'
import { plainUpdaterOutput } from './agent-cli-updater-output'
import { AGENT_CLI_UPDATES_AT_ONCE } from '../../shared/agent-launch/installation/agent-cli-update-runs'
import { notifyAgentCliUpdateFinished } from './agent-cli-update-events'

export {
  announceAgentCliUpdatesFinished,
  onAgentCliUpdateFinished
} from './agent-cli-update-events'

// Each update installs a whole CLI (often through npm); the host's own bound, since a desktop and phones
// each start up to AGENT_CLI_UPDATES_AT_ONCE.
const installers = new PrioritySemaphore(AGENT_CLI_UPDATES_AT_ONCE)

const probedInstallKeys = new Map<AgentCliUpdateAgent, string>()
type CliVersionVerification = {
  agents: ReadonlySet<AgentCliUpdateAgent>
  versions: Partial<Record<AgentCliUpdateAgent, string>>
}
const checks = new Map<AgentCliUpdateAgent, Promise<AgentCliUpdate | null>>()
const runs = new Map<AgentCliUpdateAgent, Promise<AgentCliUpdateRunResult>>()
// Calls of checkAgentCliUpdates not yet answered, with the agents updated while they were out.
const answering = new Set<{
  agents: readonly AgentCliUpdateAgent[]
  updated: Set<AgentCliUpdateAgent>
  pending: Set<Promise<AgentCliUpdateRunResult>>
}>()

async function readOwnInstall<T>(
  agent: AgentCliUpdateAgent,
  settings: AgentCliUpdateSettings,
  read: (cli: OwnAgentCli) => Promise<T>
): Promise<T | null> {
  const initial = await findOwnAgentCli(agent, settings)
  if (!initial) {
    return null
  }
  const key = installKey(initial)
  probedInstallKeys.set(agent, key)
  return withCliInstall(key, 'read', async () => {
    const current = await findOwnAgentCli(agent, settings)
    return current && installKey(current) === key ? read(current) : null
  })
}

/** Enabled agents among `requested` whose own CLI is behind its latest release. */
export async function checkAgentCliUpdates(
  settings: AgentCliUpdateSettings,
  requested: readonly string[] = LEGACY_AGENT_CLI_UPDATE_AGENTS,
  verify?: CliVersionVerification
): Promise<AgentCliUpdate[]> {
  const agents = [...new Set(requested)].filter(
    (agent): agent is AgentCliUpdateAgent =>
      isAgentCliUpdateAgent(agent) && isTuiAgentEnabled(agent, settings.disabledTuiAgents)
  )
  const call = {
    agents,
    updated: new Set<AgentCliUpdateAgent>(),
    pending: new Set<Promise<AgentCliUpdateRunResult>>()
  }
  answering.add(call)
  const read = async (agent: AgentCliUpdateAgent): Promise<AgentCliUpdate | null> => {
    const offer = await sharedCheck(agent, settings)
    if (verify?.agents.has(agent)) {
      const version = await checkThroughGate(agent, () =>
        readOwnInstall(agent, settings, (cli) =>
          blockedInstalls.has(installKey(cli))
            ? Promise.resolve(null)
            : installedVersion(agent, cli, 'fresh')
        )
      )
      if (version) {
        verify.versions[agent] = version
      } else {
        delete verify.versions[agent]
      }
    }
    return offer
  }
  try {
    const updates = await Promise.all(agents.map(read))
    while (call.updated.size > 0) {
      const again = [...call.updated]
      const pending = [...call.pending]
      call.updated.clear()
      call.pending.clear()
      await Promise.allSettled(pending)
      const fresh = await Promise.all(again.map(read))
      again.forEach((agent, index) => {
        updates[agents.indexOf(agent)] = fresh[index]
      })
    }
    return updates.filter((update) => update !== null)
  } finally {
    answering.delete(call)
  }
}

/** Clients asking at once share one read of each agent. */
function sharedCheck(
  agent: AgentCliUpdateAgent,
  settings: AgentCliUpdateSettings
): Promise<AgentCliUpdate | null> {
  let check = checks.get(agent)
  if (!check) {
    check = checkThroughGate(agent, () =>
      readOwnInstall(agent, settings, (cli) => readAgentCliUpdate(agent, cli))
    )
      .catch((error: unknown) => {
        console.warn(`[agent-cli-update] ${agent} not checked:`, error)
        return null
      })
      .finally(() => {
        if (checks.get(agent) === check) {
          checks.delete(agent)
        }
      })
    checks.set(agent, check)
  }
  return check
}

function runUpdate(
  agent: AgentCliUpdateAgent,
  settings: AgentCliUpdateSettings
): Promise<AgentCliUpdateRunResult> {
  // Later checks start their own read behind the update, and calls already out read this agent again.
  checks.delete(agent)
  for (const call of answering) {
    if (call.agents.includes(agent)) {
      call.updated.add(agent)
    }
  }
  return updateThroughGate(agent, () => updateAgentCli(agent, settings))
}

async function updateAgentCli(
  agent: AgentCliUpdateAgent,
  settings: AgentCliUpdateSettings
): Promise<AgentCliUpdateRunResult> {
  const initial = await findOwnAgentCli(agent, settings)
  if (!initial || !isTuiAgentEnabled(agent, settings.disabledTuiAgents)) {
    return { ok: false, output: `No eligible ${agent} installation was found on this computer.` }
  }
  const key = installKey(initial)
  const pending = runs.get(agent)
  for (const call of answering) {
    for (const alias of call.agents) {
      if (probedInstallKeys.get(alias) === key) {
        call.updated.add(alias)
        if (pending) {
          call.pending.add(pending)
        }
      }
    }
  }
  return withCliInstall(key, 'write', async () => {
    const cli = await findOwnAgentCli(agent, settings)
    if (!cli || installKey(cli) !== key) {
      return {
        ok: false,
        output: 'The installation changed while waiting. Check for updates again.'
      }
    }
    if (blockedInstalls.has(key)) {
      return { ok: false, blocked: true, output: 'The previous updater may still be running.' }
    }
    return updateInstalledCli(agent, settings, cli, key)
  })
}

async function updateInstalledCli(
  agent: AgentCliUpdateAgent,
  settings: AgentCliUpdateSettings,
  cli: OwnAgentCli,
  key: string
): Promise<AgentCliUpdateRunResult> {
  const version = await installedVersion(agent, cli, 'fresh')
  if (!version || !isValidAppVersion(version)) {
    return {
      ok: false,
      output:
        'Could not read the installed CLI version. Check that the command can start, then retry.'
    }
  }
  const target = await latestRelease(agent, cli, version, true)
  if (!target || !isValidAppVersion(target)) {
    return {
      ok: false,
      output:
        'Could not confirm the latest release for this installation. Check your connection, then retry.'
    }
  }
  if (compareAppVersions(version, target) >= 0) {
    return { ok: true, verifiedVersion: version }
  }
  const plan = updatePlan(agent, cli, version)
  if (!plan.runnable) {
    return { ok: false, output: `Run this to update:\n${plan.command}` }
  }
  const command = planCommand(cli, plan)
  let result: UpdaterRun
  const release = await installers.acquire(0)
  try {
    result = await runAgentCliUpdater({
      program: cli.program,
      args: plan.args,
      cwd: homedir(),
      env: cli.env
    })
  } catch (error) {
    return { ok: false, output: error instanceof Error ? error.message : String(error), command }
  } finally {
    release()
  }
  const aliases = expireInstallVersions(key, agent)
  agentModelCatalogStore.expireLaunchScopes(
    (catalogAgent) => isAgentCliUpdateAgent(catalogAgent) && aliases.has(catalogAgent)
  )
  const output = [result.stdout, result.stderr, result.stoppedBecause ?? '']
    .map(plainUpdaterOutput)
    .filter(Boolean)
  if (!result.cleanupVerified) {
    blockedInstalls.add(key)
    return {
      ok: false,
      blocked: true,
      command,
      output: [...output, 'The updater process could not be verified as stopped.'].join('\n')
    }
  }
  const updated = await findOwnAgentCli(agent, settings).catch(() => null)
  const after =
    updated && installKey(updated) === key ? await installedVersion(agent, updated, 'fresh') : null
  if (after && isValidAppVersion(after) && compareAppVersions(after, target) >= 0) {
    return { ok: true, verifiedVersion: after }
  }
  output.push(
    after
      ? `Installed version is ${after}. Expected ${target} or newer.`
      : `Could not verify the installed CLI version. Expected ${target} or newer.`
  )
  return { ok: false, output: output.join('\n'), command }
}

/** Joins an update of `agent` already running on this host. */
export function runAgentCliUpdate(
  agent: AgentCliUpdateAgent,
  settings: AgentCliUpdateSettings
): Promise<AgentCliUpdateRunResult> {
  let run = runs.get(agent)
  if (!run) {
    run = runUpdate(agent, settings).finally(() => {
      runs.delete(agent)
      notifyAgentCliUpdateFinished(agent)
    })
    runs.set(agent, run)
  }
  return run
}
