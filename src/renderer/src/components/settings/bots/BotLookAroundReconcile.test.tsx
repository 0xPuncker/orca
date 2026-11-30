// @vitest-environment happy-dom
// An acknowledged Custom draft must not overwrite a newer saved schedule on close, and a schedule
// edit made while a zone choice is pending must survive close.
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { useState, useSyncExternalStore, type ReactNode } from 'react'
import { afterEach, beforeEach, expect, it, vi, type Mock } from 'vitest'
import { patchLookAround, type BotLookAround } from '../../../../../shared/bots/bot-look-around'
import type { BotUpdateParams } from '../../../../../shared/rpc-contract/bots-params'
import type * as LookAroundCopy from '@/components/bots/bot-look-around-copy'
import type * as LookAroundStatusModule from '@/components/bots/use-look-around-status'
import { publishBots, readBots, subscribeToBotChanges } from '@/lib/bot-catalog-snapshot'
import type * as BotHosts from '@/lib/bot-hosts'

type LookAroundStatus = LookAroundStatusModule.LookAroundStatus

const mocks = vi.hoisted(
  (): {
    status: LookAroundStatus | null
    probe: Mock<() => Promise<LookAroundStatus>>
  } => ({
    status: null,
    probe: vi.fn()
  })
)
vi.mock('@/lib/bot-hosts', async (original) => ({
  ...(await original<typeof BotHosts>()),
  callBotRpc: mocks.probe
}))
vi.mock('@/components/bots/use-bot-host-read', () => ({
  createBotHostRead: () => ({ request: () => {} }),
  useBotHostRead: () => null
}))
vi.mock('@/components/bots/use-look-around-status', async (original) => ({
  ...(await original<typeof LookAroundStatusModule>()),
  useLookAroundStatus: () => mocks.status,
  useLookAroundReadError: () => null,
  useLookAroundFailing: () => 0,
  refreshLookAroundStatus: vi.fn()
}))
vi.mock('./BotLookAroundStatus', () => ({
  BotLookAroundStatus: ({ unsaved }: { unsaved: boolean }) => (
    <p>{unsaved ? 'Not saved' : 'Saved'}</p>
  )
}))
vi.mock('@/components/bots/bot-presentation', () => ({ botAgentLabel: () => 'Claude Code' }))
vi.mock('@/components/bots/use-bot-activity', () => ({ useBotActivity: () => ({}) }))
vi.mock('@/components/bots/use-bot-host-label', () => ({ useBotHostLabel: () => 'Server' }))
vi.mock('@/components/bots/bot-look-around-copy', async (original) => ({
  ...(await original<typeof LookAroundCopy>()),
  viewerTimeZone: () => 'America/Los_Angeles'
}))
vi.mock('@/components/ui/select', () => ({
  Select: ({
    children,
    value,
    onValueChange
  }: {
    children: ReactNode
    value: string
    onValueChange: (value: string) => void
  }) => (
    <select value={value} onChange={(e) => onValueChange(e.target.value)}>
      {children}
    </select>
  ),
  SelectTrigger: () => null,
  SelectValue: () => null,
  SelectSeparator: () => null,
  SelectContent: ({ children }: { children: ReactNode }) => <>{children}</>,
  SelectItem: ({ children, value }: { children: ReactNode; value: string }) => (
    <option value={value}>{children}</option>
  )
}))

import { BotLookAroundSection } from './BotLookAroundSection'
import { lookAroundEditorBot as base } from './look-around-editor.test-fixture'

const hostStatus = (setting: BotLookAround): LookAroundStatus => ({
  setting,
  upNext: { running: false, seenAt: 0, hostTimeZone: 'UTC' }
})

/** Settings bound to a live saved bot: our saves and saves from elsewhere both reach the editor. */
function live(initial: BotLookAround) {
  let saved = initial
  const publish = (): void => publishBots([{ ...base, lookAround: saved }])
  mocks.probe.mockImplementation(async () => hostStatus(saved))
  publish()
  const update = vi.fn(async ({ lookAround }: BotUpdateParams['updates']) => {
    saved = patchLookAround(saved, lookAround ?? {}, 0, 'UTC')
    publish()
    return null
  })
  function Settings(): React.JSX.Element | null {
    const [bot] = useSyncExternalStore(subscribeToBotChanges, readBots)
    const [open, setOpen] = useState(true)
    return (
      <>
        <button onClick={() => setOpen(false)}>Back</button>
        {open && bot ? <BotLookAroundSection bot={bot} update={update} /> : null}
      </>
    )
  }
  return {
    update,
    saved: () => saved,
    render: () => render(<Settings />),
    /** A save from elsewhere (the bot, another client). */
    external: (next: Partial<BotLookAround>, refreshCatalog = true) =>
      act(() => {
        saved = { ...saved, ...next }
        if (refreshCatalog) {
          publish()
        }
      }),
    close: () => act(() => fireEvent.click(screen.getByRole('button', { name: 'Back' })))
  }
}

