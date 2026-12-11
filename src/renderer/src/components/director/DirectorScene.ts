import * as THREE from 'three'
import { OBJExporter } from 'three/examples/jsm/exporters/OBJExporter.js'
import { makeCharacter, type CharacterRig } from './CharacterRig'
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js'
import { TransformControls } from 'three/examples/jsm/controls/TransformControls.js'

export interface DirectorObject {
  id: string
  type: 'character' | 'camera' | 'prop'
  name: string
  color: string
  position: [number, number, number]
  rotation: [number, number, number]
  scale: [number, number, number]
  /** 机位：跟随某个对象（每帧 lookAt） */
  followId?: string
  /** 机位：注视模式 */
  lookAtMode?: 'manual' | 'follow'
  /** 机位：手动注视坐标 */
  lookAtPoint?: [number, number, number]
  /** 角色：骨骼姿势（关节名 → 欧拉角，弧度） */
  pose?: Record<string, [number, number, number]>
  /** 术术画布同步：原始几何类型（box/wall/cylinder/sphere/…/actor） */
  shushuShape?: string
  /** 术术画布同步：actor 姿势枚举名 */
  shushuPoseName?: string
  /** 术术画布同步：机位独立 FOV */
  shushuFov?: number
  /** 术术画布同步：墙体孔洞 */
  shushuHoles?: Array<{ x: number; y: number; w: number; h: number }>
  /** 支撑关系：这个物体是放在哪个物体上（null/空 = 直接落地） */
  supportId?: string | null
}

/** 导演台分镜：一场 = 一条可直接投喂 H3 的提示词 */
export interface DirectorShot {
  id: string
  title: string
  /** 时长（秒） */
  seconds: number
  /** 使用哪个机位取景 */
  cameraId?: string
  /** 这一镜的动作/视线/情绪说明（中文，给人看） */
  action?: string
  /** H3 视频提示词（英文三段式，[Shot 1] 开头） */
  prompt: string
}

/** 时间轴关键帧：某对象在某时刻的完整变换 */
export interface DirectorKeyframe {
  t: number
  targetId: string
  position: [number, number, number]
  rotation: [number, number, number]
  scale: [number, number, number]
}

/** 时间轴：片长、帧率、导出范围、关键帧、参与动画的对象、机位切换点 */
export interface DirectorTimeline {
  duration: number
  fps: number
  in: number
  out: number
  keys: DirectorKeyframe[]
  animIds: string[]
  camCues: Array<{ t: number; cameraId: string }>
}

export interface DirectorState {
  objects: DirectorObject[]
  activeCameraId: string
  fov: number
  /** 环境光照：ambient 半球光 / key 主光 / shadow 阴影浓度（0–1，0 = 关阴影）/ 光源方位角与仰角（度） */
  lighting?: { ambient: number; key: number; shadow: number; azimuth?: number; elevation?: number }
  /** 时间轴 */
  timeline?: DirectorTimeline
  /** AI 编排的分镜表（可空） */
  shots?: DirectorShot[]
}

export const DEFAULT_DIRECTOR_STATE: DirectorState = {
  fov: 39,
  activeCameraId: 'cam-1',
  objects: [
    {
      id: 'cam-1',
      type: 'camera',
      name: '机位1',
      color: '#13d5ff',
      position: [0, 1.62, 4.4],
      rotation: [0, 0, 0],
      scale: [1, 1, 1]
    },
    {
      id: 'char-1',
      type: 'character',
      name: '角色A',
      color: '#4f8ef7',
      position: [0, 0, 0],
      rotation: [0, 0, 0],
      scale: [1, 1, 1]
    }
  ]
}


/** 姿势名 → 骨盆下沉量（米）。腿折叠后不降骨盆，人就是悬在半空的 */
const POSE_PELVIS_DROP: Record<string, number> = { sit: 0.48, crouch: 0.42, kneel: 0.36, crawl: 0.6 }

function makeLabel(text: string): THREE.Sprite {
  const canvas = document.createElement('canvas')
  canvas.width = 256
  canvas.height = 64
  const ctx = canvas.getContext('2d')!
  ctx.fillStyle = 'rgba(0,0,0,0)'
  ctx.fillRect(0, 0, 256, 64)
  ctx.font = '600 34px "Microsoft YaHei", sans-serif'
  ctx.fillStyle = '#ffffff'
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.fillText(text, 128, 34)
  const tex = new THREE.CanvasTexture(canvas)
  tex.colorSpace = THREE.SRGBColorSpace
  const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, transparent: true, depthTest: false }))
  sprite.scale.set(0.9, 0.22, 1)
  return sprite
}

export class DirectorScene {
  scene: THREE.Scene
  renderer: THREE.WebGLRenderer
  camera: THREE.PerspectiveCamera
  orbit: OrbitControls
  transform: TransformControls
  objects = new Map<string, THREE.Object3D>()
  cameras = new Map<string, THREE.PerspectiveCamera>()
  rigs = new Map<string, CharacterRig>()
  helpers: THREE.Object3D[] = []
  private grid: THREE.Object3D | null = null
  private floor: THREE.Object3D | null = null
  private hemi!: THREE.HemisphereLight
  private keyLight!: THREE.DirectionalLight
  state: DirectorState
  onChange: (s: DirectorState) => void
  private raf = 0
  private host: HTMLElement
  private previewRenderer: THREE.WebGLRenderer | null = null
  private previewCanvas: HTMLCanvasElement | null = null

