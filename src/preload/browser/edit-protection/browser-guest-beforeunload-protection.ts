/** Runs in the page's main world before page scripts can register unload protection. */
export function installBrowserGuestBeforeUnloadProtection(
  report: (protectedPage: boolean) => void
): void {
  let protectedPage = false
  const protect = (): void => {
    if (!protectedPage) {
      protectedPage = true
      report(true)
    }
  }
  const addEventListener = window.addEventListener.bind(window)
  Object.defineProperty(window, 'addEventListener', {
    configurable: true,
    value: (
      type: string,
      listener: EventListenerOrEventListenerObject | null,
      options?: boolean | AddEventListenerOptions
    ): void => {
      if (listener) {
        if (type === 'beforeunload') {
          protect()
        }
        addEventListener(type, listener, options)
      }
    },
    writable: true
  })
  let prototype: object | null = window
  while (prototype) {
    const descriptor = Object.getOwnPropertyDescriptor(prototype, 'onbeforeunload')
    if (descriptor?.get && descriptor.set) {
      Object.defineProperty(window, 'onbeforeunload', {
        configurable: true,
        enumerable: descriptor.enumerable ?? false,
        get: () => descriptor.get?.call(window),
        set: (listener) => {
          descriptor.set?.call(window, listener)
          if (listener) {
            protect()
          }
        }
      })
      if (descriptor.get.call(window)) {
        protect()
      }
      return
    }
    prototype = Object.getPrototypeOf(prototype)
  }
}