beforeEach(() => {
  mocks.status = hostStatus(base.lookAround!)
  mocks.probe.mockReset()
})
afterEach(() => {
  cleanup()
  publishBots([])
})

it.each<[string, boolean, boolean]>([
  ['after an acknowledged edit, closing', true, true],
  ['after an acknowledged edit, staying open', true, false],
  ['with no prior edit, closing', false, true]
])('a newer saved schedule wins %s Settings', async (_name, edit, close) => {
  const settings = live(base.lookAround!)
  settings.render()
  if (edit) {
    const hour = screen.getAllByRole('textbox', { name: 'Hour' })[0]!
    fireEvent.focus(hour)
    fireEvent.change(hour, { target: { value: '07' } })
    await act(async () => fireEvent.blur(hour))
    expect(settings.saved().times).toEqual(['07:30', '14:00'])
  }
  settings.external({ times: ['10:00', '16:00'] })
  expect(screen.getAllByRole('textbox', { name: 'Hour' })[0]).toHaveProperty('value', '10')
  const indicator = screen.getByText(/Saved|Not saved/).textContent
  settings.update.mockClear()
  if (close) {
    settings.close()
  }
  await act(async () => {})
  expect({
    indicator,
    writes: settings.update.mock.calls,
    times: settings.saved().times
  }).toEqual({ indicator: 'Saved', writes: [], times: ['10:00', '16:00'] })
})

it.each([true, false])(
  'keeps a preset chosen while a first zone is pending (close before it resolves=%s)',
  async (close) => {
    const zone = Promise.withResolvers<LookAroundStatus>()
    const unzoned = { ...base.lookAround!, every: 'every-4h' as const, timezone: undefined }
    mocks.status = { setting: unzoned, upNext: { running: false, seenAt: 0, hostTimeZone: 'UTC' } }
    const settings = live(unzoned)
    mocks.probe.mockReturnValueOnce(zone.promise)
    settings.render()
    fireEvent.click(screen.getByRole('button', { name: 'Change' }))
    fireEvent.change(screen.getAllByRole('combobox')[1]!, { target: { value: 'UTC' } })
    fireEvent.change(screen.getAllByRole('combobox')[0]!, { target: { value: 'mornings' } })
    if (close) {
      settings.close()
    }
    await act(async () => zone.resolve(hostStatus(unzoned)))
    await act(async () => {})
    expect(settings.saved()).toMatchObject({ every: 'mornings', timezone: 'UTC' })
  }
)

it('a preset chosen while a first zone is pending saves nothing if the zone is refused', async () => {
  const zone = Promise.withResolvers<LookAroundStatus>()
  const unzoned = { ...base.lookAround!, every: 'every-4h' as const, timezone: undefined }
  mocks.status = { setting: unzoned, upNext: { running: false, seenAt: 0, hostTimeZone: 'UTC' } }
  const settings = live(unzoned)
  mocks.probe.mockReturnValueOnce(zone.promise).mockRejectedValue(new Error('offline'))
  settings.render()
  fireEvent.click(screen.getByRole('button', { name: 'Change' }))
  fireEvent.change(screen.getAllByRole('combobox')[1]!, { target: { value: 'UTC' } })
  fireEvent.change(screen.getAllByRole('combobox')[0]!, { target: { value: 'mornings' } })
  settings.close()
  await act(async () => zone.reject(new Error('offline')))
  await act(async () => {})
  expect(settings.update).not.toHaveBeenCalled()
  expect(settings.saved()).toMatchObject({ every: 'every-4h', timezone: undefined })
})

it.each<[string, () => HTMLElement, string[]]>([
  ['Add', () => screen.getByRole('button', { name: '+ Add time' }), ['09:30', '14:00', '15:00']],
  ['Remove', () => screen.getAllByRole('button', { name: /^Remove/ })[1]!, ['09:30']]
])(
  'a newer saved schedule survives tabbing out after %s with focus kept in the times',
  async (_name, button, afterClick) => {
    const settings = live(base.lookAround!)
    settings.render()
    const target = button()
    fireEvent.focusIn(target)
    await act(async () => fireEvent.click(target))
    expect(settings.saved().times).toEqual(afterClick)
    settings.external({ times: ['10:00', '16:00'] })
    settings.update.mockClear()
    await act(async () => fireEvent.focusOut(screen.getAllByRole('textbox', { name: 'Hour' })[0]!))
    expect({
      writes: settings.update.mock.calls,
      times: settings.saved().times,
      shown: screen
        .getAllByRole<HTMLInputElement>('textbox', { name: 'Hour' })
        .map((field) => field.value)
    }).toEqual({ writes: [], times: ['10:00', '16:00'], shown: ['10', '4'] })
  }
)

