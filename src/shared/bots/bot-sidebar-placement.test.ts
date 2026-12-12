import { describe, expect, it } from 'vitest'
import {
  arrangeBotSidebarEntries,
  countActiveBotSidebarFilters,
  DEFAULT_BOT_SIDEBAR_VIEW,
  normalizeBotSidebarView,
  toggledSidebarId,
  type BotSidebarEntryActivity
} from './bot-sidebar-view'
import { BotSidebarViewParam } from '../rpc-contract/client-ui/client-ui-bot-params'

type Entry =
  | { kind: 'bot'; id: string; bot: { name: string; paused: boolean } }
  | { kind: 'group'; id: string; group: { name: string } }

const bot = (id: string): Entry => ({ kind: 'bot', id, bot: { name: id, paused: false } })
const group = (id: string): Entry => ({ kind: 'group', id, group: { name: id } })
const ids = (entries: readonly Entry[]): string[] => entries.map((entry) => entry.id)
const awake = (): BotSidebarEntryActivity => ({ signal: null, activityAt: 0, asleep: false })

const entries = [bot('b1'), group('g1'), bot('b2'), group('g2'), bot('b3')]

describe('Bots section owner placement', () => {
  it('keeps the saved order when nothing is pinned and groups are mixed', () => {
    expect(ids(arrangeBotSidebarEntries(entries, DEFAULT_BOT_SIDEBAR_VIEW, awake))).toEqual(
      ids(entries)
    )
  })

  it('lists pinned rows first in pin order, under every sort', () => {
    for (const sortBy of ['manual', 'smart', 'recent', 'name'] as const) {
      const view = { ...DEFAULT_BOT_SIDEBAR_VIEW, sortBy, pinnedIds: ['b3', 'g1'] }
      expect(ids(arrangeBotSidebarEntries(entries, view, awake)).slice(0, 2)).toEqual(['b3', 'g1'])
    }
  })

  it('puts group chats before bots with Groups first, after pinned rows', () => {
    const view = { ...DEFAULT_BOT_SIDEBAR_VIEW, groupsFirst: true, pinnedIds: ['b2'] }
    expect(ids(arrangeBotSidebarEntries(entries, view, awake))).toEqual([
      'b2',
      'g1',
      'g2',
      'b1',
      'b3'
    ])
  })

  it('lists favorite group chats above pinned rows, and never a bot as a favorite', () => {
    const view = {
      ...DEFAULT_BOT_SIDEBAR_VIEW,
      sortBy: 'name' as const,
      pinnedIds: ['b3'],
      favoriteGroupIds: ['g2', 'b1']
    }
    expect(ids(arrangeBotSidebarEntries(entries, view, awake)).slice(0, 2)).toEqual(['g2', 'b3'])
  })

  it('keeps pinned bots and groups under each visibility filter and their combination', () => {
    const rows: Entry[] = [
      { kind: 'bot', id: 'hidden', bot: { name: 'hidden', paused: true } },
      group('room'),
      { kind: 'bot', id: 'pinned', bot: { name: 'pinned', paused: true } }
    ]
    const asleep = (): BotSidebarEntryActivity => ({ signal: null, activityAt: 0, asleep: true })
    for (const filters of [
      { hideAllBots: true },
      { hidePausedBots: true },
      { hideSleepingBots: true },
      { hideAllBots: true, hidePausedBots: true, hideSleepingBots: true }
    ]) {
      const view = { ...DEFAULT_BOT_SIDEBAR_VIEW, ...filters, pinnedIds: ['pinned'] }
      expect(ids(arrangeBotSidebarEntries(rows, view, asleep))).toEqual(['pinned', 'room'])
      expect(countActiveBotSidebarFilters(view)).toBe(Object.keys(filters).length)
    }
  })

  it('ignores pins of rows that are gone', () => {
    const view = { ...DEFAULT_BOT_SIDEBAR_VIEW, pinnedIds: ['missing', 'b2'] }
    expect(ids(arrangeBotSidebarEntries(entries, view, awake))[0]).toBe('b2')
  })

  it('toggles an id in and out of a list', () => {
    expect(toggledSidebarId(['a'], 'b')).toEqual(['a', 'b'])
    expect(toggledSidebarId(['a', 'b'], 'a')).toEqual(['b'])
  })

  it('reads old or bad saved options as no pins and mixed groups', () => {
    expect(normalizeBotSidebarView({ sortBy: 'manual' })).toMatchObject({
      groupsFirst: false,
      pinnedIds: [],
      favoriteGroupIds: [],
      hideAllBots: false
    })
    expect(
      normalizeBotSidebarView({ groupsFirst: true, pinnedIds: ['a', 'a', 3, '', 'b'] })
    ).toMatchObject({ groupsFirst: true, pinnedIds: ['a', 'b'] })
  })

  it('carries pins and Groups first through ui.set', () => {
    const view = { ...DEFAULT_BOT_SIDEBAR_VIEW, groupsFirst: true, pinnedIds: ['a'] }
    expect(BotSidebarViewParam.parse(view)).toMatchObject({ groupsFirst: true, pinnedIds: ['a'] })
  })
})
