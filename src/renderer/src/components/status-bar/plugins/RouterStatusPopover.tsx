import { useMemo, useRef, useState, type ReactElement } from 'react'
import { PLUGIN_PANEL_FRAME_NAME_PREFIX } from '../../../../../shared/plugins/frames/plugin-frame-bridge'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { STATUS_BAR_CONTEXT_MENU_EXEMPT_PROPS } from '../composition/status-bar-context-menu-policy'
import { usePluginFrameEntry } from '@/components/plugins/frames/use-plugin-frame-entry'
import { usePluginFrameHost } from '@/components/plugins/frames/use-plugin-frame-host'
import { fillPluginPanelShell } from '@/components/plugins/frames/plugin-panel-design-token-css'
import {
  PluginFrameView,
  usablePluginFrameGuest,
  type PluginFrameElement
} from '@/components/plugins/frames/plugin-frame-element'
import {
  usePluginPanelsStore,
  isLivePlugin
} from '@/store/plugins/catalog/plugin-contribution-catalog'
import { useTranslate } from '@/i18n/use-translate'
import { RouterStatusPopoverContent } from './RouterStatusPopoverContent'

function RouterStatusFrame({
  pluginKey,
  onEscape
}: {
  pluginKey: string
  onEscape: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const frameRef = useRef<PluginFrameElement | null>(null)
  const { entry, markUnresponsive, remountGone } = usePluginFrameEntry(
    'panel',
    pluginKey,
    '0xrouter-status'
  )
  const frameKey = entry.status === 'ready' ? `${pluginKey}:${entry.revision}` : null
  const document = useMemo(
    () => (entry.status === 'ready' ? fillPluginPanelShell(entry.html) : ''),
    [entry]
  )
  const { onFrameLoad } = usePluginFrameHost({
    surface: 'panel',
    frameRef,
    frameKey,
    sessionToken: entry.status === 'ready' ? entry.sessionToken : null,
    onUnresponsive: markUnresponsive,
    onGuestGone: remountGone,
    onEscape
  })
  const guest = entry.status === 'ready' ? usablePluginFrameGuest(entry.guest) : null
  const unsupportedEntry =
    entry.status === 'ready' && !guest && /<script\b[^>]*\bsrc\s*=/i.test(entry.html)
  if (entry.status !== 'ready' || entry.ui === 'components' || unsupportedEntry) {
    return (
      <p className="p-3 text-xs text-muted-foreground" role="status">
        {entry.status === 'loading'
          ? t('statusBar.router.loading', 'Loading router status…')
          : t('statusBar.router.unavailable', 'Router status unavailable.')}
      </p>
    )
  }
  return (
    <div className="flex h-64 min-h-0 w-full min-w-0 overflow-hidden [&>iframe]:min-w-0 [&>webview]:min-w-0">
      <PluginFrameView
        key={frameKey}
        frameRef={frameRef}
        guest={guest}
        name={`${PLUGIN_PANEL_FRAME_NAME_PREFIX}router-status:${pluginKey}`}
        srcDoc={document}
        onLoad={onFrameLoad}
        title={t('statusBar.router.title', '0xRouter status')}
      />
    </div>
  )
}

export function RouterStatusPopover({
  pluginKey,
  trigger,
  tooltip,
  onOpenPanel
}: {
  pluginKey: string
  trigger: ReactElement
  tooltip: string
  onOpenPanel: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const [open, setOpen] = useState(false)
  const hasPanel = usePluginPanelsStore((state) =>
    state.plugins.some(
      (plugin) =>
        plugin.pluginKey === pluginKey &&
        isLivePlugin(plugin) &&
        plugin.panels.some((panel) => panel.id === '0xrouter-status')
    )
  )
  const openPanel = (): void => {
    setOpen(false)
    onOpenPanel()
  }
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <Tooltip>
        <TooltipTrigger asChild>
          <PopoverTrigger asChild>{trigger}</PopoverTrigger>
        </TooltipTrigger>
        <TooltipContent side="top" sideOffset={4}>
          {tooltip}
        </TooltipContent>
      </Tooltip>
      <PopoverContent
        side="top"
        align="end"
        sideOffset={8}
        {...STATUS_BAR_CONTEXT_MENU_EXEMPT_PROPS}
        tone="panel"
        className="w-[26rem] max-w-[calc(100vw-2rem)]"
      >
        {hasPanel ? (
          <>
            <RouterStatusFrame pluginKey={pluginKey} onEscape={() => setOpen(false)} />
            <div className="border-t border-border p-2">
              <p className="px-2 pb-1 text-2xs text-muted-foreground">
                {t('statusBar.router.cachedUsage', 'Usage reflects the last check.')}
              </p>
              <Button
                variant="ghost"
                size="sm"
                className="w-full justify-start"
                onClick={openPanel}
              >
                {t('statusBar.router.openPanel', 'Open full panel')}
              </Button>
            </div>
          </>
        ) : (
          <RouterStatusPopoverContent onOpenPanel={openPanel} />
        )}
      </PopoverContent>
    </Popover>
  )
}
