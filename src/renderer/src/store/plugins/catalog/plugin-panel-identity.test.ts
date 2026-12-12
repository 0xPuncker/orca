import { expect, it } from 'vitest'
import type { PluginHostListEntry } from '../../../../../shared/plugins/plugin-list-entry'
import { collectActivePluginPanels } from './plugin-contribution-catalog'

function plugin(pluginKey: string, name: string, publisher: string): PluginHostListEntry {
  return {
    pluginKey,
    consentFingerprint: null,
    name,
    version: '1.0.0',
    publisher,
    status: 'running',
    needsReconsent: false,
    isDev: false,
    official: false,
    bundled: false,
    capabilities: [],
    commands: [],
    hasWorker: false,
    restarts: 0,
    panels: [{ id: 'main', title: 'Dashboard', tabKey: `plugin:${pluginKey}/main` }]
  }
}

it('names two blank-named plugins of one publisher by their distinct plugin keys', () => {
  const panels = collectActivePluginPanels([
    plugin('acme.db', '', 'acme'),
    plugin('acme.logs', ' ', 'acme')
  ])
  // Why: the publisher is added only to a clashing name, so the key must be the name first.
  expect(panels.map((panel) => panel.pluginName)).toEqual(['acme.db', 'acme.logs'])
})

it('keeps the publisher on a named plugin that clashes with another plugin', () => {
  const panels = collectActivePluginPanels([
    plugin('acme.db', 'Dashboard', 'acme'),
    plugin('beta.db', 'Dashboard', 'beta')
  ])
  expect(panels.map((panel) => panel.pluginName)).toEqual(['Dashboard (acme)', 'Dashboard (beta)'])
})

it('hides only the compact router contribution from the sidebar', () => {
  const router = plugin('0xpuncker.0xrouter', '0xRouter', '0xpuncker')
  const other = plugin('other.plugin', 'Other', 'other')
  const status = { id: '0xrouter-status', title: 'Status', tabKey: 'plugin:status' as const }
  router.panels.push(status)
  other.panels.push(status)
  expect(
    collectActivePluginPanels([router, other]).map((panel) => [panel.pluginKey, panel.id])
  ).toEqual([
    ['0xpuncker.0xrouter', 'main'],
    ['other.plugin', 'main'],
    ['other.plugin', '0xrouter-status']
  ])
})

it('keeps one router dashboard and follows the preferred live status across variants', () => {
  const published = plugin('0xpuncker.0xrouter', '0xRouter', '0xpuncker')
  const local = plugin('local.0xrouter', '0xRouter', 'local')
  for (const entry of [published, local]) {
    entry.panels = [
      { id: '0xrouter', title: '0xRouter', tabKey: `plugin:${entry.pluginKey}/0xrouter` },
      {
        id: '0xrouter-status',
        title: 'Status',
        tabKey: `plugin:${entry.pluginKey}/0xrouter-status`
      }
    ]
    entry.statusBarItems = [{ id: 'status', text: '0xRouter' }]
  }
  expect(collectActivePluginPanels([published, local]).map((panel) => panel.pluginKey)).toEqual([
    '0xpuncker.0xrouter'
  ])
  expect(
    collectActivePluginPanels([published, local], {
      '0xpuncker.0xrouter': { status: { visible: false } }
    }).map((panel) => panel.pluginKey)
  ).toEqual(['local.0xrouter'])
  published.status = 'disabled'
  expect(collectActivePluginPanels([published, local]).map((panel) => panel.pluginKey)).toEqual([
    'local.0xrouter'
  ])
})
