import React from 'react'
import { Pin, Star, StarOff } from 'lucide-react'
import { ContextMenuItem } from '@/components/ui/context-menu'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '@/store'
import { appStoreActions } from '@/store/actions'
import { toggledSidebarId } from '../../../../shared/bots/bot-sidebar-view'

/** After a Bots row's name: a star on a favorite group chat, else a pin on a pinned row. */
export function BotSidebarPlacementMark({
  entryId
}: {
  entryId: string
}): React.JSX.Element | null {
  const t = useTranslate()
  const favorite = useAppStore((s) => s.botSidebarView.favoriteGroupIds.includes(entryId))
  const pinned = useAppStore((s) => s.botSidebarView.pinnedIds.includes(entryId))
  if (favorite) {
    return (
      <Star
        aria-label={t('bots.row.favoriteMark', 'Favorite')}
        className="size-3 shrink-0 fill-current text-annotation-highlight"
      />
    )
  }
  return pinned ? (
    <Pin
      aria-label={t('bots.row.pinnedMark', 'Pinned')}
      className="size-3 shrink-0 text-muted-foreground"
    />
  ) : null
}

/** Add a group chat to favorites, or take it out. */
export function BotGroupFavoriteMenuItem({ entryId }: { entryId: string }): React.JSX.Element {
  const t = useTranslate()
  const favorite = useAppStore((s) => s.botSidebarView.favoriteGroupIds.includes(entryId))
  return (
    <ContextMenuItem
      onSelect={() =>
        appStoreActions.setBotSidebarView({
          favoriteGroupIds: toggledSidebarId(
            useAppStore.getState().botSidebarView.favoriteGroupIds,
            entryId
          )
        })
      }
    >
      {favorite ? <StarOff className="size-3.5" /> : <Star className="size-3.5" />}
      {favorite
        ? t('bots.groups.removeFavorite', 'Remove from favorites')
        : t('bots.groups.addFavorite', 'Add to favorites')}
    </ContextMenuItem>
  )
}
