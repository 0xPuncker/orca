import { defineFixture } from '../../../component-fixtures/component-fixture'
import { RouterStatusPopoverContent } from './RouterStatusPopoverContent'

export const routerPopover = defineFixture({
  width: 414,
  render: () => (
    <div className="rounded-md border border-floating-border bg-floating-surface text-popover-foreground shadow-floating">
      <RouterStatusPopoverContent onOpenPanel={() => {}} />
    </div>
  )
})
