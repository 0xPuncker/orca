import { create } from 'zustand'
import type { PluginStatusBarOverrides } from '../../../../../shared/plugins/contributions/plugin-status-bar-state'

export const usePluginStatusBarStore = create<{ overrides: PluginStatusBarOverrides }>(() => ({
  overrides: {}
}))
