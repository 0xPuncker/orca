import React from 'react'
import { Plug, Unplug } from 'lucide-react'
import { toast } from 'sonner'
import { ContextMenuItem } from '@/components/ui/context-menu'
import { useTranslate } from '@/i18n/use-translate'
import { callBotRpc } from '@/lib/bot-hosts'
import { refreshBotGroups } from '@/lib/bot-group-list'
import type { BotGroup } from '../../../../shared/bots/bot-group'
import { botErrorText } from './bot-presentation'

/** Turns the members' bot tools off in this group's rooms, or back on. Running members pick it up
 *  on their next turn. */
export function BotGroupToolsMenuItem({ group }: { group: BotGroup }): React.JSX.Element {
  const t = useTranslate()
  const off = group.botToolsOff === true
  const toggle = async (): Promise<void> => {
    try {
      await callBotRpc(group, 'bots.groups.update', {
        groupId: group.id,
        revision: group.revision,
        botToolsOff: !off
      })
      await refreshBotGroups()
    } catch (error) {
      toast.error(botErrorText(error))
    }
  }
  return (
    <ContextMenuItem onSelect={() => void toggle()}>
      {off ? <Plug className="size-3.5" /> : <Unplug className="size-3.5" />}
      {off
        ? t('bots.groups.botToolsOn', 'Turn bot tools on here')
        : t('bots.groups.botToolsOff', 'Turn bot tools off here')}
    </ContextMenuItem>
  )
}
