import type { PluginHostListEntry } from '../../../../../shared/plugins/plugin-list-entry'
import type { PluginStatusBarOverrides } from '../../../../../shared/plugins/contributions/plugin-status-bar-state'

export const ROUTER_KEYS = ['0xpuncker.0xrouter', 'local.0xrouter'] as const

export function selectStatusRouter(
  plugins: readonly PluginHostListEntry[],
  overrides: PluginStatusBarOverrides
): PluginHostListEntry | undefined {
  return ROUTER_KEYS.map((key) =>
    plugins.find((plugin) => {
      if (
        plugin.pluginKey !== key ||
        !['running', 'restarting', 'idle'].includes(plugin.status) ||
        !plugin.panels.some((panel) => panel.id === '0xrouter')
      ) {
        return false
      }
      return plugin.statusBarItems?.some((item) => {
        const status = { ...item, ...overrides[plugin.pluginKey]?.[item.id] }
        return item.id === 'status' && status.visible !== false && !!(status.text || status.icon)
      })
    })
  ).find((plugin) => plugin !== undefined)
}

export function compactRouterStatus(
  text: string | undefined,
  tooltip: string
): { text: string | undefined; tooltip: string } {
  if (!text) {
    return { text, tooltip }
  }
  const cooling = /^0xrouter: cooling ([a-z0-9._-]+(?:,[a-z0-9._-]+)*)$/i.exec(text)
  if (cooling) {
    return {
      text: `0xRouter · ${cooling[1].split(',').length} cooling`,
      tooltip: `${tooltip} · ${text}`
    }
  }
  if (/^0xrouter: (?:off|observe|enforce)$/i.test(text)) {
    return { text: '0xRouter', tooltip: `${tooltip} · ${text}` }
  }
  return { text: text.replace(/^0xrouter(?=:|\b)/i, '0xRouter'), tooltip }
}
