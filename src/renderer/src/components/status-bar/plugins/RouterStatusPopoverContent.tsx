import { Activity } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'

export function RouterStatusPopoverContent({
  onOpenPanel
}: {
  onOpenPanel: () => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <div className="flex flex-col">
      <div className="flex h-10 items-center gap-2 border-b border-border px-3 text-xs font-medium">
        <Activity aria-hidden="true" className="size-3" />
        {t('statusBar.router.name', '0xRouter')}
      </div>
      <p className="p-3 text-xs text-muted-foreground" role="status">
        {t('statusBar.router.unavailable', 'Router status unavailable.')}
      </p>
      <div className="border-t border-border p-2">
        <Button variant="ghost" size="sm" className="w-full justify-start" onClick={onOpenPanel}>
          {t('statusBar.router.openPanel', 'Open full panel')}
        </Button>
      </div>
    </div>
  )
}
