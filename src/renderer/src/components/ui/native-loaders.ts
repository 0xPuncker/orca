export type NativeLoaderSpeed = 'fast' | 'normal' | 'slow'

export const NATIVE_SENTINEL = {
  spin: (speed: NativeLoaderSpeed = 'normal') =>
    speed === 'fast' ? 0.996 : speed === 'slow' ? 0.9964 : 0.9962,
  gridPhase: (step0to15: number) =>
    Number((0.991 + Math.max(0, Math.min(15, step0to15)) * 0.0002).toFixed(4))
} as const

export function hasNativeLoaders(): boolean {
  if (typeof window === 'undefined') {
    return false
  }
  const g = window as unknown as {
    __ORCA_NATIVE_LOADERS__?: boolean
    api?: { platform?: { get?: () => { nativeLoaders?: boolean } } }
  }
  return Boolean(g.__ORCA_NATIVE_LOADERS__ || g.api?.platform?.get?.()?.nativeLoaders)
}
