import type { WorkspaceViewChoice } from '../workspace-view/workspace-view-options'
import { botPreviewSignalPriority, type BotPreviewSignal } from './bot-collapsed-preview'

// Ids and meanings match the projects' Sort by; desktop and phone localize the labels.
export const BOT_SIDEBAR_SORT_CHOICES = [
  { id: 'manual', label: 'Manual', description: 'Drag bots to arrange them. New bots go on top.' },
  {
    id: 'smart',
    label: 'Agent Activity',
    description: 'Bots that need you, then most recent activity.'
  },
  { id: 'recent', label: 'Recent' },
  { id: 'name', label: 'Name' }
] as const satisfies readonly WorkspaceViewChoice<string>[]

export type BotSidebarSortBy = (typeof BOT_SIDEBAR_SORT_CHOICES)[number]['id']

/** The Bots section's "Bot options": how this computer's bots list, on desktop and on a paired phone. */
export type BotSidebarView = {
  sortBy: BotSidebarSortBy
  hidePausedBots: boolean
  /** Bots with nothing running, waiting on the owner, or unread drop off; groups stay. */
  hideSleepingBots: boolean
  /** Agents shared with this account drop off; its own stay. */
  hideSharedBots: boolean
  /** A bot's worker lines with nothing running drop off, as the projects' Hide sleeping. */
  hideSleepingWorkers: boolean
  /** Group chats list before bots; each part keeps the sort. */
  groupsFirst: boolean
  /** Rows the owner pinned, listed above the rest in pin order. */
  pinnedIds: string[]
  /** Favorite group chats: starred and listed first, above pinned rows, in favorite order. */
  favoriteGroupIds: string[]
  /** Every bot row drops off; group chats stay. Cmd+J still finds bots. */
  hideAllBots: boolean
}

// Bounds a relayed or hand-edited list; far above any real sidebar.
const MAX_SIDEBAR_IDS = 500

/** Saved ids, strings only, each once, in their saved order. */
export function normalizeSidebarIds(value: unknown): string[] {
  if (!Array.isArray(value)) {
    return []
  }
  const ids = value.filter((id): id is string => typeof id === 'string' && id.length > 0)
  return [...new Set(ids)].slice(0, MAX_SIDEBAR_IDS)
}

/** `ids` with `id` added at the end, or taken out when already there. */
export function toggledSidebarId(ids: readonly string[], id: string): string[] {
  return ids.includes(id) ? ids.filter((other) => other !== id) : [...ids, id]
}

export const DEFAULT_BOT_SIDEBAR_VIEW: BotSidebarView = {
  sortBy: 'manual',
  hidePausedBots: false,
  hideSleepingBots: false,
  hideSharedBots: false,
  hideSleepingWorkers: false,
  groupsFirst: false,
  pinnedIds: [],
  favoriteGroupIds: [],
  hideAllBots: false
}

/** Saved or relayed options, any missing or unknown field at its default. */
export function normalizeBotSidebarView(value: unknown): BotSidebarView {
  const saved: Partial<Record<keyof BotSidebarView, unknown>> =
    typeof value === 'object' && value !== null ? value : {}
  const sortBy = BOT_SIDEBAR_SORT_CHOICES.find((choice) => choice.id === saved.sortBy)?.id
  return {
    sortBy: sortBy ?? DEFAULT_BOT_SIDEBAR_VIEW.sortBy,
    hidePausedBots: saved.hidePausedBots === true,
    hideSleepingBots: saved.hideSleepingBots === true,
    hideSharedBots: saved.hideSharedBots === true,
    hideSleepingWorkers: saved.hideSleepingWorkers === true,
    groupsFirst: saved.groupsFirst === true,
    pinnedIds: normalizeSidebarIds(saved.pinnedIds),
    favoriteGroupIds: normalizeSidebarIds(saved.favoriteGroupIds),
    hideAllBots: saved.hideAllBots === true
  }
}

/** How many options differ from the default, for the button's badge. */
export function countActiveBotSidebarFilters(view: BotSidebarView): number {
  return (
    Number(view.hidePausedBots) +
    Number(view.hideSleepingBots) +
    Number(view.hideSharedBots) +
    Number(view.hideSleepingWorkers) +
    Number(view.hideAllBots)
  )
}

/** Hide shared agents leaves out agents shared with this account; groups are always its own. */
export function withoutSharedBots<E extends { kind: 'bot' | 'group' }>(
  entries: readonly E[],
  view: BotSidebarView,
  isShared: (entry: E) => boolean
): readonly E[] {
  return view.hideSharedBots
    ? entries.filter((entry) => entry.kind !== 'bot' || !isShared(entry))
    : entries
}

