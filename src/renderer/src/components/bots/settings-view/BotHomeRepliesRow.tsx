import React from 'react'
import { SettingsInsetRow } from './BotSettingsRows'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '@/store'
import type { Bot, BotNotifications } from '../../../../../shared/bot-types'

type Choice = 'global' | NonNullable<BotNotifications['homeReplies']>
const CHOICES: readonly Choice[] = ['global', 'show', 'quiet']

/** This bot's Home replies: follow the global Quiet bots' Home replies, or override it. */
export function BotHomeRepliesRow({
  bot,
  onChange
}: {
  bot: Bot
  onChange: (notifications: BotNotifications) => void
}): React.JSX.Element {
  const t = useTranslate()
  const globalQuiet = useAppStore((s) => s.settings?.notifications?.botHomeRepliesQuiet === true)
  const title = t('settings.bots.homeReplies', 'Home Chat replies')
  const label = (choice: Choice): string =>
    choice === 'show'
      ? t('settings.bots.homeRepliesShow', 'Notify')
      : choice === 'quiet'
        ? t('settings.bots.homeRepliesQuiet', 'Quiet')
        : globalQuiet
          ? t('settings.bots.homeRepliesGlobalQuiet', 'Default (quiet)')
          : t('settings.bots.homeRepliesGlobalShow', 'Default (notify)')
  return (
    <SettingsInsetRow
      title={title}
      detail={t(
        'settings.bots.homeRepliesDescription',
        'Quiet sends no notification or unread when this bot finishes a reply in its home, so it reaches you in group chats.'
      )}
      wrapDetail
      end={
        <Select
          value={bot.notifications.homeReplies ?? 'global'}
          onValueChange={(next) => {
            const { homeReplies: _previous, ...rest } = bot.notifications
            onChange(next === 'show' || next === 'quiet' ? { ...rest, homeReplies: next } : rest)
          }}
        >
          <SelectTrigger size="xs" aria-label={title}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {CHOICES.map((choice) => (
              <SelectItem key={choice} value={choice}>
                {label(choice)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      }
    />
  )
}
