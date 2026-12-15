// Draws a built scene into a canvas: the orbit view (with the Mac's soft glow) and the
// camera-feed preview. Renders only when asked, not continuously.
import {
  HalfFloatType, OrthographicCamera, PerspectiveCamera, Raycaster, Sprite, Vector2, WebGLRenderTarget, WebGLRenderer,
  type Camera, type Object3D, type Scene,
} from 'three'
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js'
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js'
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js'
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js'
import { cameraBasis, lensPosition, orbitEye, ORBIT_FOV, type OrbitCamera } from '../../shared/geometry/blueprint'
import { cameraFOV } from '../../shared/geometry/optics'
import type { CameraNode } from '../../shared/model/types'
import { disposeScene, OVERLAY_LAYER, scaleLabels, TextureCache, WORLD_LAYER, buildScene, type BuiltScene, type Pick, type SceneInput } from './scene'

const BUILD_GAP_MS = 150

/** Whether WebGL is drawn in software, from the renderer name the browser reports. */
function isSoftwareRenderer(renderer: WebGLRenderer): boolean {
  const gl = renderer.getContext()
  const info = gl.getExtension('WEBGL_debug_renderer_info')
  const name = String(info ? gl.getParameter(info.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER))
  return /swiftshader|llvmpipe|softpipe|basic render|software/i.test(name)
}

export class BlueprintViewer {
  /** The canvas to put on screen. */
  readonly canvas: HTMLCanvasElement
  readonly textures = new TextureCache()
  private renderer: WebGLRenderer
  private composer: EffectComposer
  private renderPass: RenderPass
  private bloom: UnrealBloomPass
  private built: BuiltScene | null = null
  private camera: Camera = new PerspectiveCamera()
  private size = { width: 0, height: 0 }
  private frame = 0
  /** What was last built, to build again if the graphics driver resets. */
  private input: SceneInput | null = null
  /** The graphics context is gone until the driver gives it back (sleep, driver update, GPU reset). */
  private lost = false
  private disposed = false
  /** Builds are expensive: while things change continuously (a drag), at most one per gap. */
  private lastBuild = -Infinity
  private buildTimer: ReturnType<typeof setTimeout> | 0 = 0
  /** The orbit distance labels were last sized for, so a later build sizes its new labels the same. */
  private labelDistance: number | null = null

  /**
   * 3D drawn by the processor rather than a graphics card (SwiftShader and the like: virtual
   * machines, Remote Desktop, Use Software 3D). It gets a lighter look: no glow, no extra
   * smoothing, one pixel per screen point.
   */
  readonly software: boolean

  /** Throws if the computer can't create a 3D (WebGL) context. */
  constructor() {
    this.renderer = new WebGLRenderer({ antialias: true, powerPreference: 'default' })
    this.canvas = this.renderer.domElement
    this.software = isSoftwareRenderer(this.renderer)
    this.renderer.setPixelRatio(this.pixelRatio())
    this.composer = new EffectComposer(this.renderer, new WebGLRenderTarget(1, 1, { type: HalfFloatType, samples: this.software ? 0 : 4 }))
    this.renderPass = new RenderPass(undefined as unknown as Scene, this.camera)
    this.bloom = new UnrealBloomPass(new Vector2(1, 1), 0.32, 0.35, 0.72)
    this.composer.addPass(this.renderPass)
    if (!this.software) this.composer.addPass(this.bloom)
    this.composer.addPass(new OutputPass())
    this.canvas.dataset.renderer = this.software ? 'software' : 'hardware'
    this.watchPixelRatio()
    this.canvas.addEventListener('webglcontextlost', (event) => {
      if (this.disposed) return
      event.preventDefault() // Asks for the context back.
      this.lost = true
      cancelAnimationFrame(this.frame)
      this.frame = 0
      window.api.reportError('3D view lost its graphics context')
    })
    this.canvas.addEventListener('webglcontextrestored', () => {
      if (this.disposed) return
      this.lost = false
      // Textures and buffers were on the lost context: make them all again.
      this.textures.dispose()
      if (this.input) this.build(this.input)
    })
  }

  /**
   * Shows `input`: at once after a quiet moment, otherwise with the next build no more than
   * BUILD_GAP_MS after the last, so dragging in 2D with 3D open stays smooth.
   */
  build(input: SceneInput): void {
    this.input = input
    if (this.lost || this.buildTimer) return
    const wait = this.lastBuild + BUILD_GAP_MS - performance.now()
    if (wait <= 0) this.buildNow()
    else this.buildTimer = setTimeout(() => { this.buildTimer = 0; this.buildNow() }, wait)
  }

