import type { ActiveRightSidebarTab } from '../../../../../shared/ui-chrome/ui-chrome-types'

const ROUTER_STATUS_TABS = [
  'plugin:0xpuncker.0xrouter/0xrouter-status',
  'plugin:local.0xrouter/0xrouter-status'
]
const ROUTER_FULL_TABS = [
  'plugin:0xpuncker.0xrouter/0xrouter',
  'plugin:local.0xrouter/0xrouter'
] as const

export function recoverRouterStatusRoute(
  tab: ActiveRightSidebarTab,
  visible: readonly { id: ActiveRightSidebarTab }[],
  installed: ReadonlySet<string>
): ActiveRightSidebarTab {
  const index = ROUTER_STATUS_TABS.indexOf(tab)
  if (index === -1) {
    return tab
  }
  return (
    visible.find((item) => ROUTER_FULL_TABS.some((key) => key === item.id))?.id ??
    (installed.has(ROUTER_FULL_TABS[index]) ? ROUTER_FULL_TABS[index] : tab)
  )
}
