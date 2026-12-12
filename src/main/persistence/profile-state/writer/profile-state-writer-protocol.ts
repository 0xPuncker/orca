import type { ProfileStateDomainReplacement } from '../../loading-store/profile-writing/profile-state-authority'
import type { ProfileStateAutomationRunsPatch } from '../automation-runs/profile-state-automation-runs-model'
import { isProfileStateAutomationRunsPatch } from '../automation-runs/profile-state-automation-runs-patch-codec'
import { isRecord } from '../documents/profile-state-document-validation'
import type { ProfileStateDomainPatch } from '../documents/profile-state-domain-patches'
import {
  parseBotFolderRenameIntent,
  type BoundBotFolderRenameIntent
} from '../../../bots/bot-folder-rename-intent'

export type ProfileStateWriterInitialization = {
  databasePath: string
  profileId: string
  revision: number
}

export type BotHomeRecoveryRecord = {
  botId: string
  workspaceId: string
  folder: string
  workspacePath: string
}

export type ProfileStateWriterCommand =
  | {
      command: 'prepare-bot-home-rename'
      root: string
      helper: string
      credentialRoot: string
      intent: BoundBotFolderRenameIntent
    }
  | {
      command: 'recover-bot-homes'
      root: string
      profileId: string
      helper: string
      credentialRoot: string
      records: BotHomeRecoveryRecord[]
    }
  | { command: 'write-state'; payload: Uint8Array }
  | {
      command: 'write-complete'
      replacements: readonly ProfileStateDomainReplacement[]
      /** Patched domains are kept, not deleted as omitted; validated when applied. */
      patches?: readonly ProfileStateDomainPatch[]
      /** Automation runs kept and updated by run id instead of replacing the whole history. */
      runPatch?: ProfileStateAutomationRunsPatch
    }
  | {
      command: 'write-domains'
      replacements: readonly ProfileStateDomainReplacement[]
      /** Validated by the writer when it applies them. */
      patches?: readonly ProfileStateDomainPatch[]
    }
  | {
      command: 'write-automation'
      replacements: readonly ProfileStateDomainReplacement[]
      runPayloads?: readonly string[]
      runPatch?: ProfileStateAutomationRunsPatch
      /** Validated by the writer when it applies them. */
      patches?: readonly ProfileStateDomainPatch[]
    }
  | { command: 'assert-revision' }
  /** Only a graceful shutdown compacts legacy auto_vacuum=NONE databases; maintenance and quarantine must not write. */
  | { command: 'close'; compactOnClose?: boolean }

export type ProfileStateWriterRequest = ProfileStateWriterCommand & { id: number }
export type ProfileStateWriterFailureOutcome = 'known-failure' | 'indeterminate'
export type ProfileStateWriterErrorData = {
  code: string
  message: string
  outcome: ProfileStateWriterFailureOutcome
  expectedRevision?: number
  actualRevision?: number
  domain?: string | null
  /** Preserve SQLite causes that the outer open-error class cannot identify. */
  cause?: { code?: string; errcode?: number; message: string }
}
export type ProfileStateWriterResponse =
  | { id: number; ok: true; revision: number }
  | { id: number; ok: false; error: ProfileStateWriterErrorData }

export function isProfileStateRevision(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

export function isProfileStateWriterInitialization(
  value: unknown
): value is ProfileStateWriterInitialization {
  return (
    isRecord(value) &&
    typeof value.databasePath === 'string' &&
    value.databasePath.length > 0 &&
    typeof value.profileId === 'string' &&
    value.profileId.length > 0 &&
    isProfileStateRevision(value.revision)
  )
}

function isReplacement(value: unknown): value is ProfileStateDomainReplacement {
  return (
    isRecord(value) &&
    typeof value.domain === 'string' &&
    value.domain.length > 0 &&
    (typeof value.payload === 'string' || value.payload === null)
  )
}

export function isProfileStateWriterRequest(value: unknown): value is ProfileStateWriterRequest {
  if (!isRecord(value) || !isProfileStateRevision(value.id) || value.id === 0) {
    return false
  }
  switch (value.command) {
    case 'prepare-bot-home-rename': {
      try {
        return (
          typeof value.root === 'string' &&
          value.root.length > 0 &&
          typeof value.helper === 'string' &&
          value.helper.length > 0 &&
          typeof value.credentialRoot === 'string' &&
          value.credentialRoot.length > 0 &&
          parseBotFolderRenameIntent(value.intent).version === 2
        )
      } catch {
        return false
      }
    }
    case 'recover-bot-homes':
      return (
        typeof value.root === 'string' &&
        value.root.length > 0 &&
        typeof value.profileId === 'string' &&
        value.profileId.length > 0 &&
        typeof value.helper === 'string' &&
        typeof value.credentialRoot === 'string' &&
        value.credentialRoot.length > 0 &&
        Array.isArray(value.records) &&
        value.records.every(
          (record: unknown) =>
            isRecord(record) &&
            ['botId', 'workspaceId', 'folder', 'workspacePath'].every(
              (key) => typeof record[key] === 'string'
            )
        )
      )
    case 'write-state':
      return value.payload instanceof Uint8Array
    case 'assert-revision':
      return true
    case 'close':
      return value.compactOnClose === undefined || typeof value.compactOnClose === 'boolean'
    case 'write-complete':
      return (
        Array.isArray(value.replacements) &&
        value.replacements.every(isReplacement) &&
        (value.patches === undefined || Array.isArray(value.patches)) &&
        (value.runPatch === undefined || isProfileStateAutomationRunsPatch(value.runPatch))
      )
    case 'write-domains':
      return (
        Array.isArray(value.replacements) &&
        value.replacements.every(isReplacement) &&
        (value.patches === undefined || Array.isArray(value.patches))
      )
    case 'write-automation': {
      const hasPayloads =
        Array.isArray(value.runPayloads) &&
        value.runPayloads.every((payload: unknown) => typeof payload === 'string')
      const hasPatch = isProfileStateAutomationRunsPatch(value.runPatch)
      return (
        Array.isArray(value.replacements) &&
        value.replacements.every(isReplacement) &&
        ((hasPayloads && value.runPatch === undefined) ||
          (hasPatch && value.runPayloads === undefined)) &&
        (value.patches === undefined || Array.isArray(value.patches))
      )
    }
    default:
      return false
  }
}

function isErrorData(value: unknown): value is ProfileStateWriterErrorData {
  return (
    isRecord(value) &&
    typeof value.code === 'string' &&
    typeof value.message === 'string' &&
    (value.outcome === 'known-failure' || value.outcome === 'indeterminate') &&
    (value.expectedRevision === undefined || isProfileStateRevision(value.expectedRevision)) &&
    (value.actualRevision === undefined || isProfileStateRevision(value.actualRevision)) &&
    (value.domain === undefined || value.domain === null || typeof value.domain === 'string') &&
    (value.cause === undefined || isErrorCauseData(value.cause))
  )
}

function isErrorCauseData(value: unknown): boolean {
  return (
    isRecord(value) &&
    typeof value.message === 'string' &&
    (value.code === undefined || typeof value.code === 'string') &&
    (value.errcode === undefined || typeof value.errcode === 'number')
  )
}

export function isProfileStateWriterResponse(value: unknown): value is ProfileStateWriterResponse {
  if (!isRecord(value) || !isProfileStateRevision(value.id)) {
    return false
  }
  return value.ok === true
    ? isProfileStateRevision(value.revision)
    : value.ok === false && isErrorData(value.error)
}