const hours = (): string[] =>
  screen.getAllByRole<HTMLInputElement>('textbox', { name: 'Hour' }).map((field) => field.value)

function editFirstHour(): void {
  const hour = screen.getAllByRole('textbox', { name: 'Hour' })[0]!
  act(() => hour.focus())
  fireEvent.change(hour, { target: { value: '7' } })
  act(() => hour.blur())
}

it.each(['stay open', 'close after the external save', 'close before the external save'])(
  'keeps an external schedule when a pending save succeeds and we %s',
  async (when) => {
    const preflight = Promise.withResolvers<LookAroundStatus>()
    const settings = live(base.lookAround!)
    mocks.probe.mockReturnValue(preflight.promise)
    settings.render()
    editFirstHour()
    expect(settings.saved().times).toEqual(['09:30', '14:00'])

    if (when === 'close before the external save') {
      settings.close()
    }
    settings.external({ times: ['10:00', '16:00'] })
    if (when === 'close after the external save') {
      settings.close()
    }
    await act(async () => preflight.resolve(hostStatus(base.lookAround!)))

    expect(settings.saved().times).toEqual(['10:00', '16:00'])
    expect(settings.update).not.toHaveBeenCalled()
  }
)

it.each([
  'open with a stale catalog',
  'closed with a stale catalog',
  'closed without a catalog entry'
])('keeps the host schedule seen by a pending preflight when Settings is %s', async (editor) => {
  const settings = live(base.lookAround!)
  const preflight = Promise.withResolvers<LookAroundStatus>()
  mocks.probe.mockReturnValue(preflight.promise)
  settings.render()
  editFirstHour()
  if (editor !== 'open with a stale catalog') {
    settings.close()
  }
  if (editor === 'closed without a catalog entry') {
    act(() => publishBots([]))
  }
  settings.external({ times: ['10:00', '16:00'] }, false)
  await act(async () => preflight.resolve(hostStatus(settings.saved())))

  expect(settings.saved().times).toEqual(['10:00', '16:00'])
  expect(settings.update).not.toHaveBeenCalled()
})

it('saves a deferred schedule edit after Settings closes when the host schedule stayed the same', async () => {
  const settings = live(base.lookAround!)
  const preflight = Promise.withResolvers<LookAroundStatus>()
  mocks.probe.mockReturnValue(preflight.promise)
  settings.render()
  editFirstHour()
  settings.close()
  act(() => publishBots([]))
  expect(settings.saved().times).toEqual(['09:30', '14:00'])
  expect(settings.update).not.toHaveBeenCalled()

  await act(async () => preflight.resolve(hostStatus(settings.saved())))

  expect(settings.saved().times).toEqual(['07:30', '14:00'])
})

it.each(['the host preflight', 'the catalog'])(
  'keeps an external timezone seen by %s while a zone save is pending',
  async (source) => {
    const settings = live(base.lookAround!)
    const preflight = Promise.withResolvers<LookAroundStatus>()
    mocks.probe.mockReturnValue(preflight.promise)
    settings.render()
    fireEvent.click(screen.getByRole('button', { name: 'Change' }))
    fireEvent.change(screen.getAllByRole('combobox')[1]!, {
      target: { value: 'America/Los_Angeles' }
    })
    const refreshCatalog = source === 'the catalog'
    settings.external({ timezone: 'Asia/Tokyo' }, refreshCatalog)
    await act(async () =>
      preflight.resolve(hostStatus(refreshCatalog ? base.lookAround! : settings.saved()))
    )

    expect(settings.saved().timezone).toBe('Asia/Tokyo')
    expect(settings.update).not.toHaveBeenCalled()
  }
)

it('keeps the host timezone while saving the independent schedule from a pending zone answer', async () => {
  const settings = live({ ...base.lookAround!, timezone: undefined })
  const preflight = Promise.withResolvers<LookAroundStatus>()
  mocks.probe.mockReturnValue(preflight.promise)
  settings.render()
  editFirstHour()
  fireEvent.click(screen.getByRole('button', { name: /Server/ }))
  settings.external({ timezone: 'Asia/Tokyo' }, false)
  await act(async () => preflight.resolve(hostStatus(settings.saved())))

  expect(settings.saved()).toMatchObject({ times: ['07:30', '14:00'], timezone: 'Asia/Tokyo' })
})

