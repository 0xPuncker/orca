import { app } from 'electron'
import { isCustomBuild } from '../custom-build/custom-build-identity'

// Custom builds behave like unpackaged ones for updates so an official release never replaces them.
export function canUseUpdater(): boolean {
  return app.isPackaged && !isCustomBuild()
}
