// @vitest-environment happy-dom
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { createRef } from 'react'
import { cleanup, render } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import type { BotGroupTurn as Turn } from '../../../../shared/bots/bot-group'
import { BotGroupTurn } from './BotGroupTurn'
import { BotGroupTranscriptRows } from './bot-group-transcript-rows'

const avatarMock = vi.hoisted(() => ({
  readBotAvatarPng: vi.fn<(bot: { id: string }) => Promise<string | null>>(async () => null)
}))

vi.mock('@/lib/bot-catalog', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  readBotAvatarPng: (bot: { id: string }) => avatarMock.readBotAvatarPng(bot)
}))

const turn: Turn = {
  operationId: 'room-op',
  botId: 'bot-1',
  botName: 'Triage',
  avatar: null,
  agent: 'claude',
  sessionId: 'bot-group-member-1',
  frozenItems: []
}

afterEach(() => {
  cleanup()
  avatarMock.readBotAvatarPng.mockReset()
  avatarMock.readBotAvatarPng.mockResolvedValue(null)
  vi.unstubAllGlobals()
})

function renderTurn(
  shown: Turn,
  fallbackAvatar?: React.ComponentProps<typeof BotGroupTurn>['fallbackAvatar']
) {
  return render(
    <TooltipProvider>
      <BotGroupTurn
        hostId="local"
        turn={shown}
        fallbackAvatar={fallbackAvatar}
        files={null}
        roomLinks={{ onLinkClick: undefined, request: () => {}, rootRef: createRef() }}
        roomRows={new BotGroupTranscriptRows()}
        tabId="room-tab"
        isVisible
        onStop={() => {}}
        onReply={() => {}}
        scrollMessageToTop={() => {}}
      />
    </TooltipProvider>
  )
}

it("draws the member's outfit as it was when the turn ran", async () => {
  // The outfit's art is a bundled file the page fetches; serve it from the checkout.
  vi.stubGlobal('fetch', async (url: string) => {
    const path = decodeURIComponent(new URL(url, 'http://test').pathname).replace(/^\/@fs/, '')
    const file = path.startsWith(process.cwd()) ? path : join(process.cwd(), path)
    return new Response(await readFile(file))
  })
  const view = renderTurn({ ...turn, avatar: 'mascot:A1', avatarOutfit: 'tie' })
  await vi.waitFor(() =>
    expect(view.container.querySelector('img[src*="outfits/small/tie.webp"]')).not.toBeNull()
  )
})

it('renders an uploaded bot avatar from turn.avatar or fallbackAvatar instead of the initial', async () => {
  avatarMock.readBotAvatarPng.mockResolvedValue('iVBORw0KGgo=')
  const view = renderTurn(
    { ...turn, botId: 'bot-boss', botName: 'Boss', avatar: null },
    { avatar: 'upload:1ce8d56e29fb2c71' }
  )
  await vi.waitFor(() =>
    expect(
      view.container.querySelector('img[src="data:image/png;base64,iVBORw0KGgo="]')
    ).not.toBeNull()
  )
})
