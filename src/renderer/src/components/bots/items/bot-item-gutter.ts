// The item page's one 20px side gutter. A classic scrollbar's width comes off the right, so both
// edges sit 20px in from the pane (`100cqw` is the pane, `100%` the scroller's content box).
export const BOT_ITEM_GUTTER = 'pl-5 pr-[max(0px,calc(20px_-_(100cqw_-_100%)))]'

// The comment box's and arrows row's side inset: on the gutter, so their edges meet the cards'. Under 284px
// (the touch row's 260px fit plus the 24px this costs) they keep the old 12px so + / arrows / mic / send fit.
export const BOT_ITEM_BOX_INSET = 'mx-5 @max-[284px]/item-pane:mx-3'
