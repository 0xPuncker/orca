import { describe, expect, it } from 'vitest'
import { areBotHomeRepliesQuiet, isBotAttentionSilenced } from './bot-notifications'
import type { BotNotifications } from './bot-types'

type News = Parameters<typeof isBotAttentionSilenced>[2]
const finished: News = { agentState: 'done', outcome: 'success' }
const failed: News = { agentState: 'done', outcome: 'failure' }
const blocked: News = { agentState: 'blocked' }

const ALL_ON: BotNotifications = { needsPermission: true, taskComplete: true, couldNotFinish: true }
const bot = (notifications: BotNotifications) => [{ folderWorkspaceId: 'home', notifications }]

describe('areBotHomeRepliesQuiet', () => {
  it('follows the global setting when the bot has no choice', () => {
    expect(areBotHomeRepliesQuiet({}, false)).toBe(false)
    expect(areBotHomeRepliesQuiet({}, true)).toBe(true)
  })

  it('lets the bot override the global setting', () => {
    expect(areBotHomeRepliesQuiet({ homeReplies: 'quiet' }, false)).toBe(true)
    expect(areBotHomeRepliesQuiet({ homeReplies: 'show' }, true)).toBe(false)
  })
})

describe('isBotAttentionSilenced', () => {
  it('keeps upstream behavior when quiet is off', () => {
    expect(isBotAttentionSilenced(bot(ALL_ON), 'folder:home', finished)).toBe(false)
    expect(
      isBotAttentionSilenced(bot({ ...ALL_ON, taskComplete: false }), 'folder:home', finished)
    ).toBe(true)
  })

  it('silences only finished replies when Home replies are quiet', () => {
    expect(isBotAttentionSilenced(bot(ALL_ON), 'folder:home', finished, true)).toBe(true)
    expect(isBotAttentionSilenced(bot(ALL_ON), 'folder:home', failed, true)).toBe(false)
    expect(isBotAttentionSilenced(bot(ALL_ON), 'folder:home', blocked, true)).toBe(false)
  })

  it('honors a per-bot override of the global setting', () => {
    const shows = bot({ ...ALL_ON, homeReplies: 'show' })
    const quiet = bot({ ...ALL_ON, homeReplies: 'quiet' })
    expect(isBotAttentionSilenced(shows, 'folder:home', finished, true)).toBe(false)
    expect(isBotAttentionSilenced(quiet, 'folder:home', finished, false)).toBe(true)
  })

  it('never silences news from a workspace that is not a bot home', () => {
    expect(isBotAttentionSilenced(bot(ALL_ON), 'folder:other', finished, true)).toBe(false)
  })
})
