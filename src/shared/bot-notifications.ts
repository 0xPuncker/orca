import type { Bot, BotNotifications } from './bot-types'
import type { agentSessionAttentionNews } from './agent-session/view/agent-session-attention'
import { folderWorkspaceKey } from './workspace/identity/workspace-scope'

type AttentionNews = NonNullable<ReturnType<typeof agentSessionAttentionNews>>

type BotNotificationSwitch = Exclude<keyof BotNotifications, 'homeReplies'>

/** Which of a bot's notification switches covers this news. */
export function botNotificationFor(news: AttentionNews): BotNotificationSwitch {
  if (news.agentState === 'blocked') {
    return 'needsPermission'
  }
  return news.outcome === 'success' ? 'taskComplete' : 'couldNotFinish'
}

/** Whether a bot's finished replies in its home stay quiet: its own choice, else the global one. */
export function areBotHomeRepliesQuiet(
  notifications: Pick<BotNotifications, 'homeReplies'>,
  globalQuiet: boolean
): boolean {
  return notifications.homeReplies === undefined
    ? globalQuiet
    : notifications.homeReplies === 'quiet'
}

/** A bot's switch off silences that news from its home: no unread, banner, sound or push. Quiet
 *  Home replies silence its finished turns the same way; questions and failures still reach you. */
export function isBotAttentionSilenced(
  bots: readonly Pick<Bot, 'folderWorkspaceId' | 'notifications'>[],
  workspaceId: string,
  news: AttentionNews,
  homeRepliesQuiet = false
): boolean {
  const bot = bots.find(
    (candidate) => folderWorkspaceKey(candidate.folderWorkspaceId) === workspaceId
  )
  if (bot === undefined) {
    return false
  }
  const key = botNotificationFor(news)
  return (
    !bot.notifications[key] ||
    (key === 'taskComplete' && areBotHomeRepliesQuiet(bot.notifications, homeRepliesQuiet))
  )
}
