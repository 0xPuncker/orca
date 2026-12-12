import React from 'react'
import { Pin, PinOff } from 'lucide-react'
import { ContextMenuItem } from '@/components/ui/context-menu'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '@/store'
import { appStoreActions } from '@/store/actions'
import { toggledSidebarId } from '../../../../shared/bots/bot-sidebar-view'

/** Pin or unpin a Bots section row; pinned rows list first, in pin order. */
export function BotSidebarPinMenuItem({ entryId }: { entryId: string }): React.JSX.Element {
  const t = useTranslate()
  const pinned = useAppStore((s) => s.botSidebarView.pinnedIds.includes(entryId))
  return (
    <ContextMenuItem
      onSelect={() =>
        appStoreActions.setBotSidebarView({
          pinnedIds: toggledSidebarId(useAppStore.getState().botSidebarView.pinnedIds, entryId)
        })
      }
    >
      {pinned ? <PinOff className="size-3.5" /> : <Pin className="size-3.5" />}
      {pinned ? t('bots.row.unpin', 'Unpin') : t('bots.row.pin', 'Pin to top')}
    </ContextMenuItem>
  )
}