it('keeps an external schedule and zone when a schedule edit was waiting for a zone', async () => {
  const settings = live({ ...base.lookAround!, timezone: undefined })
  settings.render()
  const hour = screen.getAllByRole('textbox', { name: 'Hour' })[0]!
  act(() => hour.focus())
  fireEvent.change(hour, { target: { value: '7' } })
  act(() => hour.blur())
  await act(async () => {})
  expect(settings.saved().times).toEqual(['09:30', '14:00'])

  settings.external({ times: ['10:00', '16:00'], timezone: 'Asia/Tokyo' })
  await act(async () => {})

  expect(settings.saved()).toMatchObject({ times: ['10:00', '16:00'], timezone: 'Asia/Tokyo' })
})

it('adopts subsequent saves once a saved schedule matches the focused single-digit draft', async () => {
  const settings = live(base.lookAround!)
  settings.render()
  const hour = screen.getAllByRole('textbox', { name: 'Hour' })[0]!
  act(() => hour.focus())
  fireEvent.change(hour, { target: { value: '7' } })

  settings.external({ times: ['07:30', '14:00'] })
  settings.external({ times: ['10:00', '16:00'] })
  const currentHour = screen.getAllByRole('textbox', { name: 'Hour' })[0]!
  act(() => currentHour.focus())
  await act(async () => currentHour.blur())

  expect(settings.saved().times).toEqual(['10:00', '16:00'])
})

it('a newer saved schedule survives tabbing out after retyping a saved hour', async () => {
  const settings = live(base.lookAround!)
  settings.render()
  const hour = screen.getAllByRole('textbox', { name: 'Hour' })[0]!
  fireEvent.focusIn(hour)
  // "09" over 9:30 is the saved time again: nothing to save.
  fireEvent.change(hour, { target: { value: '09' } })
  settings.external({ times: ['10:00', '16:00'] })
  await act(async () => fireEvent.focusOut(screen.getAllByRole('textbox', { name: 'Hour' })[0]!))
  expect({
    times: settings.saved().times,
    shown: hours(),
    indicator: screen.getByText(/^(Saved|Not saved)$/).textContent
  }).toEqual({ times: ['10:00', '16:00'], shown: ['10', '4'], indicator: 'Saved' })
})

it('a list too close to save stays the shown draft when a newer schedule is saved', async () => {
  const settings = live({ ...base.lookAround!, times: ['09:30', '11:00'] })
  settings.render()
  const hour = screen.getAllByRole('textbox', { name: 'Hour' })[1]!
  fireEvent.focusIn(hour)
  // 10:00 is half an hour from 9:30, so the list can't save; Tab out keeps it as the draft.
  fireEvent.change(hour, { target: { value: '10' } })
  await act(async () => fireEvent.focusOut(hour))
  settings.external({ times: ['12:00', '16:00'] })
  expect({
    times: settings.saved().times,
    shown: hours(),
    indicator: screen.getByText(/^(Saved|Not saved)$/).textContent
  }).toEqual({ times: ['12:00', '16:00'], shown: ['9', '10'], indicator: 'Not saved' })
})

// What Settings shows when it closes is what stays saved: a draft a save already took (even one the
// host refused) gives way to a newer schedule, while typed rows stay the owner's draft and save.
it.each<[string, boolean, boolean, { shown: string[]; indicator: string; times: string[] }]>([
  [
    'a refused save',
    true,
    false,
    { shown: ['10', '4'], indicator: 'Saved', times: ['10:00', '16:00'] }
  ],
  [
    'a refused save, reopened',
    true,
    true,
    { shown: ['10', '4'], indicator: 'Saved', times: ['10:00', '16:00'] }
  ],
  [
    'a typed hour, reopened',
    false,
    true,
    { shown: ['7', '2'], indicator: 'Not saved', times: ['07:30', '14:00'] }
  ],
  [
    'a typed hour',
    false,
    false,
    { shown: ['7', '2'], indicator: 'Not saved', times: ['07:30', '14:00'] }
  ]
])(
  'a newer saved schedule meets %s, then Settings closes',
  async (_name, blur, reopen, expected) => {
    const settings = live(base.lookAround!)
    settings.render()
    const hour = screen.getAllByRole('textbox', { name: 'Hour' })[0]!
    fireEvent.focusIn(hour)
    fireEvent.change(hour, { target: { value: '7' } })
    if (blur) {
      // The host can't be reached for the save on blur; it can by the time Settings closes.
      mocks.probe.mockRejectedValueOnce(new Error('offline'))
      await act(async () => fireEvent.focusOut(hour))
    }
    if (reopen) {
      const toggle = () => screen.getByRole('switch', { name: 'Look around' })
      await act(async () => fireEvent.click(toggle()))
      await act(async () => fireEvent.click(toggle()))
    }
    settings.external({ times: ['10:00', '16:00'] })
    const shown = { shown: hours(), indicator: screen.getByText(/^(Saved|Not saved)$/).textContent }
    settings.close()
    await act(async () => {})
    expect({ ...shown, times: settings.saved().times }).toEqual(expected)
  }
)
