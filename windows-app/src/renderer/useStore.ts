import { useSyncExternalStore } from 'react'
import type { ProjectStore } from '../shared/editor/store'

/** Re-renders the caller whenever the store changes. */
export const useStore = (store: ProjectStore): number => useSyncExternalStore(store.subscribe, store.getVersion)
