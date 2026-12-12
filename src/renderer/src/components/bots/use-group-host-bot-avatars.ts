import { useMemo } from 'react'
import type { BotGroupMessage } from '../../../../shared/bots/bot-group'
import { useBots } from '@/lib/bot-catalog'

export function useGroupHostBotAvatars(hostId: string | undefined) {
  const bots = useBots()
  const avatars = useMemo(() => {
    const groupHostId = hostId
    if (!groupHostId) {
      return new Map<
        string,
        {
          avatar: string | null
          avatarColor?: BotGroupMessage['turns'][number]['avatarColor']
          avatarOutfit?: BotGroupMessage['turns'][number]['avatarOutfit']
        }
      >()
    }
    return new Map(
      bots
        .filter((entry) => entry.hostId === groupHostId)
        .map((entry) => [
          entry.id,
          {
            avatar: entry.avatar,
            avatarColor: entry.avatarColor,
            avatarOutfit: entry.avatarOutfit
          }
        ])
    )
  }, [bots, hostId])
  return { bots, avatars }
}
