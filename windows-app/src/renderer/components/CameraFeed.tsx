// The inspector's simulated first-person view from a camera (CameraFeedPreview on the Mac).
import { useContext, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { ProjectStore } from '../../shared/editor/store'
import { cameraFOV } from '../../shared/geometry/optics'
import { elevationMeters } from '../../shared/model/floors'
import type { CameraNode } from '../../shared/model/types'
import { formatNumber } from '../../shared/export/format'
import { UnderlayContext } from '../blueprint/underlay'
import { BlueprintViewer } from '../blueprint/viewer'
import { useSceneInput } from './BlueprintPane'

export function CameraFeed({ store, camera }: { store: ProjectStore; camera: CameraNode }) {
  const frame = useRef<HTMLDivElement>(null)
  const [viewer, setViewer] = useState<BlueprintViewer | null>(null)
  const [failed, setFailed] = useState(false)
  const [width, setWidth] = useState(0)
  const { input, changes } = useSceneInput(store, useContext(UnderlayContext))
  const fov = cameraFOV(camera)
  // A sensor-shaped viewport makes both the vertical and horizontal angle exact.
  const aspect = Math.tan((fov.horizontalDegrees * Math.PI) / 360) / Math.tan((fov.verticalDegrees * Math.PI) / 360)

  useLayoutEffect(() => {
    let view: BlueprintViewer
    try {
      view = new BlueprintViewer()
    } catch {
      setFailed(true)
      return
    }
    frame.current!.appendChild(view.canvas)
    setViewer(view)
    const observer = new ResizeObserver(([entry]) => setWidth(entry.contentRect.width))
    observer.observe(frame.current!)
    return () => {
      observer.disconnect()
      view.canvas.remove()
      view.dispose()
      setViewer(null)
    }
  }, [])

  useEffect(() => { viewer?.build(input) }, [viewer, ...changes]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!viewer || !width || !Number.isFinite(aspect) || !(aspect > 0)) return
    viewer.resize(width, width / aspect)
    viewer.setFeed(camera, elevationMeters(store.project, camera.floorID))
  }, [viewer, width, aspect, camera, ...changes]) // eslint-disable-line react-hooks/exhaustive-deps

  if (failed) return <p className="hint">This computer couldn’t start 3D graphics.</p>
  return (
    <div className="feed" ref={frame} style={{ aspectRatio: aspect > 0 ? aspect : 16 / 9 }} role="img" aria-label={`Simulated feed from ${camera.name}`}>
      <span className="name">{camera.name.toUpperCase()}</span>
      <span className="simulated">● SIMULATED</span>
      <span className="optics">
        {formatNumber(camera.focalLengthMM)} mm · {formatNumber(fov.horizontalDegrees, 1, 1)}° × {formatNumber(fov.verticalDegrees, 1, 1)}° · {camera.resolution.name}
      </span>
    </div>
  )
}