  private buildNow(): void {
    const input = this.input
    if (!input || this.lost || this.disposed) return
    this.lastBuild = performance.now()
    if (this.built) disposeScene(this.built.scene)
    this.built = buildScene(input, this.textures)
    // A build can land after the view was last moved: size its labels for that view.
    if (this.labelDistance !== null) scaleLabels(this.built.labels, this.labelDistance)
    this.draw()
  }

  get bounds() { return this.built?.bounds ?? null }

  private pixelRatio(): number { return this.software ? 1 : Math.min(window.devicePixelRatio, 2) }

  /** Moving the window to a screen with different scaling: redraw sharp at the new ratio. */
  private watchPixelRatio(): void {
    const query = window.matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`)
    query.addEventListener('change', () => {
      if (this.disposed) return
      this.resize(this.size.width, this.size.height)
      this.watchPixelRatio()
    }, { once: true })
  }

  resize(width: number, height: number): void {
    if (!(width > 0 && height > 0)) return
    this.size = { width, height }
    this.renderer.setPixelRatio(this.pixelRatio())
    this.renderer.setSize(width, height)
    this.composer.setPixelRatio(this.renderer.getPixelRatio())
    this.composer.setSize(width, height)
    this.draw()
  }

  /** Looks at the scene from the orbit camera. */
  setOrbit(orbit: OrbitCamera, isometric: boolean): void {
    const aspect = this.size.height > 0 ? this.size.width / this.size.height : 1
    if (isometric) {
      // The same framing as perspective at the target, so switching doesn't jump.
      const half = orbit.distance * Math.tan((ORBIT_FOV / 2) * (Math.PI / 180))
      this.camera = new OrthographicCamera(-half * aspect, half * aspect, half, -half, 0.1, 3000)
    } else this.camera = new PerspectiveCamera(ORBIT_FOV, aspect, 0.1, 3000)
    this.camera.position.set(...orbitEye(orbit))
    this.camera.lookAt(...orbit.target)
    this.camera.layers.enable(OVERLAY_LAYER)
    this.labelDistance = orbit.distance
    if (this.built) scaleLabels(this.built.labels, orbit.distance)
    this.draw()
  }

  /** Looks through a camera's lens with its yaw, tilt and field of view. */
  setFeed(camera: CameraNode, floorElevation: number): void {
    const fov = cameraFOV(camera)
    const aspect = this.size.height > 0 ? this.size.width / this.size.height : 1
    // Near plane past the camera's own housing.
    const view = new PerspectiveCamera(fov.verticalDegrees, aspect, 0.25, 2000)
    const lens = lensPosition(camera)
    const { forward } = cameraBasis(camera.panDegrees, camera.tiltDegrees)
    view.position.set(lens[0], lens[1] + floorElevation, lens[2])
    view.lookAt(lens[0] + forward[0], lens[1] + floorElevation + forward[1], lens[2] + forward[2])
    view.layers.set(WORLD_LAYER)
    this.camera = view
    this.draw()
  }

  /** The plan item under a point of the canvas (CSS pixels). */
  pick(x: number, y: number): Pick | null {
    if (!this.built || !this.size.width) return null
    const raycaster = new Raycaster()
    raycaster.params.Line.threshold = 0.02
    raycaster.layers.enableAll()
    raycaster.setFromCamera(new Vector2((x / this.size.width) * 2 - 1, 1 - (y / this.size.height) * 2), this.camera)
    this.built.scene.updateMatrixWorld()
    for (const hit of raycaster.intersectObjects(this.built.scene.children, true)) {
      if (hit.object instanceof Sprite && !hit.object.visible) continue
      for (let node: Object3D | null = hit.object; node; node = node.parent) {
        if (node.userData.pick) return node.userData.pick as Pick
      }
    }
    return null
  }

  private draw(): void {
    if (this.frame || this.lost) return
    this.frame = requestAnimationFrame(() => {
      this.frame = 0
      if (!this.built || !this.size.width) return
      this.renderPass.scene = this.built.scene
      this.renderPass.camera = this.camera
      this.composer.render()
      this.canvas.dataset.drawn = String(Number(this.canvas.dataset.drawn ?? 0) + 1)
    })
  }

  dispose(): void {
    this.disposed = true
    clearTimeout(this.buildTimer)
    cancelAnimationFrame(this.frame)
    if (this.built) disposeScene(this.built.scene)
    this.textures.dispose()
    this.bloom.dispose()
    this.composer.dispose()
    this.renderer.dispose()
    // Chromium allows only a handful of live 3D contexts, so give this one back now.
    this.renderer.forceContextLoss()
  }
}