type ArrangedEntry =
  | { kind: 'bot'; id?: string; bot: { name: string; paused: boolean; createdAt?: unknown } }
  | { kind: 'group'; id?: string; group: { name: string; createdAt?: unknown } }

/** Favorite group chats, then pinned rows, each in their saved order; then (with Groups first)
 *  group chats, then the rest, as sorted. */
function withOwnerPlacement<E extends ArrangedEntry>(entries: E[], view: BotSidebarView): E[] {
  const favoriteRank = new Map(view.favoriteGroupIds.map((id, index) => [id, index]))
  const pinRank = new Map(view.pinnedIds.map((id, index) => [id, index]))
  if (favoriteRank.size === 0 && pinRank.size === 0 && !view.groupsFirst) {
    return entries
  }
  const placed = (entry: E): { tier: number; rank: number } => {
    const favorite = entry.kind === 'group' && entry.id !== undefined && favoriteRank.get(entry.id)
    if (typeof favorite === 'number') {
      return { tier: 0, rank: favorite }
    }
    const pin = entry.id === undefined ? undefined : pinRank.get(entry.id)
    if (pin !== undefined) {
      return { tier: 1, rank: pin }
    }
    return { tier: view.groupsFirst && entry.kind === 'group' ? 2 : 3, rank: 0 }
  }
  return entries
    .map((entry, index) => ({ entry, index, ...placed(entry) }))
    .sort(
      (left, right) => left.tier - right.tier || left.rank - right.rank || left.index - right.index
    )
    .map(({ entry }) => entry)
}

export type BotSidebarEntryActivity = {
  /** What its row shows the owner, as the folded preview reads a bot: Needs you, unread or working. */
  signal: BotPreviewSignal
  /** Its newest activity, ms; 0 when never active. */
  activityAt: number
  /** Nothing of it or its workers runs, waits on the owner, or is unread, and none is open. */
  asleep: boolean
}

/** How recent a row is: its newest activity, else when it was made, since a new home has none yet. */
export function botSidebarEntryRecency(entry: ArrangedEntry, activityAt: number): number {
  const createdAt = entry.kind === 'bot' ? entry.bot.createdAt : entry.group.createdAt
  return typeof createdAt === 'number' && createdAt > activityAt ? createdAt : activityAt
}

/** The Bots section's rows as the options list them; entries come in saved (Manual) order, which breaks ties. */
export function arrangeBotSidebarEntries<E extends ArrangedEntry>(
  entries: readonly E[],
  view: BotSidebarView,
  activityOf: (entry: E) => BotSidebarEntryActivity
): E[] {
  // Groups are rooms the owner made on purpose; only bots pause or sleep.
  const activities = new Map<E, BotSidebarEntryActivity>()
  const activity = (entry: E): BotSidebarEntryActivity => {
    let read = activities.get(entry)
    if (!read) {
      read = activityOf(entry)
      activities.set(entry, read)
    }
    return read
  }
  const pinned = new Set(view.pinnedIds)
  const shown = entries.filter(
    (entry) =>
      entry.kind !== 'bot' ||
      (entry.id !== undefined && pinned.has(entry.id)) ||
      (!view.hideAllBots &&
        (!view.hidePausedBots || !entry.bot.paused) &&
        (!view.hideSleepingBots || !activity(entry).asleep))
  )
  if (view.sortBy === 'manual') {
    return withOwnerPlacement(shown, view)
  }
  const name = (entry: E): string => (entry.kind === 'bot' ? entry.bot.name : entry.group.name)
  if (view.sortBy === 'name') {
    const collator = new Intl.Collator(undefined, { sensitivity: 'base' })
    return withOwnerPlacement(
      shown
        .map((entry, index) => ({ entry, index }))
        .sort(
          (left, right) =>
            collator.compare(name(left.entry), name(right.entry)) || left.index - right.index
        )
        .map(({ entry }) => entry),
      view
    )
  }
  // Agent Activity ranks as the folded preview and the projects' order do: Needs you, unread, working, idle.
  const ranked = shown.map((entry, index) => {
    const { signal, activityAt } = activity(entry)
    return {
      entry,
      index,
      priority: view.sortBy === 'smart' ? botPreviewSignalPriority(signal) : 0,
      activityAt: botSidebarEntryRecency(entry, activityAt)
    }
  })
  return withOwnerPlacement(
    ranked
      .sort(
        (left, right) =>
          left.priority - right.priority ||
          right.activityAt - left.activityAt ||
          left.index - right.index
      )
      .map(({ entry }) => entry),
    view
  )
}
