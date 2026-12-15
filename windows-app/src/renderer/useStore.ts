import { useSyncExternalStore } from 'react'
import type { ProjectStore } from '../shared/editor/store'
import type { Point } from '../shared/model/types'

/** Re-renders the caller whenever the store changes. */
export const useStore = (store: ProjectStore): number => useSyncExternalStore(store.subscribe, store.getVersion)

/** Re-renders the caller whenever the pointer moves over the plan. */
export const useCursor = (store: ProjectStore): Point | null => {
  useSyncExternalStore(store.subscribeCursor, store.getCursorVersion)
  return store.cursorMeters
}
