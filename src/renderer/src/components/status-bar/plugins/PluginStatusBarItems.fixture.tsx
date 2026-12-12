import { useEffect } from 'react'
import { defineFixture } from '../../../component-fixtures/component-fixture'
import { publishBotGroups } from '@/lib/bot-group-catalog-snapshot'
import { useAppStore } from '@/store/index'
import { usePluginPanelsStore } from '@/store/plugins/catalog/plugin-contribution-catalog'
import { PluginStatusBarItems } from './PluginStatusBarItems'
import { usePluginStatusBarStore } from '@/store/plugins/status-bar/plugin-status-bar-items'

function PluginStatusFixture(): React.JSX.Element {
  const tab = useAppStore((state) => state.rightSidebarTab)
  const open = useAppStore((state) => state.rightSidebarOpen)
  useEffect(() => {
    const update = (event: Event): void => {
      if (event instanceof CustomEvent) {
        usePluginPanelsStore.getState().setPlugins(event.detail.plugins)
        if (event.detail.groups) {
          publishBotGroups(event.detail.groups)
        }
        usePluginStatusBarStore.setState({ overrides: event.detail.overrides ?? {} })
        if (event.detail.workspace) {
          useAppStore.setState({ activeWorktreeId: event.detail.workspace })
        }
      }
    }
    window.addEventListener('fixture-plugin-status', update)
    return () => window.removeEventListener('fixture-plugin-status', update)
  }, [])
  return (
    <div>
      <div data-fixture-panel-route={tab} data-fixture-sidebar-open={String(open)} />
      <div className="flex bg-shell-frame p-2 text-xs">
        <PluginStatusBarItems />
      </div>
    </div>
  )
}

export const router = defineFixture({
  width: 640,
  store: { activeView: 'terminal', activeWorktreeId: 'folder:synthetic-one' },
  setup: () => usePluginPanelsStore.setState({ plugins: [], fetchStatus: 'ready' }),
  render: () => <PluginStatusFixture />
})
