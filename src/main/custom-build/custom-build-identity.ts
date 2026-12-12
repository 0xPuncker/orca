// Fork builds (ORCA_CUSTOM_BUILD=1) install beside the official app with their own name and profile.
export { CUSTOM_BUILD_APP_NAME } from './custom-build-name'
// Keep in sync with appId in config/electron-builder.config.cjs.
export const CUSTOM_BUILD_BUNDLE_ID = 'io.github.0xpuncker.orcadev'

export function isCustomBuild(): boolean {
  return typeof ORCA_CUSTOM_BUILD !== 'undefined' && ORCA_CUSTOM_BUILD
}
