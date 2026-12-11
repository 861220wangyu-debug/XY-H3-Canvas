import * as THREE from 'three'

export interface CharacterRig {
  group: THREE.Group
  joints: Record<string, THREE.Object3D>
}

export const JOINT_LABELS: Array<{ key: string; label: string; axis: 'x' | 'y' | 'z'; min: number; max: number }> = [
  { key: 'spine', label: '脊柱', axis: 'x', min: -30, max: 30 },
  { key: 'neck', label: '颈部', axis: 'x', min: -40, max: 40 },
  { key: 'shoulderL', label: '左大臂', axis: 'z', min: -90, max: 60 },
  { key: 'shoulderR', label: '右大臂', axis: 'z', min: -60, max: 90 },
  { key: 'elbowL', label: '左小臂', axis: 'x', min: -120, max: 20 },
  { key: 'elbowR', label: '右小臂', axis: 'x', min: -120, max: 20 },
  { key: 'hipL', label: '左大腿', axis: 'x', min: -80, max: 45 },
  { key: 'hipR', label: '右大腿', axis: 'x', min: -80, max: 45 },
  { key: 'kneeL', label: '左小腿', axis: 'x', min: -10, max: 110 },
  { key: 'kneeR', label: '右小腿', axis: 'x', min: -10, max: 110 }
]

/** 层级人形：每个关节是独立 Group，可单独旋转做姿势 */
export function makeCharacter(color: THREE.ColorRepresentation): CharacterRig {
  const joints: Record<string, THREE.Object3D> = {}
  const root = new THREE.Group()
  const mat = new THREE.MeshStandardMaterial({ color, roughness: 0.42, metalness: 0.12 })
  const jointMat = new THREE.MeshStandardMaterial({ color, roughness: 0.62, metalness: 0.06 })

  const addBall = (parent: THREE.Object3D, r: number): void => {
    const m = new THREE.Mesh(new THREE.SphereGeometry(r, 14, 12), jointMat)
    parent.add(m)
  }
  const addLimb = (parent: THREE.Object3D, len: number, r: number): void => {
    const m = new THREE.Mesh(new THREE.CapsuleGeometry(r, Math.max(0.01, len - r * 2), 6, 12), mat)
    m.position.y = -len / 2
    parent.add(m)
  }

  // 骨盆
  const pelvis = new THREE.Group()
  pelvis.position.y = 0.93
  root.add(pelvis)
  joints.pelvis = pelvis
  const hipBall = new THREE.Mesh(new THREE.SphereGeometry(0.116, 16, 12), mat)
  hipBall.scale.set(1.15, 0.86, 0.8)
  pelvis.add(hipBall)

  // 脊柱 + 躯干
  const spine = new THREE.Group()
  spine.position.y = 0.02
  pelvis.add(spine)
  joints.spine = spine
  const profile: Array<[number, number]> = [
    [0.112, 0.95],
    [0.12, 1.02],
    [0.114, 1.1],
    [0.102, 1.16],
    [0.125, 1.26],
    [0.155, 1.36],
    [0.166, 1.43],
    [0.146, 1.48],
    [0.095, 1.52]
  ]
  const torso = new THREE.Mesh(
    new THREE.LatheGeometry(profile.map(([r, y]) => new THREE.Vector2(r, y - 0.95)), 24),
    mat
  )
  torso.scale.z = 0.72
  spine.add(torso)

  // 颈 + 头
  const neck = new THREE.Group()
  neck.position.y = 0.55
  spine.add(neck)
  joints.neck = neck
  const neckMesh = new THREE.Mesh(new THREE.CylinderGeometry(0.046, 0.054, 0.1, 12), jointMat)
  neckMesh.position.y = 0.03
  neck.add(neckMesh)
  const head = new THREE.Mesh(new THREE.SphereGeometry(0.108, 22, 18), mat)
  head.position.y = 0.152
  head.scale.set(0.94, 1.1, 0.98)
  neck.add(head)

  // 手臂
  for (const s of [-1, 1]) {
    const side = s > 0 ? 'R' : 'L'
    const shoulder = new THREE.Group()
    shoulder.position.set(0.152 * s, 0.5, 0)
    spine.add(shoulder)
    joints[`shoulder${side}`] = shoulder
    addBall(shoulder, 0.056)
    addLimb(shoulder, 0.27, 0.043)

    const elbow = new THREE.Group()
    elbow.position.y = -0.27
    shoulder.add(elbow)
    joints[`elbow${side}`] = elbow
    addBall(elbow, 0.045)
    addLimb(elbow, 0.26, 0.037)

    const hand = new THREE.Mesh(new THREE.BoxGeometry(0.048, 0.105, 0.034), jointMat)
    hand.position.y = -0.31
    elbow.add(hand)
  }

  // 腿
  for (const s of [-1, 1]) {
    const side = s > 0 ? 'R' : 'L'
    const hip = new THREE.Group()
    hip.position.set(0.076 * s, -0.005, 0)
    pelvis.add(hip)
    joints[`hip${side}`] = hip
    addLimb(hip, 0.43, 0.062)

    const knee = new THREE.Group()
    knee.position.y = -0.43
    hip.add(knee)
    joints[`knee${side}`] = knee
    addBall(knee, 0.052)
    addLimb(knee, 0.4, 0.049)

    const foot = new THREE.Mesh(new THREE.BoxGeometry(0.086, 0.055, 0.205), jointMat)
    foot.position.set(0, -0.43, 0.048)
    knee.add(foot)
  }

  root.traverse((o) => {
    const m = o as THREE.Mesh
    if (m.isMesh) {
      m.castShadow = true
      m.receiveShadow = true
    }
  })
  return { group: root, joints }
}
