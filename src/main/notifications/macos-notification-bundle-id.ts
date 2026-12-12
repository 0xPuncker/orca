import { CUSTOM_BUILD_BUNDLE_ID, isCustomBuild } from '../custom-build/custom-build-identity'

const MACOS_PACKAGED_BUNDLE_ID = 'com.stablyai.orca'

// Dev launches run a rebranded Electron.app whose bundle ID the launcher exports.
export function getMacosNotificationBundleId(): string {
  return (
    process.env.ORCA_DEV_MACOS_BUNDLE_ID ??
    (isCustomBuild() ? CUSTOM_BUILD_BUNDLE_ID : MACOS_PACKAGED_BUNDLE_ID)
  )
}
