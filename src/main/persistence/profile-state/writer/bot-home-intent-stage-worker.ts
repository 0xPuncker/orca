import { join } from 'node:path'
import { linkSync, lstatSync, unlinkSync, type BigIntStats } from 'node:fs'
import { isRecord } from '../documents/profile-state-document-validation'
import {
  botFolderRenameIntentPath,
  parseBotFolderRenameIntent
} from '../../../bots/bot-folder-rename-intent'
import {
  refused,
  secureRead,
  pathExists,
  botHomeCredentialBlocksRecovery,
  same,
  identity,
  settlePublishedStage,
  syncDir
} from './bot-home-recovery-files'
import type { BotHomeRecoveryRecord } from './profile-state-writer-protocol'

type Receipt = { path: string; content: string; device: bigint; inode: bigint }

export function validatedStoredHome(
  snapshot: Record<string, unknown>,
  records: BotHomeRecoveryRecord[],
  botId: string,
  workspaceId: string
) {
  const bots = Array.isArray(snapshot.bots) ? snapshot.bots.filter(isRecord) : []
  const workspaces = Array.isArray(snapshot.folderWorkspaces)
    ? snapshot.folderWorkspaces.filter(isRecord)
    : []
  const matches = bots.filter((bot) => bot.id === botId)
  const workspaceMatches = workspaces.filter((workspace) => workspace.id === workspaceId)
  const visible = records.filter((entry) => entry.botId === botId)
  if (
    matches.length !== 1 ||
    workspaceMatches.length !== 1 ||
    visible.length !== 1 ||
    matches[0]?.folderWorkspaceId !== workspaceId ||
    visible[0]?.workspaceId !== workspaceId ||
    visible[0]?.folder !== matches[0]?.folder ||
    visible[0]?.workspacePath !== workspaceMatches[0]?.folderPath
  ) {
    refused()
  }
  return { record: matches[0]!, workspace: workspaceMatches[0]! }
}

export function stageRetiredIntent(
  path: string,
  generation: string,
  content: string,
  original: BigIntStats,
  intents: string
): Receipt {
  const stage = `${path}.${generation}.stage`
  linkSync(path, stage)
  syncDir(intents)
  unlinkSync(path)
  syncDir(intents)
  return { path: stage, content, device: original.dev, inode: original.ino }
}

export function finishRetiredIntents(receipts: Receipt[], intents: string): void {
  for (const receipt of receipts) {
    const current = lstatSync(receipt.path, { bigint: true })
    if (
      current.dev !== receipt.device ||
      current.ino !== receipt.inode ||
      secureRead(receipt.path) !== receipt.content
    ) {
      refused()
    }
    unlinkSync(receipt.path)
    syncDir(intents)
  }
}

export function settleBotHomeIntentStages(
  root: string,
  coordination: string,
  intents: string,
  profileId: string,
  credentialRoot: string,
  rootInfo: BigIntStats,
  snapshot: Record<string, unknown>,
  records: BotHomeRecoveryRecord[],
  names: string[]
): void {
  for (const name of names.filter((entry) => entry.endsWith('.stage'))) {
    const match = /^([a-f0-9]{64}\.json)\.([a-f0-9]{64})\.stage$/.exec(name)
    if (!match) {
      refused()
    }
    const stage = join(intents, name),
      target = join(intents, match[1]!)
    const content = secureRead(stage, true, pathExists(target) ? 2n : 1n)
    const staged = parseBotFolderRenameIntent(JSON.parse(content))
    if (
      staged.version !== 2 ||
      staged.profileId !== profileId ||
      staged.generation !== match[2] ||
      !same({ device: String(rootInfo.dev), inode: String(rootInfo.ino) }, staged.rootIdentity) ||
      botFolderRenameIntentPath(coordination, staged.botId) !== target
    ) {
      refused()
    }
    const { record, workspace } = validatedStoredHome(
      snapshot,
      records,
      staged.botId,
      staged.workspaceId
    )
    if (
      (record.folder !== staged.oldFolder && record.folder !== staged.newFolder) ||
      workspace.folderPath !== join(root, String(record.folder))
    ) {
      refused()
    }
    const old = join(root, staged.oldFolder),
      next = join(root, staged.newFolder)
    const atOld =
      same(identity(old), staged.identity) &&
      identity(next) === null &&
      record.folder === staged.oldFolder
    const atNew = identity(old) === null && same(identity(next), staged.identity)
    if (!atOld && !atNew) {
      refused()
    }
    const actualBot: unknown = JSON.parse(secureRead(join(atOld ? old : next, 'bot.json'), false))
    if (!isRecord(actualBot) || actualBot.id !== staged.botId) {
      refused()
    }
    if (
      botHomeCredentialBlocksRecovery(credentialRoot, old, next, record.folder === staged.newFolder)
    ) {
      refused()
    }
    settlePublishedStage(target, stage, content)
  }
}
