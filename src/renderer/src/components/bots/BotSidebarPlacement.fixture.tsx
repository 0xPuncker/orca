import { defineFixture } from '../../component-fixtures/component-fixture'
import { stubBots } from '../../component-fixtures/fixture-bots'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import { publishBotGroups } from '@/lib/bot-group-catalog-snapshot'
import { setBotHostListing } from '@/lib/bot-catalog-snapshot'
import { useAppStore } from '@/store'
import type { Bot } from '../../../../shared/bot-types'
import {
  DEFAULT_BOT_SIDEBAR_VIEW,
  type BotSidebarView
} from '../../../../shared/bots/bot-sidebar-view'
import { mascotAvatar, type BotMascotId } from '../../../../shared/bot-avatar'
import { ConfirmationDialogProvider } from '../dismiss/confirmation/confirmation-dialog'
import { SidebarBotsSection } from './SidebarBotsSection'

function bot(id: string, name: string, mascot: BotMascotId, order: number): Bot {
  return {
    id,
    name,
    hostId: 'local',
    folder: id,
    folderWorkspaceId: `fw-${id}`,
    agent: 'claude',
    avatar: mascotAvatar(mascot),
    paused: false,
    notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
    members: [],
    slack: null,
    linear: null,
    github: null,
    chatSessionId: `chat-${id}`,
    sidebarOrder: order,
    createdAt: 1,
    updatedAt: 1
  }
}

const BOTS = [
  bot('reviewer', 'Reviewer', 'D1', 0),
  bot('release', 'Release manager', 'H1', 2),
  bot('docs', 'Docs writer', 'H2', 4)
]

function room(id: string, name: string, order: number, members: Bot[]) {
  return {
    id,
    name,
    hostId: 'local' as const,
    revision: 1,
    folder: id,
    folderWorkspaceId: `fw-${id}`,
    createdAt: 1,
    sidebarOrder: order,
    members: members.map((member) => ({
      botId: member.id,
      sessionId: `${id}-${member.id}`
    })),
    replyMode: { kind: 'mentions' as const }
  }
}

const GROUPS = [
  room('launch', 'Launch room', 1, [BOTS[0]!, BOTS[1]!]),
  room('writers', 'Writers room', 3, [BOTS[2]!, BOTS[0]!])
]

function placement(view: Partial<BotSidebarView>) {
  return defineFixture({
    width: 300,
    store: {
      sidebarBotsHeight: 4000,
      botSidebarView: { ...DEFAULT_BOT_SIDEBAR_VIEW, ...view },
      folderWorkspaces: [...BOTS, ...GROUPS].map((owner) =>
        makeFolderWorkspace({
          id: owner.folderWorkspaceId,
          projectGroupId: 'bots',
          name: owner.name,
          folderPath: `/home/me/.orca/bots/${owner.folder}`
        })
      )
    },
    setup: () => {
      setBotHostListing({ hosts: [{ hostId: 'local', state: 'live' }], updateNeeded: [] })
      stubBots(BOTS, undefined, { results: { 'bots.groups.list': { groups: GROUPS } } })
      publishBotGroups(GROUPS)
      useAppStore.setState({ fetchFolderWorkspaces: async () => {} })
    },
    render: () => (
      <ConfirmationDialogProvider>
        <div
          className="flex flex-col bg-worktree-sidebar text-worktree-sidebar-foreground"
          style={{ height: 360 }}
        >
          <SidebarBotsSection onOpenBot={() => {}} />
        </div>
      </ConfirmationDialogProvider>
    ),
    interact: () => new Promise((resolve) => setTimeout(resolve, 100))
  })
}

/** Saved order: bots and group chats mixed. */
export const savedOrder = placement({})

/** Docs writer pinned, then group chats first, then the other bots. */
export const pinnedGroupsFirst = placement({ pinnedIds: ['local/docs'], groupsFirst: true })

/** Writers room starred as a favorite, above the pinned Docs writer. */
export const favoriteGroup = placement({
  favoriteGroupIds: ['local/writers'],
  pinnedIds: ['local/docs']
})

/** Hide all bots: only the group chats list. */
export const allBotsHidden = placement({ hideAllBots: true })
