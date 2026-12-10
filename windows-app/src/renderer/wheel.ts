// Mouse wheels and touchpads both send wheel events; they mean different things.

/** A notched mouse wheel (zoom), as opposed to two-finger scrolling (pan). */
export function isMouseWheel(event: WheelEvent): boolean {
  const notched = (event as WheelEvent & { wheelDeltaY?: number }).wheelDeltaY
  return event.deltaX === 0 && !!notched && Math.abs(notched) % 120 === 0
}