  constructor(host: HTMLElement, state: DirectorState, onChange: (s: DirectorState) => void) {
    this.host = host
    this.state = JSON.parse(JSON.stringify(state))
    this.onChange = onChange

    this.scene = new THREE.Scene()
    this.scene.background = new THREE.Color('#0d0f14')
    this.scene.fog = new THREE.Fog('#0d0f14', 18, 46)

    const w = host.clientWidth || 800
    const h = host.clientHeight || 600
    this.renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true })
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2))
    this.renderer.setSize(w, h)
    this.renderer.shadowMap.enabled = true
    host.appendChild(this.renderer.domElement)
    this.renderer.domElement.style.display = 'block'

    this.camera = new THREE.PerspectiveCamera(45, w / h, 0.1, 200)
    this.camera.position.set(3.6, 2.6, 6.4)

    this.orbit = new OrbitControls(this.camera, this.renderer.domElement)
    this.orbit.enableDamping = true
    this.orbit.dampingFactor = 0.08
    this.orbit.target.set(0, 1, 0)
    this.orbit.minDistance = 1.2
    this.orbit.maxDistance = 30
    this.orbit.maxPolarAngle = Math.PI * 0.495

    // 灯光
    const hemi = new THREE.HemisphereLight('#cfe6ff', '#0a1018', 1.1)
    this.scene.add(hemi)
    this.hemi = hemi
    const key = new THREE.DirectionalLight('#ffffff', 1.5)
    key.position.set(4, 8, 6)
    key.castShadow = true
    key.shadow.mapSize.set(1024, 1024)
    key.shadow.camera.left = -8
    key.shadow.camera.right = 8
    key.shadow.camera.top = 8
    key.shadow.camera.bottom = -8
    this.scene.add(key)
    this.keyLight = key
    const rim = new THREE.DirectionalLight('#5fa8ff', 0.6)
    rim.position.set(-5, 3, -6)
    this.scene.add(rim)

    // 地面
    const grid = new THREE.GridHelper(48, 48, new THREE.Color('#3f9cc0'), new THREE.Color('#1d5570'))
    ;(grid.material as THREE.Material).transparent = true
    ;(grid.material as THREE.Material).opacity = 0.85
    this.scene.add(grid)
    this.grid = grid
    const floor = new THREE.Mesh(
      new THREE.PlaneGeometry(48, 48),
      new THREE.MeshStandardMaterial({ color: '#0a0e13', roughness: 1, metalness: 0 })
    )
    floor.rotation.x = -Math.PI / 2
    floor.position.y = -0.001
    floor.receiveShadow = true
    this.scene.add(floor)
    this.floor = floor

    // 变换控件
    this.transform = new TransformControls(this.camera, this.renderer.domElement)
    this.transform.setSize(0.85)
    this.scene.add(this.transform.getHelper())
    this.transform.addEventListener('dragging-changed', (e) => {
      this.orbit.enabled = !(e as unknown as { value: boolean }).value
      if (!(e as unknown as { value: boolean }).value) this.syncFromScene()
    })

    this.build()
    this.setLighting(this.state.lighting ?? { ambient: 1.1, key: 1.5, shadow: 0.6 })
    this.resize()
    this.fitViewToScene()
    this.tick()
  }

  /**
   * 自由视角默认机位在外面时会被南墙糊满整屏（用户看到的就是"一堵墙挡死"），
   * 所以按场景实际占地把相机搬进房间内侧，斜俯视看向主体。
   */
  fitViewToScene(): void {
    let W = 0
    let D = 0
    let topY = 2.4
    for (const o of this.state.objects) {
      if (o.type !== 'prop') continue
      const sh = o.shushuShape ?? ''
      if (sh === 'floor' || sh === 'plane' || /地面/.test(o.name)) {
        W = Math.max(W, Math.abs(o.scale[0]) * 2)
        D = Math.max(D, Math.abs(o.scale[2]) * 2)
      }
      topY = Math.max(topY, o.position[1] + Math.abs(o.scale[1]) * 0.5)
    }
    if (W < 0.6 || D < 0.6) {
      this.camera.position.set(3.6, 2.6, 6.4)
      this.orbit.target.set(0, 1, 0)
      this.camera.lookAt(this.orbit.target)
      this.orbit.update()
      return
    }
    // 鸟瞰：从南侧上方斜看整个房间（白模审布局的视角），配合下面自动剔透前墙
    const hx = W / 2
    const hz = D / 2
    this.camera.position.set(hx * 0.5, topY + 1.5, hz + Math.max(2.6, D * 0.5))
    this.orbit.target.set(0, 0.9, 0)
    this.camera.lookAt(this.orbit.target)
    this.orbit.update()
    this.applyFrontWallCut()
  }

  /** 相机在房间南侧外时，把南墙做成半透明，否则一进导演台就是"一堵灰墙糊满屏" */
  private applyFrontWallCut(): void {
    let hz = 0
    for (const o of this.state.objects) {
      if ((o.shushuShape ?? '') === 'floor') hz = Math.max(hz, Math.abs(o.scale[2]))
    }
    if (!hz) return
    const southSide = this.camera.position.z > 0
    for (const [id, obj] of this.objects) {
      const rec = this.state.objects.find((o) => o.id === id)
      if (!rec || rec.shushuShape !== 'wall') continue
      const mesh = obj as THREE.Mesh
      if (Array.isArray(mesh.material)) continue
      const mat = mesh.material as THREE.MeshStandardMaterial
      // 只有离相机最近的那道长墙（南墙）需要剔透
      const front = southSide && rec.position[2] > hz * 0.5
      mat.transparent = front
      mat.opacity = front ? 0.14 : 1
      mat.depthWrite = !front
      mat.needsUpdate = true
    }
  }

  private build(): void {
    for (const obj of this.state.objects) {
      if (obj.type === 'character') {
        const rig = makeCharacter(obj.color)
        const g = rig.group
        const label = makeLabel(obj.name)
        label.position.y = 1.92
        g.add(label)
        g.userData = { id: obj.id, type: obj.type, label }
        g.position.fromArray(obj.position)
        g.rotation.fromArray(obj.rotation as [number, number, number])
        g.scale.fromArray(obj.scale)
        this.scene.add(g)
        this.objects.set(obj.id, g)
        this.rigs.set(obj.id, rig)
        if (obj.pose) this.applyPose(obj.id, obj.pose, obj.shushuPoseName)
      } else if (obj.type === 'prop') {
        // 术术画布同步的几何体：按 shushuShape 造 mesh
        const shape = obj.shushuShape ?? 'box'
        const color = new THREE.Color(obj.color)
        const mat = new THREE.MeshStandardMaterial({ color, roughness: 0.65, metalness: 0.08 })
        let geo: THREE.BufferGeometry
        switch (shape) {
          case 'wall':
            // 墙是竖板：宽 2m、高 2m、厚 0.08m。之前和地板共用一块“躺着的薄板”，
            // 结果任何时候加墙都是铺在地上和地面重叠，看着就是“墙没了”。
            geo = new THREE.BoxGeometry(2, 2, 0.08)
            break
          case 'plane':
          case 'floor':
          case 'ceiling':
          case 'circle':
          case 'ring':
            geo = new THREE.BoxGeometry(2, 0.08, 2)
            break
          case 'cylinder':
            geo = new THREE.CylinderGeometry(0.5, 0.5, 1, 24)
            break
          case 'sphere':
            geo = new THREE.SphereGeometry(0.5, 24, 18)
            break
          case 'cone':
            geo = new THREE.ConeGeometry(0.5, 1, 24)
            break
          case 'torus':
            geo = new THREE.TorusGeometry(0.4, 0.14, 14, 28)
            break
          case 'torusKnot':
            geo = new THREE.TorusKnotGeometry(0.36, 0.12, 64, 12)
            break
          case 'capsule':
            geo = new THREE.CapsuleGeometry(0.3, 0.6, 8, 16)
            break
          case 'dodecahedron':
            geo = new THREE.DodecahedronGeometry(0.55)
            break
          case 'icosahedron':
            geo = new THREE.IcosahedronGeometry(0.55)
            break
          case 'octahedron':
            geo = new THREE.OctahedronGeometry(0.55)
            break
          case 'tetrahedron':
            geo = new THREE.TetrahedronGeometry(0.6)
            break
          default:
            geo = new THREE.BoxGeometry(1, 1, 1)
        }
        const mesh = new THREE.Mesh(geo, mat)
        // prop 必须自己落位：不设 position/scale 的话所有家具都堆在原点、按 1 米见方渲染，
        // 表现就是"摆件全叠在一起、跟地面糊成一片"
        mesh.position.fromArray(obj.position)
        mesh.rotation.fromArray(obj.rotation as [number, number, number])
        mesh.scale.fromArray(obj.scale)
        mesh.castShadow = true
        mesh.receiveShadow = true
        const label = makeLabel(obj.name)
        label.position.y = 0.8
        mesh.add(label)
        mesh.userData = { id: obj.id, type: obj.type, label }
        this.scene.add(mesh)
        this.objects.set(obj.id, mesh)
      } else if (obj.type === 'camera') {
        // 机位用一个小方块表示，视锥自绘（见 makeFrustum）
        const cam = new THREE.PerspectiveCamera(obj.shushuFov ?? this.state.fov, 16 / 9, 0.1, 60)
        cam.position.fromArray(obj.position)
        cam.rotation.fromArray(obj.rotation as [number, number, number])
        this.cameras.set(obj.id, cam)

        const proxy = new THREE.Object3D()
        proxy.position.copy(cam.position)
        proxy.rotation.copy(cam.rotation)
        proxy.userData = { id: obj.id, type: 'camera', cam }

        const bodyGeo = new THREE.BoxGeometry(0.2, 0.14, 0.24)
        const body = new THREE.Mesh(
          bodyGeo,
          new THREE.MeshStandardMaterial({ color: '#f59e0b', roughness: 0.5, metalness: 0.2 })
        )
        body.castShadow = true
        proxy.add(body)
        const edges = new THREE.LineSegments(
          new THREE.EdgesGeometry(bodyGeo),
          new THREE.LineBasicMaterial({ color: new THREE.Color('#5fe0ff'), transparent: true, opacity: 0.95 })
        )
        proxy.add(edges)

        this.scene.add(proxy)
        this.objects.set(obj.id, proxy)
        this.updateFrustum(obj.id, this.state.fov)
        // 机位整体（机身 + 视锥）在"机位视角"下隐藏
        this.helpers.push(proxy)
      }
    }
  }

  /** 机位变换/视角变化后同步相机与视锥 */
  refreshCamera(id: string): void {
    const proxy = this.objects.get(id)
    const cam = this.cameras.get(id)
    if (!proxy || !cam) return
    cam.position.copy(proxy.position)
    cam.rotation.copy(proxy.rotation)
    const own = this.state.objects.find((o) => o.id === id)
    cam.fov = own?.shushuFov ?? this.state.fov
    cam.updateProjectionMatrix()
  }

  /**
   * 视锥：远平面画幅固定（16:9），FOV 控制的是**视距远近**——
   * fov 越大 → 视锥越长（广角看得远），越小 → 越短。
   */
  private makeFrustum(fovDeg: number): THREE.LineSegments {
    const frameH = 1.25
    const frameW = (frameH * 16) / 9
    const ref = 2.6
    const dist = Math.min(
      14,
      Math.max(0.9, (ref * Math.tan((fovDeg * Math.PI) / 360)) / Math.tan((45 * Math.PI) / 360))
    )
    const hw = frameW / 2
    const hh = frameH / 2
    const corners: Array<[number, number, number]> = [
      [-hw, hh, -dist],
      [hw, hh, -dist],
      [hw, -hh, -dist],
      [-hw, -hh, -dist]
    ]
    const pts: number[] = []
    for (const c of corners) pts.push(0, 0, 0, c[0], c[1], c[2])
    for (let i = 0; i < 4; i++) {
      const a = corners[i]
      const b = corners[(i + 1) % 4]
      pts.push(a[0], a[1], a[2], b[0], b[1], b[2])
    }
    const geo = new THREE.BufferGeometry()
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3))
    const mat = new THREE.LineBasicMaterial({
      color: new THREE.Color('#5fe0ff'),
      transparent: true,
      opacity: 0.9,
      depthTest: false
    })
    const lines = new THREE.LineSegments(geo, mat)
    lines.renderOrder = 5
    return lines
  }

  updateFrustum(id: string, fovDeg: number): void {
    const proxy = this.objects.get(id)
    if (!proxy) return
    const old = proxy.userData.frustum as THREE.LineSegments | undefined
    if (old) {
      old.geometry.dispose()
      proxy.remove(old)
      ;(old.material as THREE.Material).dispose()
    }
    const next = this.makeFrustum(fovDeg)
    proxy.add(next)
    proxy.userData.frustum = next
  }

  private syncFromScene(): void {
    const next: DirectorState = { ...this.state, objects: this.state.objects.map((o) => ({ ...o })) }
    for (const o of next.objects) {
      const obj = this.objects.get(o.id)
      if (!obj) continue
      o.position = [obj.position.x, obj.position.y, obj.position.z]
      o.rotation = [obj.rotation.x, obj.rotation.y, obj.rotation.z]
      o.scale = [obj.scale.x, obj.scale.y, obj.scale.z]
    }
    this.state = next
    this.onChange(next)
  }

  select(id: string | null): void {
    if (!id) {
      this.transform.detach()
      return
    }
    const obj = this.objects.get(id)
    if (obj) this.transform.attach(obj)
  }

  setMode(mode: 'translate' | 'rotate' | 'scale'): void {
    this.transform.setMode(mode)
  }

  viewThrough(id: string | null): void {
    // 机位视角是"取景画面"，要隐藏辅助线和网格
    const showGuides = !id
    for (const h of this.helpers) h.visible = showGuides
    if (this.grid) this.grid.visible = showGuides
    if (this.transform) this.transform.getHelper().visible = showGuides

    if (!id) {
      this.orbit.enabled = true
      this.camera.fov = 45
      this.camera.updateProjectionMatrix()
      this.fitViewToScene()
      return
    }
    const cam = this.cameras.get(id)
    if (!cam) return
    this.camera.position.copy(cam.position)
    this.camera.rotation.copy(cam.rotation)
    this.camera.fov = cam.fov
    this.camera.updateProjectionMatrix()
    this.orbit.enabled = false
    // 机位在墙外（破墙机位）时同样要剔透南墙，否则取景画面被墙整片糊住
    this.applyFrontWallCut()
  }

  /** 应用骨骼姿势（关节欧拉角，弧度） */
  applyPose(id: string, pose: Record<string, [number, number, number]>, poseName?: string): void {
    const rig = this.rigs.get(id)
    if (!rig) return
    // 腿一折叠骨盆就得跟着降，否则坐/蹲的人是腾空的（站立位骨盆 0.93）
    if (poseName && rig.joints.pelvis) {
      const drop = POSE_PELVIS_DROP[poseName] ?? 0
      rig.joints.pelvis.position.y = 0.93 - drop
    }
    for (const [name, rot] of Object.entries(pose)) {
      const j = rig.joints[name]
      if (j) j.rotation.set(rot[0], rot[1], rot[2])
    }
    // 趴下/躺下：光靠关节摆不出躺姿，得把整个上半身以骨盆为轴放平，否则永远是站着蹲一下
    if (poseName === 'prone' || poseName === 'supine') {
      const pelvis = rig.joints.pelvis
      if (pelvis) {
        pelvis.rotation.x = poseName === 'prone' ? -Math.PI / 2 : Math.PI / 2
        pelvis.position.y = 0.2
      }
    }
  }

  /** 新增一个机位（复制当前机位并偏移） */
  addCamera(sourceId: string, newId: string, name: string): DirectorObject {
    const src = this.state.objects.find((o) => o.id === sourceId)
    const obj: DirectorObject = {
      id: newId,
      type: 'camera',
      name,
      color: '#13d5ff',
      position: src ? [src.position[0] + 1.4, src.position[1], src.position[2]] : [1.4, 1.62, 4.4],
      rotation: src ? [...src.rotation] : [0, 0, 0],
      scale: [1, 1, 1]
    }
    this.state.objects = [...this.state.objects, obj]
    const cam = new THREE.PerspectiveCamera(this.state.fov, 16 / 9, 0.1, 60)
    cam.position.fromArray(obj.position)
    this.cameras.set(obj.id, cam)

    const proxy = new THREE.Object3D()
    proxy.position.fromArray(obj.position)
    proxy.rotation.fromArray(obj.rotation as [number, number, number])
    proxy.userData = { id: obj.id, type: 'camera' }
    const bodyGeo = new THREE.BoxGeometry(0.2, 0.14, 0.24)
    const body = new THREE.Mesh(
      bodyGeo,
      new THREE.MeshStandardMaterial({ color: '#f59e0b', roughness: 0.5, metalness: 0.2 })
    )
    proxy.add(body)
    proxy.add(
      new THREE.LineSegments(
        new THREE.EdgesGeometry(bodyGeo),
        new THREE.LineBasicMaterial({ color: new THREE.Color('#5fe0ff'), transparent: true, opacity: 0.95 })
      )
    )
    this.scene.add(proxy)
    this.objects.set(obj.id, proxy)
    this.updateFrustum(obj.id, this.state.fov)
    this.helpers.push(proxy)
    this.onChange(this.state)
    return obj
  }

  removeCamera(id: string): void {
    if (this.state.objects.filter((o) => o.type === 'camera').length <= 1) return
    this.state.objects = this.state.objects.filter((o) => o.id !== id)
    const proxy = this.objects.get(id)
    if (proxy) {
      this.scene.remove(proxy)
      this.objects.delete(id)
      this.helpers = this.helpers.filter((h) => h !== proxy)
    }
    this.cameras.delete(id)
    this.onChange(this.state)
  }

  /** 移除单个对象（prop 几何体切换用） */
  removeObject(id: string): void {
    const obj = this.objects.get(id)
    if (obj) {
      this.scene.remove(obj)
      this.objects.delete(id)
    }
  }

  /** 重建 prop 的几何体（切换 shushuShape 后调用） */
  rebuildProp(id: string, shape: string): void {
    const rec = this.state.objects.find((o) => o.id === id)
    if (!rec) return
    rec.shushuShape = shape
    const old = this.objects.get(id)
    if (old) this.scene.remove(old)
    // 复用 build 的 prop 分支：临时构造
    const color = new THREE.Color(rec.color)
    const mat = new THREE.MeshStandardMaterial({ color, roughness: 0.65, metalness: 0.08 })
    let geo: THREE.BufferGeometry
    switch (shape) {
      case 'wall':
        geo = new THREE.BoxGeometry(2, 2, 0.08)
        break
      case 'plane':
      case 'floor':
      case 'ceiling':
      case 'circle':
      case 'ring':
        geo = new THREE.BoxGeometry(2, 0.08, 2)
        break
      case 'cylinder':
        geo = new THREE.CylinderGeometry(0.5, 0.5, 1, 24)
        break
      case 'sphere':
        geo = new THREE.SphereGeometry(0.5, 24, 18)
        break
      case 'cone':
        geo = new THREE.ConeGeometry(0.5, 1, 24)
        break
      case 'torus':
        geo = new THREE.TorusGeometry(0.4, 0.14, 14, 28)
        break
      case 'torusKnot':
        geo = new THREE.TorusKnotGeometry(0.36, 0.12, 64, 12)
        break
      case 'capsule':
        geo = new THREE.CapsuleGeometry(0.3, 0.6, 8, 16)
        break
      case 'dodecahedron':
        geo = new THREE.DodecahedronGeometry(0.55)
        break
      case 'icosahedron':
        geo = new THREE.IcosahedronGeometry(0.55)
        break
      case 'octahedron':
        geo = new THREE.OctahedronGeometry(0.55)
        break
      case 'tetrahedron':
        geo = new THREE.TetrahedronGeometry(0.6)
        break
      default:
        geo = new THREE.BoxGeometry(1, 1, 1)
    }
    const mesh = new THREE.Mesh(geo, mat)
    mesh.castShadow = true
    mesh.receiveShadow = true
    mesh.userData = { id, type: 'prop' }
    mesh.position.fromArray(rec.position)
    mesh.rotation.fromArray(rec.rotation as [number, number, number])
    mesh.scale.fromArray(rec.scale)
    this.scene.add(mesh)
    this.objects.set(id, mesh)
    if (this.transform.object === old) this.transform.attach(mesh)
  }

  /** 整场景替换（AI 生成用） */
  replaceScene(next: DirectorState): void {
    for (const [id, o] of this.objects) {
      this.scene.remove(o)
      void id
    }
    this.objects.clear()
    this.cameras.clear()
    this.rigs.clear()
    this.helpers = []
    this.state = JSON.parse(JSON.stringify(next))
    this.build()
    this.fitViewToScene()
    this.onChange(this.state)
  }

  setFov(fov: number): void {
    this.state.fov = fov
    for (const id of this.cameras.keys()) {
      this.refreshCamera(id)
      this.updateFrustum(id, fov)
    }
  }

  /** 环境光照：ambient 半球光强度、key 主光强度、shadow 阴影浓度（0 = 关阴影）、azimuth/elevation 光源方位 */
  setLighting(l: {
    ambient: number
    key: number
    shadow: number
    azimuth?: number
    elevation?: number
  }): void {
    this.state.lighting = { ...l }
    if (this.hemi) this.hemi.intensity = l.ambient
    if (this.keyLight) {
      this.keyLight.intensity = l.key
      const sh = this.keyLight.shadow as unknown as { intensity?: number }
      if ('intensity' in sh) sh.intensity = l.shadow
      this.keyLight.castShadow = this.shadowEnabled && l.shadow > 0.02
      if (l.azimuth !== undefined || l.elevation !== undefined) {
        const az = (((l.azimuth ?? 40) * Math.PI) / 180)
        const el = (((l.elevation ?? 45) * Math.PI) / 180)
        const d = 12
        this.keyLight.position.set(Math.sin(az) * Math.cos(el) * d, Math.sin(el) * d, Math.cos(az) * Math.cos(el) * d)
      }
    }
  }

  /** 视口辅助显示开关（网格 / 投影 / 角色标签 / 机位代理） */
  gridVisible = true
  shadowEnabled = true
  labelsVisible = true
  proxiesVisible = true
  private viewMode: 'perspective' | 'top' | 'preview' = 'perspective'
  private savedCam: { pos: THREE.Vector3; target: THREE.Vector3 } | null = null

  applyVisibility(): void {
    const preview = this.viewMode === 'preview'
    if (this.grid) this.grid.visible = this.gridVisible && !preview
    if (this.floor) this.floor.visible = true
    for (const [id, o] of this.objects) {
      const rec = this.state.objects.find((x) => x.id === id)
      const label = o.userData?.label as THREE.Object3D | undefined
      if (label) label.visible = this.labelsVisible
      if (rec?.type === 'camera') o.visible = this.proxiesVisible && !preview
      o.traverse((c) => {
        if ((c as THREE.Mesh).isMesh) (c as THREE.Mesh).castShadow = this.shadowEnabled
      })
    }
    if (this.keyLight) this.keyLight.castShadow = this.shadowEnabled && (this.state.lighting?.shadow ?? 0.6) > 0.02
  }

  /** 三段视图：perspective 自由编辑 / top 平面布局 / preview 机位取景 */
  setViewMode(mode: 'perspective' | 'top' | 'preview', cameraId?: string | null): void {
    this.viewMode = mode
    if (mode === 'preview') {
      this.viewThrough(cameraId ?? null)
      this.applyVisibility()
      return
    }
    for (const h of this.helpers) h.visible = false
    if (this.transform) this.transform.getHelper().visible = true
    if (mode === 'perspective') {
      this.orbit.enabled = true
      this.camera.up.set(0, 1, 0)
      const s = this.savedCam
      if (s) {
        this.camera.position.copy(s.pos)
        this.orbit.target.copy(s.target)
        this.savedCam = null
      } else {
        this.camera.position.set(3.6, 2.6, 6.4)
        this.orbit.target.set(0, 1, 0)
      }
      this.camera.fov = 45
      this.camera.updateProjectionMatrix()
      this.orbit.update()
    } else {
      this.savedCam = { pos: this.camera.position.clone(), target: this.orbit.target.clone() }
      this.orbit.enabled = true
      this.camera.up.set(0, 0, -1)
      this.orbit.target.set(this.orbit.target.x, 0, this.orbit.target.z)
      this.camera.position.set(this.orbit.target.x, 16, this.orbit.target.z + 0.001)
      this.camera.fov = 45
      this.camera.updateProjectionMatrix()
      this.camera.lookAt(this.orbit.target)
      this.orbit.update()
    }
    this.applyVisibility()
  }

  setSnap(on: boolean): void {
    this.transform.setTranslationSnap(on ? 0.5 : null)
    this.transform.setRotationSnap(on ? (15 * Math.PI) / 180 : null)
    this.transform.setScaleSnap(on ? 0.1 : null)
  }

  /** 拍摄截图：按画幅比例 + 长边分辨率出图，隐藏网格/轴柄，可加水印 */
  snapshotAs(
    opts: { aspect?: string; longEdge?: number; watermark?: string; cameraId?: string | null } = {}
  ): string {
    const [aw, ah] = String(opts.aspect ?? '16:9').split(':').map((n) => Number(n) || 1)
    const ratio = aw / ah
    const long = opts.longEdge ?? 1920
    const w = ratio >= 1 ? long : Math.max(1, Math.round(long * ratio))
    const h = ratio >= 1 ? Math.max(1, Math.round(long / ratio)) : long
    const cam = (opts.cameraId ? this.cameras.get(opts.cameraId) : this.camera) ?? this.camera
    const prevAspect = cam.aspect
    cam.aspect = ratio
    cam.updateProjectionMatrix()

    const canvas = document.createElement('canvas')
    canvas.width = w
    canvas.height = h
    const r = new THREE.WebGLRenderer({ canvas, antialias: true, preserveDrawingBuffer: true })
    r.setPixelRatio(1)
    r.setSize(w, h, false)
    r.shadowMap.enabled = this.shadowEnabled

    const hidden: THREE.Object3D[] = []
    const hide = (o: THREE.Object3D | null | undefined): void => {
      if (o && o.visible) {
        o.visible = false
        hidden.push(o)
      }
    }
    hide(this.grid)
    hide(this.transform.getHelper())
    if (this.viewMode !== 'preview') this.helpers.forEach((x) => hide(x))
    r.render(this.scene, cam)
    hidden.forEach((o) => (o.visible = true))
    cam.aspect = prevAspect
    cam.updateProjectionMatrix()
    r.dispose()
    r.forceContextLoss()

    if (opts.watermark) {
      const ctx = canvas.getContext('2d')
      if (ctx) {
        const fs = Math.max(12, Math.round(h * 0.026))
        ctx.font = `600 ${fs}px Consolas, "Microsoft YaHei"`
        const tw = ctx.measureText(opts.watermark).width
        const pad = Math.round(fs * 0.55)
        ctx.fillStyle = 'rgba(0,0,0,0.55)'
        ctx.fillRect(pad, pad, tw + pad * 2, fs + pad * 2)
        ctx.fillStyle = '#fff'
        ctx.textBaseline = 'top'
        ctx.fillText(opts.watermark, pad * 2, pad * 2)
      }
    }
    return canvas.toDataURL('image/png')
  }

  /** 导出场景 OBJ（几何 + 顶点色） */
  exportObjText(): string {
    const hidden: THREE.Object3D[] = []
    const hide = (o: THREE.Object3D | null | undefined): void => {
      if (o && o.visible) {
        o.visible = false
        hidden.push(o)
      }
    }
    hide(this.grid)
    hide(this.transform.getHelper())
    this.helpers.forEach((x) => hide(x))
    let text = ''
    try {
      text = new OBJExporter().parse(this.scene)
    } finally {
      hidden.forEach((o) => (o.visible = true))
    }
    return text
  }

  /** 实时录制画布（优先 MP4/H.264，退回 WebM），返回 Blob */
  recordVideo(seconds: number, cameraId?: string | null): Promise<{ blob: Blob; ext: string }> {
    return new Promise((resolve) => {
      if (cameraId) this.viewThrough(cameraId)
      const stream = this.renderer.domElement.captureStream(30)
      const candidates = [
        'video/mp4;codecs=avc1.42E01E',
        'video/mp4',
        'video/webm;codecs=vp9',
        'video/webm;codecs=vp8',
        'video/webm'
      ]
      const mime = candidates.find((m) => {
        try {
          return MediaRecorder.isTypeSupported(m)
        } catch {
          return false
        }
      })
      const rec = new MediaRecorder(stream, mime ? { mimeType: mime, videoBitsPerSecond: 8_000_000 } : undefined)
      const chunks: Blob[] = []
      rec.ondataavailable = (e) => {
        if (e.data && e.data.size) chunks.push(e.data)
      }
      rec.onstop = () => {
        stream.getTracks().forEach((t) => t.stop())
        resolve({ blob: new Blob(chunks, { type: mime ?? 'video/webm' }), ext: (mime ?? '').includes('mp4') ? 'mp4' : 'webm' })
      }
      rec.start(250)
      window.setTimeout(() => {
        try {
          rec.stop()
        } catch {
          /* already stopped */
        }
      }, Math.max(600, Math.round(seconds * 1000)))
    })
  }

  /** 让机位朝向某个对象（注视目标） */
  lookAtObject(camId: string, targetId: string): void {
    const proxy = this.objects.get(camId)
    const target = this.objects.get(targetId)
    if (!proxy || !target) return
    const p = new THREE.Vector3()
    target.getWorldPosition(p)
    p.y += 1.0
    proxy.lookAt(p)
    this.refreshCamera(camId)
  }

  setColor(id: string, color: string): void {
    const c = new THREE.Color(color)
    const obj = this.objects.get(id)
    obj?.traverse((o) => {
      const m = (o as THREE.Mesh).material
      if (m && (m as THREE.MeshStandardMaterial).color) (m as THREE.MeshStandardMaterial).color.copy(c)
    })
    const rec = this.state.objects.find((o) => o.id === id)
    if (rec) rec.color = color
    // 不回调 onChange：颜色由 React 侧维护，避免用旧快照覆盖刚改的变换
  }

  resetView(): void {
    this.viewThrough(null)
  }

  snapshot(): string {
    this.renderer.render(this.scene, this.camera)
    // 节点缩略图用：降到 320 宽 JPEG，防止 dataURL 撑爆 canvas.json（P2-9）
    const src = this.renderer.domElement
    const scale = Math.min(1, 320 / Math.max(1, src.width))
    const out = document.createElement('canvas')
    out.width = Math.max(1, Math.round(src.width * scale))
    out.height = Math.max(1, Math.round(src.height * scale))
    const ctx = out.getContext('2d')
    if (ctx) ctx.drawImage(src, 0, 0, out.width, out.height)
    return out.toDataURL('image/jpeg', 0.78)
  }

  resize(): void {
    const w = this.host.clientWidth
    const h = this.host.clientHeight
    if (!w || !h) return
    this.renderer.setSize(w, h)
    this.camera.aspect = w / h
    this.camera.updateProjectionMatrix()
  }

  private faceTarget(proxy: THREE.Object3D, target: THREE.Vector3): void {
    const m = new THREE.Matrix4().lookAt(proxy.position, target, new THREE.Vector3(0, 1, 0))
    proxy.quaternion.setFromRotationMatrix(m)
    const cam = this.cameras.get(proxy.userData.id as string)
    if (cam) {
      cam.position.copy(proxy.position)
      cam.quaternion.copy(proxy.quaternion)
    }
  }

  private tick = (): void => {
    this.raf = requestAnimationFrame(this.tick)
    for (const o of this.state.objects) {
      if (o.type !== 'camera') continue
      const proxy = this.objects.get(o.id)
      const cam = this.cameras.get(o.id)
      if (!proxy || !cam) continue
      // 跟随 / 注视
      if (o.lookAtMode === 'follow' && o.followId) {
        const t = this.objects.get(o.followId)
        if (t) {
          const p = new THREE.Vector3()
          t.getWorldPosition(p)
          p.y += 1.0
          this.faceTarget(proxy, p)
        }
      } else if (o.lookAtMode === 'manual' && o.lookAtPoint) {
        this.faceTarget(proxy, new THREE.Vector3(...o.lookAtPoint))
      }
      // 每帧把机位变换同步给真实相机，预览窗才会跟着动
      cam.position.copy(proxy.position)
      cam.quaternion.copy(proxy.quaternion)
      if (cam.fov !== this.state.fov) {
        cam.fov = this.state.fov
        cam.updateProjectionMatrix()
      }
    }
    this.orbit.update()
    this.renderer.render(this.scene, this.camera)
  }

  /** 渲染机位视角缩略图（供右侧面板预览） */
  captureView(camId: string): string {
    const cam = this.cameras.get(camId)
    if (!cam) return ''
    if (!this.previewRenderer || !this.previewCanvas) {
      this.previewCanvas = document.createElement('canvas')
      this.previewRenderer = new THREE.WebGLRenderer({
        canvas: this.previewCanvas,
        antialias: true,
        preserveDrawingBuffer: true
      })
      this.previewRenderer.setPixelRatio(1)
      this.previewRenderer.setSize(384, 216, false)
    }
    const hidden: THREE.Object3D[] = []
    const hide = (o: THREE.Object3D | null | undefined): void => {
      if (o && o.visible) {
        o.visible = false
        hidden.push(o)
      }
    }
    this.helpers.forEach((h) => hide(h))
    hide(this.grid)
    hide(this.transform.getHelper())
    this.previewRenderer.render(this.scene, cam)
    this.previewRenderer.setSize(384, 216, false)
    hidden.forEach((o) => (o.visible = true))
    return this.previewCanvas.toDataURL('image/jpeg', 0.72)
  }

  dispose(): void {
    cancelAnimationFrame(this.raf)
    this.transform.detach()
    this.transform.dispose()
    this.orbit.dispose()
    this.renderer.dispose()
    if (this.renderer.domElement.parentElement === this.host) this.host.removeChild(this.renderer.domElement)
  }
}