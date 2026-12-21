import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import * as THREE from 'three'
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js'
import { Icon } from '../components/Icon'
import { useApp } from '../lib/store'
import { callLlm, llmMissingHint, llmReady } from '../lib/ai'
import {
  DIRECTOR_POSES,
  createDefaultDirectorPlan,
  directorOutputSize,
  normalizeDirectorPlan,
  resolveActorPositions,
  type DirectorActor,
  type DirectorActorKey,
  type DirectorCameraKey,
  type DirectorPlan,
  type DirectorPoseId,
  type DirectorProp
} from '../lib/director'
import { buildDirectorSystemPrompt, buildDirectorUserPrompt, extractJsonObject } from '../lib/director-analysis'
import { buildH3DirectorPrompt } from '../lib/h3-director-prompt'
import { probeDirectorPlan, type DirectorIssue } from '../lib/director-probe'
import { frameCameraKeys } from '../lib/director-camera'
import { simulateTrajectories as solveMotionTrajectories, withMotionSamples } from '../lib/director-motion'

const R = Math.PI / 180
const fileNameOf = (p: string): string => p.split(/[\\/]/).pop() || p
const lerp = (a: number, b: number, u: number): number => a + (b - a) * u
const deg = (v: number): number => v * R
const cubic = (p0: number, p1: number, p2: number, p3: number, u: number): number =>
  0.5 * (2 * p1 + (-p0 + p2) * u + (2 * p0 - 5 * p1 + 4 * p2 - p3) * u * u + (-p0 + 3 * p1 - 3 * p2 + p3) * u * u * u)

/** 人物统一用等高圆柱胶囊几何体表示：不再做关节小动作，颜色明显区别于灰色场景道具 */
const ACTOR_HEIGHT = 1.72
const ACTOR_COLORS = ['#35e6c2', '#ffb86b', '#ff7aa8', '#8fb7ff', '#c9b8ff', '#ffd166', '#7ff0a8']

function actorColor(actor: DirectorActor, index: number): string {
  const c = String(actor.color ?? '').trim()
  // 忽略近白色默认值，强制用高亮色和灰色场景道具区分
  if (c && !/^#?(f[0-9a-f]{5}|e[0-9a-f]{5}|ffffff|fff)$/i.test(c)) return c
  return ACTOR_COLORS[index % ACTOR_COLORS.length]
}

/** 头顶文字标识：CanvasTexture Sprite，会一起被 WebGL 渲染进白模预演视频 */
function makeLabelSprite(text: string, accent = '#9fb3c8'): THREE.Sprite {
  const label = String(text || '物体').trim() || '物体'
  const canvas = document.createElement('canvas')
  const ctx = canvas.getContext('2d') as CanvasRenderingContext2D
  const fs = 48
  ctx.font = `600 ${fs}px "Microsoft YaHei", "Segoe UI", sans-serif`
  const tw = Math.ceil(ctx.measureText(label).width)
  canvas.width = Math.min(1024, Math.max(180, tw + 72))
  canvas.height = 104
  const c = ctx
  c.clearRect(0, 0, canvas.width, canvas.height)
  const r = 22
  const w = canvas.width
  const h = canvas.height
  c.beginPath()
  c.moveTo(r, 4)
  c.lineTo(w - r, 4)
  c.quadraticCurveTo(w - 4, 4, w - 4, r)
  c.lineTo(w - 4, h - r)
  c.quadraticCurveTo(w - 4, h - 4, w - r, h - 4)
  c.lineTo(r, h - 4)
  c.quadraticCurveTo(4, h - 4, 4, h - r)
  c.lineTo(4, r)
  c.quadraticCurveTo(4, 4, r, 4)
  c.closePath()
  c.fillStyle = 'rgba(4,9,15,0.86)'
  c.fill()
  c.lineWidth = 4
  c.strokeStyle = accent
  c.stroke()
  c.font = `600 ${fs}px "Microsoft YaHei", "Segoe UI", sans-serif`
  c.textAlign = 'center'
  c.textBaseline = 'middle'
  c.fillStyle = '#f3f8fc'
  c.fillText(label, w / 2, h / 2 + 3)
  const tex = new THREE.CanvasTexture(canvas)
  tex.colorSpace = THREE.SRGBColorSpace
  tex.minFilter = THREE.LinearFilter
  tex.magFilter = THREE.LinearFilter
  tex.needsUpdate = true
  const mat = new THREE.SpriteMaterial({ map: tex, transparent: true, depthTest: false, depthWrite: false, sizeAttenuation: false })
  const sp = new THREE.Sprite(mat)
  sp.renderOrder = 999
  sp.center.set(0.5, 0)
  sp.userData.isLabel = true
  const sy = 0.07
  sp.scale.set(sy * (canvas.width / canvas.height), sy, 1)
  return sp
}

interface Rig {
  root: THREE.Group
  body: THREE.Group
  hip: THREE.Group
  torso: THREE.Mesh
  legL: THREE.Group
  legR: THREE.Group
  kneeL: THREE.Group
  kneeR: THREE.Group
  armL: THREE.Group
  armR: THREE.Group
  elbowL: THREE.Group
  elbowR: THREE.Group
  label: THREE.Sprite
  height: number
}

/** 多形态基础几何拼凑的示意模型：只求一眼看懂大致形态（桌椅/沙发/床/柜/树/石头/珊瑚/鱼/车/船/房屋等） */
function buildSubjectGeometry(model: string, color: string, w: number, h: number, d: number): THREE.Group {
  const g = new THREE.Group()
  const mat = new THREE.MeshStandardMaterial({ color, roughness: 0.55, metalness: 0.04 })
  const mat2 = new THREE.MeshStandardMaterial({ color, roughness: 0.72, metalness: 0.02 })
  const add = (geo: THREE.BufferGeometry, x: number, y: number, z: number, m: THREE.Material = mat, rx = 0, ry = 0, rz = 0): void => {
    const mesh = new THREE.Mesh(geo, m)
    mesh.position.set(x, y, z)
    mesh.rotation.set(rx, ry, rz)
    g.add(mesh)
  }
  const m = (model || '').toLowerCase()
  const ww = Math.max(0.08, w), hh = Math.max(0.08, h), dd = Math.max(0.06, d)
  if (m === 'table' || m === 'coffee_table') {
    add(new THREE.BoxGeometry(ww, Math.max(0.05, hh * 0.16), dd), 0, hh, 0)
    const legH = Math.max(0.08, hh * 0.9)
    for (const sx of [-1, 1]) for (const sz of [-1, 1]) add(new THREE.CylinderGeometry(0.035, 0.035, legH, 8), sx * (ww / 2 - 0.1), legH / 2, sz * (dd / 2 - 0.1), mat2)
  } else if (m === 'sofa') {
    add(new THREE.BoxGeometry(ww, hh * 0.46, dd), 0, hh * 0.23, 0)
    add(new THREE.BoxGeometry(ww, hh * 0.72, dd * 0.24), 0, hh * 0.48, -dd * 0.38, mat2)
    for (const sx of [-1, 1]) add(new THREE.BoxGeometry(ww * 0.13, hh * 0.62, dd), sx * ww * 0.435, hh * 0.31, 0, mat2)
    add(new THREE.BoxGeometry(ww * 0.72, hh * 0.16, dd * 0.68), 0, hh * 0.54, dd * 0.04)
  } else if (m === 'chair') {
    add(new THREE.BoxGeometry(ww, hh * 0.12, dd), 0, hh * 0.52, 0)
    add(new THREE.BoxGeometry(ww, hh * 0.55, dd * 0.14), 0, hh * 0.76, -dd * 0.43, mat2)
    for (const sx of [-1, 1]) for (const sz of [-1, 1]) add(new THREE.BoxGeometry(Math.max(0.035, ww * 0.09), hh * 0.5, Math.max(0.035, dd * 0.09)), sx * ww * 0.4, hh * 0.25, sz * dd * 0.38, mat2)
  } else if (m === 'bed') {
    add(new THREE.BoxGeometry(ww, hh * 0.36, dd), 0, hh * 0.18, 0, mat2)
    add(new THREE.BoxGeometry(ww * 0.95, hh * 0.24, dd * 0.94), 0, hh * 0.47, 0)
    add(new THREE.BoxGeometry(ww * 0.7, hh * 0.16, dd * 0.25), 0, hh * 0.63, -dd * 0.34, mat2)
  } else if (m === 'cabinet') {
    add(new THREE.BoxGeometry(ww, hh, dd), 0, hh / 2, 0, mat2)
    for (let i = 0; i < 3; i += 1) add(new THREE.BoxGeometry(ww * 0.94, hh * 0.25, Math.max(0.02, dd * 0.04)), 0, hh * (0.18 + i * 0.29), dd / 2 + 0.01)
  } else if (m === 'window' || m === 'wall') {
    add(new THREE.BoxGeometry(ww, hh, m === 'wall' ? Math.max(0.06, dd) : Math.max(0.03, dd * 0.25)), 0, hh / 2, 0, new THREE.MeshStandardMaterial({ color, roughness: 0.5, transparent: m === 'window', opacity: m === 'window' ? 0.32 : 1 }))
    if (m === 'window') {
      add(new THREE.BoxGeometry(ww, Math.max(0.035, hh * 0.04), dd * 0.6), 0, hh * 0.5, 0, mat2)
      add(new THREE.BoxGeometry(Math.max(0.035, ww * 0.04), hh, dd * 0.6), 0, hh / 2, 0, mat2)
    }
  } else if (m === 'tree' || m === 'conifer') {
    const trunkH = hh * 0.34
    add(new THREE.CylinderGeometry(Math.max(0.035, Math.min(ww, dd) * 0.07), Math.max(0.05, Math.min(ww, dd) * 0.1), trunkH, 10), 0, trunkH / 2, 0, mat2)
    for (let i = 0; i < 3; i += 1) {
      const r = (ww / 2) * (1 - i * 0.22)
      const ch = hh * 0.31
      add(new THREE.ConeGeometry(r, ch, 16), 0, trunkH + i * hh * 0.19 + ch / 2, 0, i % 2 ? mat : mat2)
    }
  } else if (m === 'rock') {
    const mesh = new THREE.Mesh(new THREE.DodecahedronGeometry(0.5, 0), mat2)
    mesh.scale.set(ww, hh, dd)
    mesh.position.y = hh / 2
    g.add(mesh)
  } else if (m === 'coral') {
    for (let i = 0; i < 4; i += 1) add(new THREE.ConeGeometry(ww * (0.09 + i * 0.018), hh * (0.55 + i * 0.12), 8), (i - 1.5) * ww * 0.14, hh * (0.275 + i * 0.06), (i % 2 ? 1 : -1) * dd * 0.1, i % 2 ? mat : mat2, (i - 1.5) * 0.12)
  } else if (m === 'plant' || m === 'kelp') {
    for (let i = 0; i < 5; i += 1) {
      const h2 = hh * (0.55 + (i % 3) * 0.2)
      add(new THREE.CylinderGeometry(ww * 0.025, ww * 0.05, h2, 6), (i - 2) * ww * 0.16, h2 / 2, (i % 2 ? 1 : -1) * dd * 0.15, i % 2 ? mat2 : mat, (i - 2) * 0.08, 0, (i - 2) * 0.06)
    }
  } else if (m === 'fish' || m === 'whale') {
    const body = new THREE.Mesh(new THREE.SphereGeometry(0.5, 16, 12), mat)
    body.scale.set(ww, hh, dd)
    body.position.y = hh / 2
    g.add(body)
    add(new THREE.ConeGeometry(hh * 0.3, dd * 0.28, 8), 0, hh / 2, -dd * 0.58, mat2, -Math.PI / 2)
    add(new THREE.ConeGeometry(hh * 0.16, ww * 0.22, 6), 0, hh * 0.92, 0, mat2)
    for (const sx of [-1, 1]) add(new THREE.ConeGeometry(hh * 0.13, ww * 0.24, 6), sx * ww * 0.45, hh * 0.46, dd * 0.06, mat2, 0, 0, sx * -1.2)
  } else if (m === 'vehicle' || m === 'car') {
    add(new THREE.BoxGeometry(ww, hh * 0.42, dd), 0, hh * 0.34, 0)
    add(new THREE.BoxGeometry(ww * 0.68, hh * 0.36, dd * 0.48), 0, hh * 0.7, -dd * 0.04, mat2)
    for (const sx of [-1, 1]) for (const sz of [-1, 1]) add(new THREE.CylinderGeometry(hh * 0.17, hh * 0.17, Math.max(0.08, ww * 0.12), 14), sx * ww * 0.42, hh * 0.17, sz * dd * 0.3, mat2, 0, 0, Math.PI / 2)
  } else if (m === 'boat' || m === 'ship') {
    const hull = new THREE.Mesh(new THREE.CylinderGeometry(0.5, 0.36, 1, 12), mat)
    hull.scale.set(ww, dd, hh * 0.42)
    hull.rotation.z = Math.PI / 2
    hull.position.y = hh * 0.22
    g.add(hull)
    add(new THREE.CylinderGeometry(0.025, 0.03, hh * 0.62, 8), 0, hh * 0.55, 0, mat2)
    add(new THREE.ConeGeometry(ww * 0.22, hh * 0.45, 4), 0, hh * 0.72, 0, mat2)
  } else if (m === 'building' || m === 'house') {
    add(new THREE.BoxGeometry(ww * 0.86, hh * 0.72, dd * 0.86), 0, hh * 0.36, 0, mat2)
    add(new THREE.ConeGeometry(Math.max(ww, dd) * 0.58, hh * 0.28, 4), 0, hh * 0.86, 0, mat, 0, Math.PI / 4)
    add(new THREE.BoxGeometry(ww * 0.22, hh * 0.32, Math.max(0.03, dd * 0.04)), 0, hh * 0.16, dd * 0.445)
  } else if (m === 'capsule') {
    add(new THREE.CapsuleGeometry(Math.min(ww, dd) / 2, Math.max(0.05, hh - Math.min(ww, dd)), 6, 12), 0, hh / 2, 0)
  } else if (m === 'sphere') {
    const s = new THREE.Mesh(new THREE.SphereGeometry(0.5, 18, 14), mat)
    s.scale.set(ww, hh, dd)
    s.position.y = hh / 2
    g.add(s)
  } else if (m === 'cylinder') {
    add(new THREE.CylinderGeometry(ww / 2, ww / 2, hh, 18), 0, hh / 2, 0)
  } else {
    add(new THREE.BoxGeometry(ww, hh, dd), 0, hh / 2, 0)
  }
  return g
}

/** 关节简模：躯干 + 头 + 上下臂 + 大腿小腿，共 12 个网格，够表达站/走/跑/坐/蹲/跳，不做手指表情级细节 */
function buildActorGeometry(color: string, labelText: string): Rig {
  const root = new THREE.Group()
  const body = new THREE.Group()
  root.add(body)
  const mat = new THREE.MeshStandardMaterial({ color, roughness: 0.42, metalness: 0.08, emissive: new THREE.Color(color).multiplyScalar(0.08) })
  const dark = new THREE.MeshStandardMaterial({ color: '#0b131a', roughness: 0.6 })
  const hip = new THREE.Group()
  hip.position.y = 0.92
  body.add(hip)

  const torso = new THREE.Mesh(new THREE.CapsuleGeometry(0.185, 0.3, 6, 16), mat)
  torso.position.y = 0.24
  torso.scale.z = 0.62
  hip.add(torso)

  const head = new THREE.Mesh(new THREE.SphereGeometry(0.122, 20, 16), mat)
  head.position.y = 0.62
  hip.add(head)
  // 朝向标记：0° 面向 +Z
  const nose = new THREE.Mesh(new THREE.ConeGeometry(0.045, 0.1, 10), dark)
  nose.rotation.x = Math.PI / 2
  nose.position.set(0, 0.62, 0.12)
  hip.add(nose)

  const limb = (len: number, r: number): THREE.Mesh => {
    const m = new THREE.Mesh(new THREE.CapsuleGeometry(r, Math.max(0.02, len - r * 2), 4, 10), mat)
    m.position.y = -len / 2
    return m
  }
  const joint = (parent: THREE.Object3D, x: number, y: number, ball = 0.06): THREE.Group => {
    const g = new THREE.Group()
    g.position.set(x, y, 0)
    // 关节球：盖住上下两节之间的缺口，避免屈肘屈膝时看起来“断成几截”
    if (ball > 0) {
      const b = new THREE.Mesh(new THREE.SphereGeometry(ball, 12, 10), mat)
      g.add(b)
    }
    parent.add(g)
    return g
  }

  // 手臂：肩 → 上臂 → 肘 → 前臂
  const armL = joint(hip, 0.235, 0.42, 0.075)
  armL.add(limb(0.27, 0.058))
  const elbowL = joint(armL, 0, -0.27, 0.055)
  elbowL.add(limb(0.25, 0.05))
  const armR = joint(hip, -0.235, 0.42, 0.075)
  armR.add(limb(0.27, 0.058))
  const elbowR = joint(armR, 0, -0.27, 0.055)
  elbowR.add(limb(0.25, 0.05))

  // 腿：髋 → 大腿 → 膝 → 小腿（0.47 + 0.45 = 0.92，站立时脚正好落地）
  const legL = joint(hip, 0.098, 0, 0.085)
  legL.add(limb(0.47, 0.072))
  const kneeL = joint(legL, 0, -0.47, 0.062)
  kneeL.add(limb(0.45, 0.06))
  const legR = joint(hip, -0.098, 0, 0.085)
  legR.add(limb(0.47, 0.072))
  const kneeR = joint(legR, 0, -0.47, 0.062)
  kneeR.add(limb(0.45, 0.06))

  const label = makeLabelSprite(labelText, color)
  label.position.set(0, ACTOR_HEIGHT + 0.24, 0)
  root.add(label)
  return { root, body, hip, torso, legL, legR, kneeL, kneeR, armL, armR, elbowL, elbowR, label, height: ACTOR_HEIGHT }
}

interface PoseParams {
  /** 骨盆高度（米）：坐下/下蹲靠降低骨盆 + 屈膝表达 */
  hip: number
  /** 大腿基准角（负=向前抬） */
  thigh: number
  /** 膝弯曲角（正=小腿向后折） */
  knee: number
  /** 上臂基准角（负=向前抬） */
  arm: number
  elbow: number
  /** 躯干前倾 */
  lean: number
  /** 摆动幅度：走/跑靠这个产生步态 */
  gait: number
  gaitFreq: number
}

const POSE_PARAMS: Record<DirectorPoseId, PoseParams> = {
  stand: { hip: 0.92, thigh: 0, knee: 0.02, arm: 0.02, elbow: -0.06, lean: 0, gait: 0, gaitFreq: 0 },
  walk: { hip: 0.92, thigh: 0, knee: 0.05, arm: 0, elbow: -0.12, lean: 0.04, gait: 0.46, gaitFreq: 1.7 },
  run: { hip: 0.9, thigh: -0.1, knee: 0.25, arm: -0.15, elbow: -0.7, lean: 0.22, gait: 0.85, gaitFreq: 2.5 },
  turn: { hip: 0.92, thigh: 0, knee: 0.05, arm: 0.05, elbow: -0.1, lean: 0.02, gait: 0.12, gaitFreq: 1.1 },
  sit: { hip: 0.5, thigh: -1.45, knee: 1.4, arm: -0.12, elbow: -0.25, lean: 0.05, gait: 0, gaitFreq: 0 },
  crouch: { hip: 0.74, thigh: -0.92, knee: 1.5, arm: -0.2, elbow: -0.35, lean: 0.26, gait: 0, gaitFreq: 0 },
  jump: { hip: 0.96, thigh: -0.55, knee: 0.95, arm: -1.5, elbow: -0.2, lean: -0.05, gait: 0, gaitFreq: 0 }
}

/** 关节化体态：走/跑有真实步态摆臂摆腿，坐/蹲降骨盆屈膝，跳跃收腿，其余靠位置轨迹表达 */
function applyActorPose(rig: Rig, poseA: DirectorPoseId, poseB: DirectorPoseId, u: number, t: number, moveSpeed = 0): void {
  const a = POSE_PARAMS[poseA] ?? POSE_PARAMS.stand
  const b = POSE_PARAMS[poseB] ?? POSE_PARAMS.stand
  const mix = (k: keyof PoseParams): number => lerp(a[k], b[k], u)
  rig.hip.position.y = mix('hip')
  rig.torso.rotation.x = mix('lean')
  // 关键帧姿势可能仍写 stand；以碰撞求解后的真实速度兜底步态，避免“人在平移但腿不动”。
  const motion = Math.max(0, Math.min(1, (moveSpeed - 0.25) / 0.85))
  const gait = Math.max(mix('gait'), motion * 0.58)
  const freq = motion > 0.01 ? 1.45 + moveSpeed * 0.55 : mix('gaitFreq')
  const ph = t * freq * Math.PI * 2
  const sw = Math.sin(ph) * gait
  rig.legL.rotation.x = mix('thigh') + sw
  rig.legR.rotation.x = mix('thigh') - sw
  rig.kneeL.rotation.x = mix('knee') + Math.max(0, -sw) * 0.55
  rig.kneeR.rotation.x = mix('knee') + Math.max(0, sw) * 0.55
  rig.armL.rotation.x = mix('arm') - sw * 0.75
  rig.armR.rotation.x = mix('arm') + sw * 0.75
  rig.elbowL.rotation.x = mix('elbow')
  rig.elbowR.rotation.x = mix('elbow')
}

function interpActor(actor: DirectorActor, t: number): { x: number; y: number; z: number; yaw: number; poseA: DirectorPoseId; poseB: DirectorPoseId; u: number } {
  const keys = [...actor.keys].sort((a, b) => a.t - b.t)
  if (!keys.length) return { x: 0, y: 0, z: 0, yaw: 0, poseA: 'stand', poseB: 'stand', u: 0 }
  if (t <= keys[0].t) return { x: keys[0].x, y: keys[0].y ?? 0, z: keys[0].z, yaw: keys[0].yaw, poseA: keys[0].pose, poseB: keys[0].pose, u: 0 }
  const last = keys[keys.length - 1]
  if (t >= last.t) return { x: last.x, y: last.y ?? 0, z: last.z, yaw: last.yaw, poseA: last.pose, poseB: last.pose, u: 0 }
  for (let i = 0; i < keys.length - 1; i += 1) {
    const a = keys[i]
    const b = keys[i + 1]
    if (t >= a.t && t <= b.t) {
      const rawU = (t - a.t) / Math.max(0.0001, b.t - a.t)
      const u = rawU * rawU * (3 - 2 * rawU)
      // 分段平滑插值：不越过关键帧、不在“静止段”产生 Catmull-Rom 过冲；连续走位靠多放中间关键帧
      const x = lerp(a.x, b.x, u)
      const y = Math.max(0, lerp(a.y ?? 0, b.y ?? 0, u))
      const z = lerp(a.z, b.z, u)
      // 朝向沿最短角度差平滑过渡
      const dyaw = ((((b.yaw - a.yaw) % 360) + 540) % 360) - 180
      return { x, y, z, yaw: a.yaw + dyaw * u, poseA: a.pose, poseB: b.pose, u }
    }
  }
  return { x: last.x, y: last.y ?? 0, z: last.z, yaw: last.yaw, poseA: last.pose, poseB: last.pose, u: 0 }
}

interface TrajSample { t: number; x: number; z: number; y: number }

/**
 * 预计算碰撞安全的运动轨迹（48Hz 时间步进 + 小步扫掠 + 沿墙滑动）：
 * 关键点不是直接从 A 推到 B，而是从上一帧合法位置沿运动方向小步前进；遇到茶几/墙/沙发等
 * 实心道具时只允许沿边滑动，不能穿入，也不会因为最近面翻转而瞬移到道具另一侧。
 */
function simulateTrajectories(plan: DirectorPlan): Map<string, TrajSample[]> {
  const actorR = 0.3
  const solids = plan.props.filter((p) => p.collision !== false && p.pos[1] < 1.8)
  const blockedAt = (x: number, z: number): boolean => {
    for (const p of solids) {
      if (p.shape === 'box') {
        if (Math.abs(x - p.pos[0]) < p.size[0] / 2 + actorR && Math.abs(z - p.pos[2]) < p.size[2] / 2 + actorR) return true
      } else {
        const r = p.size[0] / 2 + actorR
        if (Math.hypot(x - p.pos[0], z - p.pos[2]) < r) return true
      }
    }
    return false
  }
  const dt = 1 / 48
  const duration = Math.max(0.1, plan.duration)
  const steps = Math.max(1, Math.ceil(duration / dt))
  const initial = plan.actors.map((a) => {
    const st = interpActor(a, 0)
    return { id: a.id, x: st.x, z: st.z }
  })
  resolveActorPositions(plan, initial)
  const states = plan.actors.map((actor, i) => ({
    actor,
    x: initial[i]?.x ?? 0,
    z: initial[i]?.z ?? 0,
    samples: [{ t: 0, x: initial[i]?.x ?? 0, z: initial[i]?.z ?? 0, y: interpActor(actor, 0).y }] as TrajSample[]
  }))
  for (let step = 1; step <= steps; step += 1) {
    const t = Math.min(duration, step * dt)
    // 每个角色朝“原始轨迹目标”小步前进；被实心道具挡住时沿 X/Z 边滑动
    for (const s of states) {
      const target = interpActor(s.actor, t)
      const dx = target.x - s.x
      const dz = target.z - s.z
      const dist = Math.hypot(dx, dz)
      const sub = Math.max(1, Math.min(500, Math.ceil(dist / 0.03)))
      const sx = dx / sub
      const sz = dz / sub
      for (let k = 0; k < sub; k += 1) {
        let nx = s.x
        let nz = s.z
        if (!blockedAt(nx + sx, nz)) nx += sx
        if (!blockedAt(nx, nz + sz)) nz += sz
        // 若沿墙滑动也不动，就保持在原合法位置；下一帧继续尝试，不会瞬移穿过
        s.x = nx
        s.z = nz
      }
    }
    // 角色之间保持间距（不会互相重叠；被道具挡住时只推另一方）
    for (let iter = 0; iter < 2; iter += 1) {
      for (let i = 0; i < states.length; i += 1) {
        for (let j = i + 1; j < states.length; j += 1) {
          let dx = states[j].x - states[i].x
          let dz = states[j].z - states[i].z
          let d = Math.hypot(dx, dz)
          const minD = actorR * 2 + 0.03
          if (d < minD) {
            if (d < 0.0001) { dx = 0.01; dz = 0; d = 0.01 }
            const push = (minD - d) / 2
            const nx = (dx / d) * push
            const nz = (dz / d) * push
            const canI = !blockedAt(states[i].x - nx, states[i].z - nz)
            const canJ = !blockedAt(states[j].x + nx, states[j].z + nz)
            if (canI) { states[i].x -= nx; states[i].z -= nz }
            if (canJ) { states[j].x += nx; states[j].z += nz }
          }
        }
      }
    }
    for (const s of states) {
      s.x = Math.max(-30, Math.min(30, s.x))
      s.z = Math.max(-30, Math.min(30, s.z))
      s.samples.push({ t, x: s.x, z: s.z, y: interpActor(s.actor, t).y })
    }
  }
  return new Map(states.map((s) => [s.actor.id, s.samples]))
}

function sampleTrajectory(samples: TrajSample[] | undefined, t: number, fallback: { x: number; z: number; y: number }): { x: number; z: number; y: number } {
  if (!samples || !samples.length) return fallback
  if (t <= samples[0].t) return { x: samples[0].x, z: samples[0].z, y: samples[0].y }
  const last = samples[samples.length - 1]
  if (t >= last.t) return { x: last.x, z: last.z, y: last.y }
  for (let i = 0; i < samples.length - 1; i += 1) {
    const a = samples[i]
    const b = samples[i + 1]
    if (t >= a.t && t <= b.t) {
      const u = (t - a.t) / Math.max(0.0001, b.t - a.t)
      return { x: lerp(a.x, b.x, u), z: lerp(a.z, b.z, u), y: lerp(a.y, b.y, u) }
    }
  }
  return { x: last.x, z: last.z, y: last.y }
}

function interpCamera(plan: DirectorPlan, t: number): DirectorCameraKey {
  const keys = [...plan.camera].sort((a, b) => a.t - b.t)
  if (!keys.length) return { t, pos: [0, 1.5, 4.5], target: [0, 1, 0], fov: 38 }
  if (t <= keys[0].t) return keys[0]
  const last = keys[keys.length - 1]
  if (t >= last.t) return last
  for (let i = 0; i < keys.length - 1; i += 1) {
    const a = keys[i]
    const b = keys[i + 1]
    if (t >= a.t && t <= b.t) {
      const rawU = (t - a.t) / Math.max(0.0001, b.t - a.t)
      const u = rawU * rawU * (3 - 2 * rawU)
      // 相机同样分段缓入缓出：不会在“固定段”漂移，也不会把整段推近压缩到起点附近
      return {
        t,
        pos: [lerp(a.pos[0], b.pos[0], u), lerp(a.pos[1], b.pos[1], u), lerp(a.pos[2], b.pos[2], u)],
        target: [lerp(a.target[0], b.target[0], u), lerp(a.target[1], b.target[1], u), lerp(a.target[2], b.target[2], u)],
        fov: lerp(a.fov, b.fov, u)
      }
    }
  }
  return last
}

function disposeObject(obj: THREE.Object3D): void {
  obj.traverse((o) => {
    const m = o as THREE.Mesh
    if (m.geometry) m.geometry.dispose()
    if (m.material) {
      const mats = Array.isArray(m.material) ? m.material : [m.material]
      mats.forEach((mt) => {
        const spriteMat = mt as THREE.SpriteMaterial
        if (spriteMat.map) spriteMat.map.dispose()
        mt.dispose()
      })
    }
  })
}

/** 道具名称归一化，用于重分析时匹配同一件场景道具（忽略大小写/空格/标点） */
function propKey(name: string): string {
  return String(name || '').toLowerCase().replace(/[\s\-_·,，。.、:：;；()（）\[\]【】"'“”‘’]/g, '')
}

/**
 * 重分析时锁定已有场景布局：保留已有道具的 id / 名称 / 位置 / 尺寸 / 形状 / 碰撞属性，
 * 只接收 AI 明确新增的道具，避免每次 AI 分析后床、沙发、圣诞树等道具位置漂移。
 */
function mergeLockedProps(aiProps: DirectorProp[], existing: DirectorProp[]): DirectorProp[] {
  if (!existing.length) return aiProps
  const out: DirectorProp[] = existing.map((p) => ({ ...p, pos: [...p.pos] as [number, number, number], size: [...p.size] as [number, number, number] }))
  const keys = new Set<string>()
  existing.forEach((p) => { keys.add(`id:${p.id}`); keys.add(`name:${propKey(p.name)}`) })
  for (const p of aiProps) {
    if (keys.has(`id:${p.id}`) || keys.has(`name:${propKey(p.name)}`)) continue
    // 新增的临时道具：只有名称不同才加入，防止模型换个说法重复生成同一件家具
    if (keys.has(`name:${propKey(p.name.replace(/(大|小|旧|新|白色|灰色|木制|的)+/g, ''))}`)) continue
    out.push(p)
    keys.add(`id:${p.id}`)
    keys.add(`name:${propKey(p.name)}`)
  }
  return out
}

/** 只有首尾静止占位帧时，才允许 AI 场景识别更新角色初始站位；用户一旦 K 过帧就完整保留。 */
function isStaticHoldKeys(keys: DirectorActorKey[]): boolean {
  if (!keys.length) return true
  const first = keys[0]
  return keys.every((k) => (
    Math.abs(k.t - first.t) < 0.03
    || (
      Math.abs(k.x - first.x) < 0.01
      && Math.abs(k.z - first.z) < 0.01
      && Math.abs((((k.yaw - first.yaw) % 360) + 540) % 360 - 180) < 1
      && k.pose === first.pose
    )
  ))
}

/**
 * AI 只生成静态场景：道具按锁定合并，相机和已有角色动画不覆盖。
 * 新角色使用 AI 初始站位；仍是默认静止占位的旧角色可更新到 AI 识别位置。
 */
function mergeGeneratedScene(aiPlan: DirectorPlan, current: DirectorPlan): DirectorPlan {
  const matchedCurrentIds = new Set<string>()
  const actors = aiPlan.actors.map((generated) => {
    const generatedNameKey = propKey(generated.name)
    const old = current.actors.find((actor) => (
      actor.id === generated.id
      || (generatedNameKey && propKey(actor.name) === generatedNameKey)
    ))
    if (!old) return generated

    matchedCurrentIds.add(old.id)
    return {
      ...old,
      name: generated.name || old.name,
      model: old.model ?? generated.model,
      color: old.color ?? generated.color,
      keys: isStaticHoldKeys(old.keys) ? generated.keys : old.keys
    }
  })

  for (const old of current.actors) {
    if (!matchedCurrentIds.has(old.id)) actors.push(old)
  }

  return {
    ...aiPlan,
    duration: current.duration,
    aspect: current.aspect,
    actors,
    camera: current.camera.length ? current.camera : aiPlan.camera,
    props: mergeLockedProps(aiPlan.props, current.props),
    environment: current.environment,
    chatHistory: current.chatHistory ?? [],
    updatedAt: Date.now()
  }
}

export default function DirectorStage({
  projectId,
  shotTitle,
  prompt,
  duration,
  aspect,
  referenceImages,
  value,
  onChange,
  onClose,
  onExported
}: {
  projectId: string
  shotTitle: string
  prompt: string
  duration: number
  aspect: string
  /** 对应分镜已添加的参考图（全局 + 本镜），AI 解析时作为视觉参考一并传入 */
  referenceImages?: string[]
  value?: DirectorPlan
  onChange: (plan: DirectorPlan) => void
  onClose: () => void
  onExported?: (path: string) => void
}): JSX.Element {
  const config = useApp((s) => s.config)
  const toast = useApp((s) => s.toast)
  const [plan, setPlan] = useState<DirectorPlan>(() => normalizeDirectorPlan(value ?? createDefaultDirectorPlan(duration, aspect), duration, aspect))
  const planRef = useRef(plan)
  planRef.current = plan
  const [selected, setSelected] = useState<{ kind: 'camera' | 'actor' | 'prop'; id: string }>({ kind: 'camera', id: 'camera_1' })
  const [viewMode, setViewMode] = useState<'director' | 'shot'>('director')
  const viewModeRef = useRef(viewMode)
  viewModeRef.current = viewMode
  const [time, setTime] = useState(0)
  const timeRef = useRef(0)
  const [playing, setPlaying] = useState(false)
  const playingRef = useRef(false)
  const [aiBusy, setAiBusy] = useState(false)
  /** 后处理层残留的硬问题：显示在舞台角落，提示需要人工确认的地方 */
  const [aiWarnings, setAiWarnings] = useState<string[]>([])
  const [exporting, setExporting] = useState(false)
  const [exportProgress, setExportProgress] = useState(0)
  const [exported, setExported] = useState('')
  const [chatOpen, setChatOpen] = useState(true)
  const [chatInput, setChatInput] = useState('')
  const [chatImages, setChatImages] = useState<string[]>([])
  const [chatBusy, setChatBusy] = useState(false)
  const [h3PromptOpen, setH3PromptOpen] = useState(false)
  const [h3PromptCopied, setH3PromptCopied] = useState(false)
  const h3Prompt = useMemo(
    () => buildH3DirectorPrompt({ plan, prompt }),
    [plan, prompt]
  )
  const hostRef = useRef<HTMLDivElement>(null)

  // Three.js 命令式对象放 ref，避免 React 重渲染干扰渲染循环
  const rendererRef = useRef<THREE.WebGLRenderer | null>(null)
  const sceneRef = useRef<THREE.Scene | null>(null)
  const directorCamRef = useRef<THREE.PerspectiveCamera | null>(null)
  const shotCamRef = useRef<THREE.PerspectiveCamera | null>(null)
  const controlsRef = useRef<OrbitControls | null>(null)
  const actorRigsRef = useRef<Map<string, Rig>>(new Map())
  const propGroupRef = useRef<THREE.Group | null>(null)
  const pathsGroupRef = useRef<THREE.Group | null>(null)
  const cameraHelperRef = useRef<THREE.Group | null>(null)
  const groundRef = useRef<THREE.Mesh | null>(null)
  const trajectoriesRef = useRef<Map<string, TrajSample[]>>(new Map())
  const exportingRef = useRef(false)
  const exportStartRef = useRef(0)
  const exportStoppingRef = useRef(false)
  const recorderRef = useRef<MediaRecorder | null>(null)
  const prevSizeRef = useRef<{ w: number; h: number; dpr: number } | null>(null)

  // 初始化 3D 场景
  useEffect(() => {
    const host = hostRef.current
    if (!host) return
    const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false, preserveDrawingBuffer: true })
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2))
    renderer.setClearColor(0x070b11, 1)
    renderer.domElement.style.width = '100%'
    renderer.domElement.style.height = '100%'
    renderer.domElement.style.display = 'block'
    host.appendChild(renderer.domElement)
    rendererRef.current = renderer
    const scene = new THREE.Scene()
    scene.background = new THREE.Color(0x070b11)
    scene.fog = new THREE.Fog(0x070b11, 16, 36)
    sceneRef.current = scene
    const directorCam = new THREE.PerspectiveCamera(42, 16 / 9, 0.05, 200)
    directorCam.position.set(3.4, 2.3, 5.6)
    directorCam.lookAt(0, 1, 0)
    directorCamRef.current = directorCam
    const shotCam = new THREE.PerspectiveCamera(38, 9 / 16, 0.05, 200)
    shotCam.position.set(0, 1.5, 4.6)
    shotCam.lookAt(0, 1, 0)
    shotCamRef.current = shotCam
    const controls = new OrbitControls(directorCam, renderer.domElement)
    controls.target.set(0, 1, 0)
    controls.enableDamping = true
    controls.dampingFactor = 0.08
    controls.minDistance = 1.2
    controls.maxDistance = 24
    controls.maxPolarAngle = Math.PI * 0.495
    controls.update()
    controlsRef.current = controls
    // 地面 + 网格（对照 LibTV 预览区域：深色舞台、细网格、白模人偶）
    const ground = new THREE.Mesh(
      new THREE.CircleGeometry(26, 64),
      new THREE.MeshStandardMaterial({ color: 0x0c141c, roughness: 0.95, metalness: 0.0, transparent: true, opacity: 0.4 })
    )
    ground.rotation.x = -Math.PI / 2
    ground.position.y = -0.012
    scene.add(ground)
    groundRef.current = ground
    const grid = new THREE.GridHelper(44, 44, 0x255363, 0x142a33)
    grid.position.y = 0.001
    grid.userData.cleanHide = true
    scene.add(grid)
    // 坐标轴小标记
    const axes = new THREE.AxesHelper(0.55)
    axes.position.set(0, 0.01, 0)
    axes.userData.cleanHide = true
    ;(axes.material as THREE.Material).opacity = 0.75
    ;(axes.material as THREE.Material).transparent = true
    scene.add(axes)
    scene.add(new THREE.HemisphereLight(0xffffff, 0x263747, 1.25))
    const key = new THREE.DirectionalLight(0xffffff, 2.1)
    key.position.set(4, 8, 6)
    scene.add(key)
    const rim = new THREE.DirectionalLight(0x7fb7ff, 0.75)
    rim.position.set(-5, 4, -6)
    scene.add(rim)
    const propGroup = new THREE.Group()
    scene.add(propGroup)
    propGroupRef.current = propGroup
    const pathsGroup = new THREE.Group()
    pathsGroup.userData.cleanHide = true
    scene.add(pathsGroup)
    pathsGroupRef.current = pathsGroup
    // 导演视角可见的机位示意体 + 头顶「机位1」标签（机位视角/导出时隐藏）
    const camHelper = new THREE.Group()
    camHelper.userData.cleanHide = true
    const camBody = new THREE.Mesh(new THREE.BoxGeometry(0.26, 0.2, 0.34), new THREE.MeshStandardMaterial({ color: 0x8b6cff, roughness: 0.5, metalness: 0.1 }))
    camHelper.add(camBody)
    const camLens = new THREE.Mesh(new THREE.ConeGeometry(0.1, 0.24, 12), new THREE.MeshStandardMaterial({ color: 0xdfe7f0, roughness: 0.5 }))
    camLens.rotation.x = -Math.PI / 2
    camLens.position.set(0, 0, -0.25)
    camHelper.add(camLens)
    const camLabel = makeLabelSprite('机位1', '#c9b8ff')
    camLabel.position.set(0, 0.45, 0)
    camHelper.add(camLabel)
    scene.add(camHelper)
    cameraHelperRef.current = camHelper

    const resize = (): void => {
      const w = Math.max(1, host.clientWidth)
      const h = Math.max(1, host.clientHeight)
      if (exportingRef.current) return
      renderer.setSize(w, h, false)
      directorCam.aspect = w / h
      directorCam.updateProjectionMatrix()
    }
    resize()
    const ro = new ResizeObserver(resize)
    ro.observe(host)

    // rAF 循环：渲染、播放、导出
    let raf = 0
    let last = performance.now()
    let lastUi = 0
    const loop = (now: number): void => {
      raf = requestAnimationFrame(loop)
      const dt = Math.min(0.1, (now - last) / 1000)
      last = now
      const p = planRef.current
      if (exportingRef.current) {
        const elapsed = (now - exportStartRef.current) / 1000
        const t = Math.min(p.duration, elapsed)
        timeRef.current = t
        if (now - lastUi > 80) {
          lastUi = now
          setTime(t)
          setExportProgress(Math.min(1, t / Math.max(0.01, p.duration)))
        }
        if (elapsed >= p.duration + 0.06 && !exportStoppingRef.current && recorderRef.current?.state === 'recording') {
          exportStoppingRef.current = true
          try { recorderRef.current.stop() } catch { /* ignore */ }
        }
      } else if (playingRef.current) {
        let t = timeRef.current + dt
        if (t >= p.duration) {
          t = p.duration
          playingRef.current = false
          setPlaying(false)
        }
        timeRef.current = t
        if (now - lastUi > 70) {
          lastUi = now
          setTime(t)
        }
      }
      const t = timeRef.current
      // 人物使用预计算好的碰撞安全轨迹（48Hz 扫掠 + 沿墙滑动），不会再穿过茶几/墙/沙发或瞬移穿模
      for (const actor of p.actors) {
        const rig = actorRigsRef.current.get(actor.id)
        if (!rig) continue
        const st = interpActor(actor, t)
        const solved = sampleTrajectory(trajectoriesRef.current.get(actor.id), t, { x: st.x, z: st.z, y: st.y })
        const before = sampleTrajectory(trajectoriesRef.current.get(actor.id), Math.max(0, t - 0.05), { x: st.x, z: st.z, y: st.y })
        const moveSpeed = t > 0.001 ? Math.hypot(solved.x - before.x, solved.z - before.z) / 0.05 : 0
        rig.root.position.set(solved.x, solved.y, solved.z)
        let yaw = st.yaw
        if (moveSpeed > 0.35) {
          const tangent = (Math.atan2(solved.x - before.x, solved.z - before.z) * 180) / Math.PI
          const currentYaw = rig.root.rotation.y / R
          const delta = ((((tangent - currentYaw) % 360) + 540) % 360) - 180
          yaw = currentYaw + delta * 0.28
        }
        rig.root.rotation.y = deg(yaw)
        applyActorPose(rig, st.poseA, st.poseB, st.u, t, moveSpeed)
      }
      const ck = interpCamera(p, t)
      const sc = shotCamRef.current
      if (sc) {
        sc.position.set(ck.pos[0], ck.pos[1], ck.pos[2])
        sc.lookAt(ck.target[0], ck.target[1], ck.target[2])
        sc.fov = ck.fov
        sc.updateProjectionMatrix()
      }
      // 3D 场景环境：天空颜色、全景球、地面透明度/高度、标签开关
      const env = p.environment
      if (scene.background instanceof THREE.Color) scene.background.set(env.skyColor || '#060608')
      if (groundRef.current) {
        groundRef.current.position.y = -0.012 + (env.groundHeight || 0)
        const gm = groundRef.current.material as THREE.MeshStandardMaterial
        gm.opacity = env.groundOpacity ?? 0.4
      }
      const showLabels = env.showLabels !== false
      actorRigsRef.current.forEach((rig) => { rig.label.visible = showLabels })
      propGroupRef.current?.traverse((o) => { if ((o as THREE.Sprite).isSprite) o.visible = showLabels })
      const ch = cameraHelperRef.current
      if (ch && sc) {
        ch.position.copy(sc.position)
        ch.quaternion.copy(sc.quaternion)
      }
      if (pathsGroupRef.current) pathsGroupRef.current.visible = viewModeRef.current === 'director' && !exportingRef.current
      if (ch) ch.visible = viewModeRef.current === 'director' && !exportingRef.current
      // 机位视角是成片预览：名牌使用屏幕固定尺寸且关闭深度测试，近距离会挡住角色和道具。
      // 仅在导演编辑视角显示；导出时另有一层强制隐藏与恢复。
      scene.traverse((o) => {
        if (o.userData?.isLabel) o.visible = viewModeRef.current === 'director' && !exportingRef.current
      })
      if (viewModeRef.current === 'director' && !exportingRef.current) {
        controls.enabled = true
        controls.update()
        renderer.setScissorTest(false)
        renderer.setViewport(0, 0, host.clientWidth, host.clientHeight)
        renderer.render(scene, directorCam)
      } else if (sc) {
        controls.enabled = false
        const w = renderer.domElement.width
        const h = renderer.domElement.height
        const m = /^(\d+(?:\.\d+)?):(\d+(?:\.\d+)?)$/.exec(p.aspect || '')
        const ar = m && Number(m[1]) > 0 && Number(m[2]) > 0 ? Number(m[1]) / Number(m[2]) : 9 / 16
        renderer.setScissorTest(false)
        renderer.setViewport(0, 0, w, h)
        renderer.setClearColor(0x05080d, 1)
        renderer.clear()
        if (exportingRef.current) {
          // 导出时画布就是目标画幅，全画幅渲染
          sc.aspect = ar
          sc.updateProjectionMatrix()
          renderer.setViewport(0, 0, w, h)
          renderer.render(scene, sc)
        } else {
          // 机位视角：在舞台中按分镜画幅等比居中，不裁剪
          let vw = w
          let vh = Math.round(w / ar)
          if (vh > h) {
            vh = h
            vw = Math.round(h * ar)
          }
          const vx = Math.round((w - vw) / 2)
          const vy = Math.round((h - vh) / 2)
          renderer.setViewport(vx, vy, vw, vh)
          renderer.setScissor(vx, vy, vw, vh)
          renderer.setScissorTest(true)
          sc.aspect = ar
          sc.updateProjectionMatrix()
          renderer.render(scene, sc)
          renderer.setScissorTest(false)
        }
      }
    }
    raf = requestAnimationFrame(loop)
    return () => {
      cancelAnimationFrame(raf)
      ro.disconnect()
      controls.dispose()
      actorRigsRef.current.forEach((rig) => { scene.remove(rig.root); disposeObject(rig.root) })
      actorRigsRef.current.clear()
      if (propGroupRef.current) { scene.remove(propGroupRef.current); disposeObject(propGroupRef.current); propGroupRef.current = null }
      disposeObject(scene)
      renderer.dispose()
      renderer.domElement.remove()
      rendererRef.current = null
      sceneRef.current = null
      directorCamRef.current = null
      shotCamRef.current = null
      controlsRef.current = null
    }
  }, [])

  // 同步演员 rig
  const actorSig = plan.actors.map((a) => `${a.id}:${a.name}:${a.color ?? ''}`).join('|')
  useEffect(() => {
    const scene = sceneRef.current
    if (!scene) return
    const map = actorRigsRef.current
    const ids = new Set(planRef.current.actors.map((a) => a.id))
    for (const [id, rig] of Array.from(map.entries())) {
      if (!ids.has(id)) {
        scene.remove(rig.root)
        disposeObject(rig.root)
        map.delete(id)
      }
    }
    planRef.current.actors.forEach((actor, index) => {
      if (map.has(actor.id)) return
      const rig = buildActorGeometry(actorColor(actor, index), actor.name)
      rig.root.name = actor.name
      map.set(actor.id, rig)
      scene.add(rig.root)
    })
  }, [actorSig])

  // 同步道具（白色/浅灰几何体占位）
  const propSig = JSON.stringify(plan.props)
  useEffect(() => {
    const group = propGroupRef.current
    if (!group) return
    for (const child of [...group.children]) {
      group.remove(child)
      disposeObject(child)
    }
    for (const prop of planRef.current.props) {
      // 按 model 类型用多个基础几何体拼凑示意形态（桌子/沙发/树/鱼/车/船/珊瑚等），不再只有单个盒子
      const obj = buildSubjectGeometry(prop.model || prop.shape, prop.color || '#cfd6dd', prop.size[0], prop.size[1], prop.size[2])
      obj.position.set(prop.pos[0], prop.pos[1], prop.pos[2])
      group.add(obj)
      // 所有道具头顶文字标识（墙体 / 沙发 / 桌子 / 道具名）
      const propLabel = makeLabelSprite(prop.name, prop.collision === false ? '#7f93a6' : '#b9c8d8')
      propLabel.position.set(prop.pos[0], prop.pos[1] + prop.size[1] + 0.16, prop.pos[2])
      group.add(propLabel)
    }
  }, [propSig])

  // 碰撞安全轨迹预计算：关键帧/道具改动后重新模拟；播放、拖动、导出都用同一份轨迹
  const trajectorySig = JSON.stringify({ d: plan.duration, actors: plan.actors.map((a) => ({ id: a.id, keys: a.keys })), props: plan.props.map((p) => ({ pos: p.pos, size: p.size, shape: p.shape, collision: p.collision })) })
  useEffect(() => {
    trajectoriesRef.current = simulateTrajectories(planRef.current)
  }, [trajectorySig])

  // 运动轨迹可视化：显示的是经过碰撞求解后的真实运动路线，关键帧圆点也取实际可达位置（仅导演视角显示，不进预演视频）
  useEffect(() => {
    const group = pathsGroupRef.current
    if (!group) return
    for (const child of [...group.children]) {
      group.remove(child)
      disposeObject(child)
    }
    const d = planRef.current.duration
    planRef.current.actors.forEach((actor, index) => {
      const color = actorColor(actor, index)
      const samples = trajectoriesRef.current.get(actor.id) ?? []
      const pts: THREE.Vector3[] = []
      const stride = Math.max(1, Math.floor(samples.length / 160))
      for (let i = 0; i < samples.length; i += stride) {
        const s = samples[i]
        pts.push(new THREE.Vector3(s.x, s.y + 0.06, s.z))
      }
      if (samples.length > 1) {
        const lastS = samples[samples.length - 1]
        pts.push(new THREE.Vector3(lastS.x, lastS.y + 0.06, lastS.z))
      }
      if (pts.length >= 2) {
        const geo = new THREE.BufferGeometry().setFromPoints(pts)
        const line = new THREE.Line(geo, new THREE.LineBasicMaterial({ color, transparent: true, opacity: 0.9, depthTest: false }))
        line.renderOrder = 20
        group.add(line)
      }
      for (const k of actor.keys) {
        const pos = sampleTrajectory(samples, k.t, { x: k.x, z: k.z, y: k.y ?? 0 })
        const dot = new THREE.Mesh(new THREE.SphereGeometry(0.055, 10, 8), new THREE.MeshBasicMaterial({ color, depthTest: false, transparent: true, opacity: 0.95 }))
        dot.position.set(pos.x, pos.y + 0.1, pos.z)
        dot.renderOrder = 21
        group.add(dot)
      }
    })
  }, [trajectorySig])

  // 方案变化同步给父级（分镜工程保存）
  useEffect(() => {
    onChange(plan)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [plan])

  // 切换视角
  useEffect(() => {
    if (viewMode === 'shot') {
      if (controlsRef.current) controlsRef.current.enabled = false
    } else if (controlsRef.current) {
      controlsRef.current.enabled = true
    }
  }, [viewMode])

  const setCurrentTime = useCallback((v: number): void => {
    const t = Math.max(0, Math.min(planRef.current.duration, v))
    timeRef.current = t
    setTime(t)
  }, [])

  const updatePlan = (fn: (p: DirectorPlan) => DirectorPlan): void => setPlan((prev) => ({ ...fn(prev), updatedAt: Date.now() }))

  const selectedActor = selected.kind === 'actor' ? plan.actors.find((a) => a.id === selected.id) : undefined
  const selectedProp = selected.kind === 'prop' ? plan.props.find((p) => p.id === selected.id) : undefined
  /** 提示词缺站位/走位/入画依据的地方，解析前先亮出来，避免 AI 只能猜 */
  // 旧的提示词缺项正则预检已移除：是否可解析由新 AI 分析模块和实际几何体检反馈。
  const staging: string[] = []
  // 几何体检：随关键帧编辑实时重算（纯数学采样，9s 方案约 90 个采样点，开销可忽略）
  const probeIssues = useMemo<DirectorIssue[]>(() => probeDirectorPlan(plan), [plan])
  const seekToIssue = useCallback((t: number) => {
    playingRef.current = false
    setPlaying(false)
    setCurrentTime(Math.max(0, Math.min(planRef.current.duration, t)))
    if (viewModeRef.current !== 'shot') {
      setViewMode('shot')
      viewModeRef.current = 'shot'
    }
  }, [])
  const cameraNow = interpCamera(plan, time)
  /** 景别：按当前视角与注视距离估算画面高度（1.7m 人物占满画面≈全景） */
  const shotSizeLabel = ((): string => {
    const d = Math.hypot(cameraNow.pos[0] - cameraNow.target[0], cameraNow.pos[1] - cameraNow.target[1], cameraNow.pos[2] - cameraNow.target[2])
    const frameH = 2 * d * Math.tan((cameraNow.fov / 2) * R)
    if (frameH < 0.8) return '特写'
    if (frameH < 1.4) return '近景'
    if (frameH < 2.4) return '中景'
    if (frameH < 4.5) return '全景'
    return '远景'
  })()

  const upsertActorKey = (actorId: string, t: number, patch: Partial<DirectorActorKey>): void => {
    updatePlan((p) => ({
      ...p,
      actors: p.actors.map((a) => {
        if (a.id !== actorId) return a
        const cur = interpActor(a, t)
        const existing = a.keys.find((k) => Math.abs(k.t - t) < 0.035)
        if (existing) {
          return { ...a, keys: a.keys.map((k) => (k === existing ? { ...k, ...patch } : k)).sort((x, y) => x.t - y.t) }
        }
        const base: DirectorActorKey = { t, x: cur.x, y: cur.y, z: cur.z, yaw: cur.yaw, pose: cur.u < 0.5 ? cur.poseA : cur.poseB }
        return { ...a, keys: [...a.keys, { ...base, ...patch }].sort((x, y) => x.t - y.t) }
      })
    }))
  }
  const removeActorKey = (actorId: string, t: number): void => {
    updatePlan((p) => ({
      ...p,
      actors: p.actors.map((a) => (a.id === actorId ? { ...a, keys: a.keys.length > 1 ? a.keys.filter((k) => Math.abs(k.t - t) >= 0.035) : a.keys } : a))
    }))
  }
  const upsertCameraKey = (t: number, patch: Partial<DirectorCameraKey>): void => {
    updatePlan((p) => {
      const cur = interpCamera(p, t)
      const existing = p.camera.find((k) => Math.abs(k.t - t) < 0.035)
      if (existing) {
        return { ...p, camera: p.camera.map((k) => (k === existing ? { ...k, ...patch } : k)).sort((x, y) => x.t - y.t) }
      }
      return { ...p, camera: [...p.camera, { ...cur, ...patch, t }].sort((x, y) => x.t - y.t) }
    })
  }
  const removeCameraKey = (t: number): void => {
    updatePlan((p) => ({ ...p, camera: p.camera.length > 2 ? p.camera.filter((k) => Math.abs(k.t - t) >= 0.035) : p.camera }))
  }
  const autoFrameCamera = (actorId?: string): void => {
    updatePlan((p) => {
      const motionPlan = actorId ? p : withMotionSamples(p, solveMotionTrajectories(p))
      return { ...p, camera: frameCameraKeys(motionPlan, actorId ? { actorId } : {}) }
    })
    toast(actorId ? '已按当前角色重算全部机位距离' : '已按碰撞后实际站位重算全部机位取景', 'ok')
  }
  const autoFrameCameraRange = (start: number, end?: number): void => {
    const s = Math.max(0, start - 0.15)
    const e = Math.min(planRef.current.duration, Math.max(start + 0.4, end ?? start + 1.2))
    const ensureTimes = [s, e]
    if (e - s > 2.5) ensureTimes.push((s + e) / 2)
    updatePlan((p) => {
      const motionPlan = withMotionSamples(p, solveMotionTrajectories(p))
      return {
        ...p,
        camera: frameCameraKeys(motionPlan, { ranges: [[s, e]], ensureTimes })
      }
    })
    toast(`已局部修正 ${s.toFixed(1)}–${e.toFixed(1)}s 取景`, 'ok')
  }
  const currentActorExact = selectedActor ? selectedActor.keys.find((k) => Math.abs(k.t - time) < 0.035) : undefined
  const currentCameraExact = plan.camera.find((k) => Math.abs(k.t - time) < 0.035)

  const addActor = (): void => {
    const idx = plan.actors.length + 1
    const id = `actor_${Date.now().toString(36)}`
    const a: DirectorActor = { id, name: `角色${String.fromCharCode(64 + Math.min(26, idx))}`, keys: [{ t: 0, x: idx * 0.8 - 1.2, z: 0, yaw: 0, pose: 'stand' }, { t: plan.duration, x: idx * 0.8 - 1.2, z: 0, yaw: 0, pose: 'stand' }] }
    updatePlan((p) => ({ ...p, actors: [...p.actors, a] }))
    setSelected({ kind: 'actor', id })
  }
  const addProp = (): void => {
    const idx = plan.props.length + 1
    const id = `prop_${Date.now().toString(36)}`
    const prop: DirectorProp = { id, name: `道具${idx}`, shape: 'box', pos: [idx * 0.8 - 1.2, 0, 0.4], size: [0.6, 0.6, 0.6] }
    updatePlan((p) => ({ ...p, props: [...p.props, prop] }))
    setSelected({ kind: 'prop', id })
  }
  const reloadFromShot = (): void => {
    const next = normalizeDirectorPlan(createDefaultDirectorPlan(duration, aspect), duration, aspect)
    setPlan({ ...next, updatedAt: Date.now() })
    setCurrentTime(0)
    setPlaying(false)
    playingRef.current = false
    toast('已重新载入当前分镜的时长、画幅与提示词作为白模预演基准', 'ok')
  }

  const pickChatImages = (): void => {
    void (async () => {
      const files = await window.api.system.openFile({ multi: true, filters: [{ name: '参考图片', extensions: ['png', 'jpg', 'jpeg', 'webp', 'bmp'] }] })
      if (files.length) setChatImages((prev) => Array.from(new Set([...prev, ...files])).slice(0, 6))
    })()
  }

  /** AI 对话：用自然语言生成/修改静态白模场景、道具和角色初始站位；已有 K 帧保留 */
  const sendChat = async (overrideText?: string): Promise<void> => {
    const text = (overrideText ?? chatInput).trim()
    if (!text || chatBusy) return
    if (!llmReady(config)) {
      toast(llmMissingHint(), 'warn')
      return
    }
    setChatBusy(true)
    try {
      const prev = planRef.current
      const cleanPrompt = prompt.replace(/\{\{\s*(<(?:Picture|Audio|Video)\s+\d+>)\}/g, '$1').trim()
      const sceneData = {
        duration: prev.duration,
        aspect: prev.aspect,
        actors: prev.actors.map((actor) => ({ ...actor, keys: actor.keys.slice(0, 1) })),
        props: prev.props,
        summary: prev.summary
      }
      const images = chatImages.length ? chatImages : (referenceImages ?? []).slice(0, 9)
      const system = `${buildDirectorSystemPrompt()}

你现在处于「AI 场景对话搭建」模式：根据用户的最新一句话，生成或修改当前 3D 白模场景，并返回**完整的最新静态场景 JSON**（必须包含 actors、props、summary；不要生成走位或运镜关键帧序列）。
- 用户没有要求改动的角色、道具请原样保留（id/名称/初始位置一致），不要借机重排场景或删除已有内容。
- 如果用户要求“搭建场景/生成场景/识图导入”，根据描述与附带参考图创建固定道具和角色初始站位；道具必须按上方规则填 model 形态字段（沙发/桌/茶几/树/鱼/珊瑚/车/船等），不要把所有物体都建成方块。
- 如果用户要求“加/移动/删除某个道具或角色初始位置”，只改相关静态内容；已有动画关键帧由应用保留，不在 JSON 中重写。
- 人物仍是等高几何白模，只表达初始站位、朝向和坐/蹲等静态体态；走位、转身过程和镜头运动由用户手动 K 帧。
- 只输出 JSON 对象本身，不要解释、不要 Markdown。`
      const user = [
        `当前画幅 ${prev.aspect}，分镜时长 ${prev.duration}s；分镜参考提示词：`,
        cleanPrompt || '（无）',
        '',
        '当前 3D 导演台方案（未要求改动的部分必须保持一致）：',
        JSON.stringify(sceneData),
        '',
        chatImages.length ? `附带 ${chatImages.length} 张用户上传的场景参考图，请先识别图片中的物体、家具与空间关系再搭建白模。` : '',
        '用户对导演台的最新指令：',
        text
      ].join('\n')
      const resp = await callLlm({
        system,
        user,
        json: true,
        ...(images.length ? { images } : {}),
        temperature: 0.25,
        maxTokens: 4000
      })
      let rawText = String(resp.text || '').trim().replace(/^```[a-zA-Z]*\s*\n?/, '').replace(/\n?```$/, '').trim()
      const first = rawText.indexOf('{')
      const last = rawText.lastIndexOf('}')
      if (first < 0 || last <= first) throw new Error('AI 没有返回 JSON 场景方案')
      const parsed = JSON.parse(rawText.slice(first, last + 1)) as Record<string, unknown>
      const normalized = normalizeDirectorPlan(parsed, prev.duration, prev.aspect)
      const mergedScene = mergeGeneratedScene(normalized, prev)
      const nextPlan: DirectorPlan = {
        ...mergedScene,
        chatHistory: [...(prev.chatHistory ?? []), { role: 'user', content: text }, { role: 'assistant', content: `已更新静态白模场景：${normalized.summary || '场景已调整'}` }]
      }
      setPlan(nextPlan)
      if (!nextPlan.actors.some((a) => a.id === selected.id)) setSelected({ kind: 'camera', id: 'camera_1' })
      setChatInput('')
      setChatImages([])
      toast('AI 已更新白模场景；已有走位和运镜 K 帧已保留', 'ok')
    } catch (e) {
      const errText = e instanceof Error ? e.message : String(e)
      setPlan((p) => ({ ...p, chatHistory: [...(p.chatHistory ?? []), { role: 'user', content: text }, { role: 'assistant', content: `场景更新失败：${errText}` }] }))
      toast(`AI 对话失败：${errText}`, 'error')
    } finally {
      setChatBusy(false)
    }
  }

  const analyzeWithAI = async (): Promise<void> => {
    if (!llmReady(config)) {
      toast(llmMissingHint(), 'warn')
      return
    }
    const cleanPrompt = prompt.replace(/\{\{\s*(<(?:Picture|Audio|Video)\s+\d+>)\s*\}\}/g, '$1').trim()
    if (!cleanPrompt) {
      toast('当前分镜提示词为空，先填写提示词再生成白模场景', 'warn')
      return
    }

    setAiBusy(true)
    try {
      const current = planRef.current
      const refCount = referenceImages?.length ?? 0
      const existingPropsJson = current.props.length
        ? JSON.stringify(current.props.map((p) => ({
            id: p.id,
            name: p.name,
            model: p.model,
            shape: p.shape,
            pos: p.pos,
            size: p.size,
            collision: p.collision !== false
          })))
        : undefined

      const user = buildDirectorUserPrompt({
        shotTitle,
        prompt: cleanPrompt,
        duration: current.duration,
        aspect: current.aspect,
        referenceCount: refCount,
        existingPropsJson
      })

      const resp = await callLlm({
        system: buildDirectorSystemPrompt(),
        user,
        json: true,
        ...(refCount ? { images: referenceImages!.slice(0, 9) } : {}),
        temperature: 0.12,
        maxTokens: 5000
      })

      const normalized = normalizeDirectorPlan(extractJsonObject(String(resp.text || '')), current.duration, current.aspect)
      const next = mergeGeneratedScene(
        {
          ...normalized,
          environment: current.environment,
          chatHistory: current.chatHistory ?? []
        },
        current
      )

      setPlan(next)
      setCurrentTime(0)
      setSelected({ kind: 'actor', id: next.actors[0]?.id || '' })
      setViewMode('shot')
      setAiWarnings([])

      const preservedFrames = next.actors.reduce((sum, actor) => sum + Math.max(0, actor.keys.length - 2), 0)
      toast(
        preservedFrames
          ? `已更新白模场景：${next.props.length} 个道具 / ${next.actors.length} 个角色；已有 K 帧已保留，运镜请继续手动编辑`
          : `已生成静态白模场景：${next.props.length} 个道具 / ${next.actors.length} 个角色；走位和运镜请手动 K 帧`,
        'ok'
      )
    } catch (e) {
      setAiWarnings([e instanceof Error ? e.message : String(e)])
      toast(`AI 场景生成失败：${e instanceof Error ? e.message : String(e)}`, 'error')
    } finally {
      setAiBusy(false)
    }
  }

  const exportVideo = async (): Promise<void> => {
    const renderer = rendererRef.current
    const canvas = renderer?.domElement
    if (!renderer || !canvas || exportingRef.current) return
    if (typeof MediaRecorder === 'undefined' || typeof canvas.captureStream !== 'function') {
      toast('当前环境不支持画布录制（MediaRecorder / captureStream）', 'error')
      return
    }
    const mimeCandidates = ['video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm']
    const mime = mimeCandidates.find((t) => MediaRecorder.isTypeSupported(t)) || ''
    if (!mime) {
      toast('当前环境没有可用的 WebM 录制编码器', 'error')
      return
    }
    const out = directorOutputSize(planRef.current.aspect)
    if (!window.api?.director?.exportPreviz) {
      toast('导出接口未加载：请完全重启画布以加载新的主进程', 'error')
      return
    }
    // 导出前切到机位视角与目标分辨率（导出完成后恢复舞台尺寸）
    playingRef.current = false
    setPlaying(false)
    setViewMode('shot')
    viewModeRef.current = 'shot'
    const prevSize = renderer.getSize(new THREE.Vector2())
    prevSizeRef.current = { w: prevSize.x, h: prevSize.y, dpr: renderer.getPixelRatio() }
    renderer.setPixelRatio(1)
    renderer.setSize(out.w, out.h, false)
    exportingRef.current = true
    exportStoppingRef.current = false
    exportStartRef.current = performance.now()
    timeRef.current = 0
    setTime(0)
    setExporting(true)
    setExportProgress(0)
    setExported('')
    // 导出纯净预演画面：不能带轨迹线/坐标网格/相机 helper/名字标签；
    // 同时把彩色人偶/道具统一成中性灰陶土，避免白模颜色渗进成片（实测蓝模→蓝面罩）。
    const hiddenForExport: Array<[THREE.Object3D, boolean]> = []
    const materialRestore: Array<[THREE.Mesh, THREE.Material | THREE.Material[]]> = []
    const clayMaterial = new THREE.MeshStandardMaterial({ color: 0x9aa4b0, roughness: 0.92, metalness: 0 })
    sceneRef.current?.traverse((o) => {
      const anyO = o as THREE.Object3D & { isMesh?: boolean }
      if (o.userData?.cleanHide || o.userData?.isLabel) {
        hiddenForExport.push([o, o.visible])
        o.visible = false
      } else if (anyO.isMesh && (o as THREE.Mesh).material) {
        const mesh = o as THREE.Mesh
        materialRestore.push([mesh, mesh.material])
        mesh.material = clayMaterial
      }
    })
    const restoreExportHide = (): void => {
      for (const [o, v] of hiddenForExport) o.visible = v
      for (const [m, mat] of materialRestore) m.material = mat
      clayMaterial.dispose()
      hiddenForExport.length = 0
      materialRestore.length = 0
    }
    const stream = canvas.captureStream(24)
    const recorder = new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: 8_000_000 })
    recorderRef.current = recorder
    const chunks: Blob[] = []
    recorder.ondataavailable = (ev) => { if (ev.data && ev.data.size) chunks.push(ev.data) }
    recorder.onerror = (): void => {
      exportingRef.current = false
      setExporting(false)
      restoreExportHide()
      toast('录制白模预演失败', 'error')
    }
    recorder.onstop = (): void => {
      exportingRef.current = false
      restoreExportHide()
      const ps = prevSizeRef.current
      if (ps) {
        renderer.setPixelRatio(ps.dpr)
        renderer.setSize(ps.w, ps.h, false)
      }
      try { stream.getTracks().forEach((t) => t.stop()) } catch { /* ignore */ }
      recorderRef.current = null
      void (async () => {
        try {
          const blob = new Blob(chunks, { type: mime })
          const dataUrl = await new Promise<string>((resolve, reject) => {
            const fr = new FileReader()
            fr.onload = () => resolve(String(fr.result || ''))
            fr.onerror = () => reject(fr.error || new Error('读取录制结果失败'))
            fr.readAsDataURL(blob)
          })
          const base64 = dataUrl.slice(dataUrl.indexOf(',') + 1)
          const safeName = shotTitle.replace(/[\\/:*?"<>|\s]+/g, '_').slice(0, 24) || 'shot'
          const res = await window.api.director.exportPreviz({ projectId, fileName: `previs_${safeName}_${Date.now()}.mp4`, webmBase64: base64 })
          if (!res.ok || !res.path) throw new Error(res.error || 'MP4 转码失败')
          setExported(res.path)
          setExportProgress(1)
          setExporting(false)
          onExported?.(res.path)
          toast(`白模预演已导出并存入素材库：${res.path}`, 'ok')
        } catch (e) {
          setExporting(false)
          toast(`预演导出失败：${e instanceof Error ? e.message : String(e)}`, 'error')
        }
      })()
    }
    recorder.start(100)
    toast('开始渲染白模预演（按分镜时长实时录制，完成后自动转码 MP4）', 'info')
  }

  const keyList = (t: number): string => `${t.toFixed(2)}s`
  const poseLabel = (id: string): string => DIRECTOR_POSES.find((p) => p.id === id)?.label || id

  return (
    <div className="fixed inset-0 z-[190] flex flex-col overflow-hidden bg-[#070a0f] text-white">
      {/* 顶部栏 */}
      <header className="flex h-12 shrink-0 items-center gap-2 border-b border-white/[0.08] bg-[#0d1119] px-3">
        <button onClick={onClose} className="flex h-8 items-center gap-1.5 rounded-lg px-2 text-[12px] text-white/55 hover:bg-white/[0.07] hover:text-white" title="返回分镜工作台">
          <Icon name="chevron" size={13} className="rotate-180" /> 返回分镜
        </button>
        <span className="ml-1 flex h-7 w-7 items-center justify-center rounded-lg bg-gradient-to-br from-[#7c5cff] to-[#35e6c2] text-black"><Icon name="compass" size={15} /></span>
        <div className="min-w-0">
          <div className="text-[13px] font-medium text-white/90">3D 导演台</div>
          <div className="truncate text-[9.5px] text-white/30">{shotTitle} · {plan.duration}s · {plan.aspect} · 24fps</div>
        </div>
        <div className="mx-auto flex items-center gap-1 rounded-xl border border-white/10 bg-black/35 p-1">
          <button onClick={() => setViewMode('director')} className={`rounded-lg px-3 py-1 text-[11.5px] ${viewMode === 'director' ? 'bg-white/15 text-white' : 'text-white/40 hover:text-white/75'}`} title="自由环绕观察白模舞台">导演视角</button>
          <button onClick={() => setViewMode('shot')} className={`rounded-lg px-3 py-1 text-[11.5px] ${viewMode === 'shot' ? 'bg-[#35e6c2]/20 text-[#a6f4e2]' : 'text-white/40 hover:text-white/75'}`} title="从分镜机位看最终白模画面">机位视角</button>
        </div>
        <div className="flex items-center gap-1.5">
          <button onClick={reloadFromShot} className="flex h-8 items-center gap-1.5 rounded-lg border border-white/10 bg-white/[0.04] px-2.5 text-[11.5px] text-white/65 hover:bg-white/[0.08] hover:text-white" title="一键把当前分镜的提示词、时长、画幅载入为白模预演基准（会重置舞台方案）">
            <Icon name="refresh" size={12} /> 载入分镜参考
          </button>
          <button onClick={() => setChatOpen((v) => !v)} className={`flex h-8 items-center gap-1.5 rounded-lg border px-2.5 text-[11.5px] transition-colors ${chatOpen ? 'border-[#35e6c2]/40 bg-[#35e6c2]/15 text-[#a6f4e2]' : 'border-white/10 bg-white/[0.04] text-white/65 hover:bg-white/[0.08] hover:text-white'}`} title="AI 场景对话：用自然语言搭建/修改静态白模场景、添加道具和角色初始站位，支持上传参考图">
            <Icon name="chat" size={12} /> AI 对话
          </button>
          <button onClick={() => void analyzeWithAI()} disabled={aiBusy || exporting} className="flex h-8 items-center gap-1.5 rounded-lg border border-[#8b6cff]/35 bg-[#8b6cff]/15 px-2.5 text-[11.5px] text-[#d6ccff] hover:bg-[#8b6cff]/25 disabled:opacity-40" title="识别当前分镜提示词中的场景、道具和角色初始站位；不自动生成走位或运镜关键帧">
            <Icon name="sparkle" size={12} /> {aiBusy ? 'AI 生成中…' : 'AI 生成场景'}
          </button>
          <button onClick={() => void exportVideo()} disabled={exporting || aiBusy} className="flex h-8 items-center gap-1.5 rounded-lg bg-gradient-to-r from-[#7c5cff] to-[#35e6c2] px-2.5 text-[11.5px] font-medium text-[#0b0d12] disabled:opacity-40" title="按当前画幅、分镜时长、24fps 渲染白模预演 MP4（自动隐藏网格/轨迹/名牌）并存入项目素材库">
            <Icon name="download" size={12} /> {exporting ? `导出中 ${Math.round(exportProgress * 100)}%` : '导出白模视频'}
          </button>
          <button onClick={() => { setH3PromptCopied(false); setH3PromptOpen(true) }} disabled={exporting} className="flex h-8 items-center gap-1.5 rounded-lg border border-[#35e6c2]/35 bg-[#35e6c2]/10 px-2.5 text-[11.5px] text-[#a6f4e2] hover:bg-[#35e6c2]/20 disabled:opacity-40" title="保留原 H3 六段提示词，并把导演台实测机位/走位时间码融合进 detailed_description">
            <Icon name="sparkle" size={12} /> H3 提示词
          </button>
        </div>
      </header>

      <div className="flex min-h-0 flex-1">
        {/* 左侧场景树 + 分镜参考 */}
        <aside className="flex w-[190px] shrink-0 flex-col border-r border-white/[0.07] bg-[#0b0f16]">
          <div className="flex items-center justify-between px-3 pb-1.5 pt-3">
            <span className="text-[11.5px] font-medium text-white/70">场景</span>
            <div className="flex items-center gap-0.5">
              <button onClick={addActor} className="flex h-6 w-6 items-center justify-center rounded-md text-white/40 hover:bg-white/[0.08] hover:text-[#a6f4e2]" title="添加角色"><Icon name="plus" size={12} /></button>
              <button onClick={addProp} className="flex h-6 w-6 items-center justify-center rounded-md text-white/40 hover:bg-white/[0.08] hover:text-[#a6f4e2]" title="添加道具"><Icon name="grid" size={12} /></button>
            </div>
          </div>
          <div className="scroll-area min-h-0 flex-1 space-y-1 overflow-y-auto px-2 pb-2">
            <button
              onClick={() => setSelected({ kind: 'camera', id: 'camera_1' })}
              className={`flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-[11.5px] ${selected.kind === 'camera' ? 'bg-[#7c5cff]/20 text-[#d6ccff] ring-1 ring-[#8b6cff]/30' : 'text-white/55 hover:bg-white/[0.05] hover:text-white'}`}
            >
              <Icon name="film" size={12} /> 机位1 <span className="ml-auto text-[9.5px] text-white/25">相机</span>
            </button>
            {plan.actors.map((a) => (
              <button key={a.id} onClick={() => setSelected({ kind: 'actor', id: a.id })} className={`flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-[11.5px] ${selected.kind === 'actor' && selected.id === a.id ? 'bg-[#35e6c2]/15 text-[#a6f4e2] ring-1 ring-[#35e6c2]/30' : 'text-white/55 hover:bg-white/[0.05] hover:text-white'}`}>
                <Icon name="name" size={12} /> <span className="truncate">{a.name}</span><span className="ml-auto text-[9.5px] text-white/25">{a.keys.length} KF</span>
              </button>
            ))}
            {plan.props.map((prop) => (
              <button key={prop.id} onClick={() => setSelected({ kind: 'prop', id: prop.id })} className={`flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-[11.5px] ${selected.kind === 'prop' && selected.id === prop.id ? 'bg-white/10 text-white' : 'text-white/55 hover:bg-white/[0.05] hover:text-white'}`}>
                <Icon name="grid" size={12} /> <span className="truncate">{prop.name}</span><span className="ml-auto text-[9.5px] text-white/25">道具</span>
              </button>
            ))}
          </div>
          <div className="shrink-0 border-t border-white/[0.07] p-2.5">
            <div className="mb-1 flex items-center justify-between text-[10px] text-white/40">
              <span>分镜参考（已导入）</span>
              <span className="text-white/25">{duration}s · {aspect}</span>
            </div>
            <div className="scroll-area max-h-[110px] overflow-y-auto whitespace-pre-wrap rounded-lg border border-white/[0.06] bg-black/25 p-2 text-[10px] leading-relaxed text-white/45" title={prompt}>{prompt.trim() || '（当前分镜提示词为空）'}</div>
            <div className="mt-1.5 text-[9px] leading-relaxed text-white/22">AI 只识别场景图、固定道具和角色初始站位；已有道具位置在重分析时自动锁定，走位与运镜由你在时间轴手动 K 帧。要重新识别全新场景，可先删除旧道具再点 AI 生成场景。白模为简化示意，不是最终人物形象。</div>
            {staging.length ? (
              <div className="mt-1.5 rounded-lg border border-amber-300/20 bg-amber-300/[0.06] px-2 py-1.5 text-[9px] leading-relaxed text-amber-100/70">
                <div className="mb-0.5 font-medium text-amber-200/80">提示词缺 3D 依据（AI 只能猜）</div>
                {staging.map((s, i) => <div key={i}>· {s}</div>)}
              </div>
            ) : null}
          </div>
        </aside>

        {/* 中间 3D 舞台（只参考 LibTV 导演台的预览区域表现：深色舞台 + 细网格 + 白模） */}
        <main className="relative min-w-0 flex-1 overflow-hidden bg-[#070b11]">
          <div ref={hostRef} className="absolute inset-0" />
          {/* 舞台右上角坐标指示（WebGL 舞台内由视图决定，这里只显示当前状态） */}
          <div className="pointer-events-none absolute right-3 top-3 rounded-lg border border-white/[0.08] bg-black/50 px-2 py-1 text-[10px] text-white/40 backdrop-blur-sm">
            {viewMode === 'director' ? '导演视角 · 左键旋转 / 滚轮缩放 / 右键平移' : '机位视角 · 最终白模画面'}
          </div>
          <div className="pointer-events-none absolute bottom-3 left-1/2 -translate-x-1/2 rounded-full border border-white/[0.08] bg-black/55 px-3 py-1 text-[10px] text-white/40 backdrop-blur-sm">
            白模道具 {plan.props.length} · 角色 {plan.actors.length} · 关节简模 · 实心道具避让 · 水面雾光等非实体不碰撞
          </div>
          <div className="absolute left-3 top-3 flex max-h-[60%] w-[320px] flex-col gap-2">
          {aiWarnings.length ? (
            <div className="pointer-events-none shrink-0 rounded-lg border border-amber-300/25 bg-black/65 px-2.5 py-2 text-[10px] leading-relaxed text-amber-100/85 backdrop-blur-sm">
              <div className="mb-1 font-medium text-amber-200/90">AI 场景生成提示</div>
              {aiWarnings.slice(0, 4).map((w, i) => <div key={i}>· {w}</div>)}
            </div>
          ) : null}
          {probeIssues.length ? (
            <div className="flex min-h-0 flex-col overflow-hidden rounded-lg border border-white/10 bg-black/70 backdrop-blur-sm">
              <div className="flex shrink-0 items-center justify-between gap-2 border-b border-white/[0.07] px-2.5 py-1.5 text-[10px] text-white/55">
                <span>几何体检 · {probeIssues.filter((i) => i.level === 'error').length} 错误 / {probeIssues.filter((i) => i.level === 'warn').length} 警告</span>
                <button onClick={() => autoFrameCamera()} className="rounded border border-[#35e6c2]/25 bg-[#35e6c2]/10 px-1.5 py-0.5 text-[9.5px] text-[#a6f4e2] hover:bg-[#35e6c2]/20" title="按每个机位时刻的角色位置重算注视点和拍摄距离，保留时间点与 FOV">一键取景</button>
              </div>
              <div className="scroll-area overflow-y-auto px-1.5 py-1">
                {probeIssues.slice(0, 12).map((it) => {
                  const frameable = it.kind === 'out_of_frame' || it.kind === 'camera_collision' || it.kind === 'too_small'
                  return (
                    <div
                      key={it.id}
                      onClick={() => seekToIssue(it.t)}
                      className={`group flex w-full cursor-pointer items-start gap-1.5 rounded-md px-1.5 py-1 text-left text-[10px] leading-relaxed hover:bg-white/[0.07] ${it.level === 'error' ? 'text-rose-200/90' : it.level === 'warn' ? 'text-amber-100/80' : 'text-white/40'}`}
                      title="点击把播放头跳到该时刻并切到机位视角"
                    >
                      <span className={`mt-0.5 shrink-0 rounded px-1 text-[8.5px] ${it.level === 'error' ? 'bg-rose-400/20' : it.level === 'warn' ? 'bg-amber-300/15' : 'bg-white/10'}`}>{it.t.toFixed(1)}s</span>
                      <span className="min-w-0 flex-1">{it.message}</span>
                      {frameable ? (
                        <button
                          onClick={(e) => { e.stopPropagation(); autoFrameCameraRange(it.t, it.endT) }}
                          className="mt-0.5 shrink-0 rounded border border-[#35e6c2]/25 bg-[#35e6c2]/10 px-1 py-0.5 text-[8.5px] text-[#a6f4e2] opacity-80 hover:bg-[#35e6c2]/20 hover:opacity-100"
                          title="只重算这个问题时间段的机位，不覆盖其他时间点"
                        >
                          修这段
                        </button>
                      ) : null}
                    </div>
                  )
                })}
                {probeIssues.length > 12 ? <div className="px-1.5 py-1 text-[9px] text-white/30">其余 {probeIssues.length - 12} 项见时间轴</div> : null}
              </div>
            </div>
          ) : null}
          </div>
          {exporting ? (
            <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-black/70 backdrop-blur-sm">
              <div className="text-[13px] text-white/80">正在渲染白模预演… {Math.round(exportProgress * 100)}%</div>
              <div className="h-1.5 w-[260px] overflow-hidden rounded-full bg-white/10"><div className="h-full bg-gradient-to-r from-[#7c5cff] to-[#35e6c2] transition-all" style={{ width: `${Math.round(exportProgress * 100)}%` }} /></div>
              <div className="text-[10px] text-white/35">按分镜时长实时录制，完成后自动转码 MP4 并存入项目素材库</div>
            </div>
          ) : null}
          {exported ? (
            <div className="absolute bottom-12 left-3 flex items-center gap-2 rounded-lg border border-[#35e6c2]/25 bg-black/65 px-2.5 py-1.5 text-[10px] text-[#a6f4e2] backdrop-blur-sm">
              <Icon name="check" size={11} /> 白模预演已导出
              <button onClick={() => void window.api.system.showItem(exported)} className="rounded bg-white/10 px-1.5 py-0.5 text-[10px] text-white/70 hover:bg-white/20">文件夹</button>
            </div>
          ) : null}

          {/* AI 场景对话：自然语言生成/修改静态白模场景、道具和初始站位，支持参考图 */}
          {chatOpen ? (
            <div className="absolute bottom-3 left-3 z-30 flex h-[340px] w-[410px] max-w-[calc(100%-24px)] flex-col overflow-hidden rounded-2xl border border-white/12 bg-[#0b0f16]/95 shadow-[0_18px_55px_rgba(0,0,0,.55)] backdrop-blur-xl">
              <div className="flex h-9 shrink-0 items-center gap-2 border-b border-white/[0.07] px-3">
                <span className="flex h-6 w-6 items-center justify-center rounded-lg bg-gradient-to-br from-[#7c5cff] to-[#35e6c2] text-black"><Icon name="chat" size={12} /></span>
                <span className="text-[11.5px] font-medium text-white/80">AI 场景对话</span>
                <span className="text-[9.5px] text-white/25">搭建静态白模场景 · 道具布局 · 初始站位</span>
                <button onClick={() => setChatOpen(false)} className="ml-auto flex h-6 w-6 items-center justify-center rounded-md text-white/40 hover:bg-white/[0.08] hover:text-white" title="收起对话"><Icon name="x" size={12} /></button>
              </div>
              <div className="scroll-area min-h-0 flex-1 space-y-2 overflow-y-auto px-3 py-2">
                {(plan.chatHistory ?? []).length === 0 ? (
                  <div className="space-y-2">
                    <div className="text-[10.5px] leading-relaxed text-white/40">直接告诉 AI 要搭建什么场景、加什么家具/道具/角色，或调整谁的初始站位；走位和运镜请在时间轴手动 K 帧。也可以上传参考图让它识别物体布局。</div>
                    <div className="flex flex-wrap gap-1.5">
                      {['根据分镜提示词和参考图搭建静态白模场景', '在场景里添加沙发、茶几和圣诞树，按场景图左右前后来摆放', '把林晚放在沙发左侧，苏苏放在右侧前景', '把茶几放到两人中间的对话位置'].map((s) => (
                        <button key={s} onClick={() => setChatInput(s)} className="rounded-lg border border-white/[0.08] bg-white/[0.035] px-2 py-1 text-left text-[9.5px] leading-relaxed text-white/45 hover:border-[#35e6c2]/30 hover:bg-[#35e6c2]/10 hover:text-[#a6f4e2]">{s}</button>
                      ))}
                    </div>
                  </div>
                ) : null}
                {(plan.chatHistory ?? []).map((m, i) => (
                  <div key={i} className={`flex ${m.role === 'user' ? 'justify-end' : 'justify-start'}`}>
                    <div className={`max-w-[88%] whitespace-pre-wrap rounded-xl px-2.5 py-1.5 text-[10.5px] leading-relaxed ${m.role === 'user' ? 'bg-[#7c5cff]/25 text-white/85' : 'border border-white/[0.06] bg-white/[0.04] text-white/65'}`}>{m.content}</div>
                  </div>
                ))}
                {chatBusy ? <div className="text-[10px] text-[#35e6c2]/70">AI 正在搭建/调整场景…</div> : null}
              </div>
              {chatImages.length ? (
                <div className="flex shrink-0 flex-wrap gap-1.5 px-3 pb-1.5">
                  {chatImages.map((p) => (
                    <span key={p} className="flex items-center gap-1 rounded-lg border border-[#35e6c2]/20 bg-[#35e6c2]/[0.07] py-0.5 pl-1 pr-1.5 text-[9px] text-[#a6f4e2]">
                      <Icon name="image" size={10} /><span className="max-w-[90px] truncate">{fileNameOf(p)}</span>
                      <button onClick={() => setChatImages((arr) => arr.filter((x) => x !== p))} className="text-white/30 hover:text-rose-300">×</button>
                    </span>
                  ))}
                </div>
              ) : null}
              <div className="flex shrink-0 items-end gap-1.5 border-t border-white/[0.07] p-2">
                <button onClick={pickChatImages} className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-white/10 text-white/45 hover:bg-white/[0.08] hover:text-[#a6f4e2]" title="上传参考图片给 AI 识别场景/物体"><Icon name="upload" size={13} /></button>
                <textarea
                  value={chatInput}
                  onChange={(e) => setChatInput(e.target.value)}
                  onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); void sendChat() } }}
                  placeholder="描述想搭建/修改的静态场景或初始站位…"
                  rows={2}
                  className="scroll-area min-h-[36px] flex-1 resize-none rounded-lg border border-white/10 bg-black/30 px-2 py-1.5 text-[10.5px] leading-relaxed text-white/80 outline-none placeholder:text-white/25 focus:border-[#35e6c2]/35"
                />
                <button onClick={() => void sendChat()} disabled={chatBusy || !chatInput.trim()} className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-gradient-to-r from-[#7c5cff] to-[#35e6c2] text-[#0b0d12] disabled:opacity-35" title="发送给 AI 生成/修改场景"><Icon name={chatBusy ? 'clock' : 'play'} size={13} /></button>
              </div>
            </div>
          ) : null}
        </main>

        {/* 右侧属性面板（参数按分镜工作台需要设计，不照搬 LibTV） */}
        <aside className="scroll-area flex w-[270px] shrink-0 flex-col gap-3 overflow-y-auto border-l border-white/[0.07] bg-[#0b0f16] p-3">
          {selected.kind === 'camera' ? (
            <>
              <div className="flex items-center justify-between">
                <div className="text-[12px] font-medium text-white/80">机位1 · 相机</div>
                <span className="rounded bg-[#7c5cff]/15 px-1.5 py-0.5 text-[9.5px] text-[#cfc3ff]">{keyList(time)}</span>
              </div>
              {(['pos', 'target'] as const).map((field) => (
                <div key={field}>
                  <div className="mb-1 text-[10px] text-white/40">{field === 'pos' ? '相机位置 X / Y / Z' : '注视目标 X / Y / Z'}</div>
                  <div className="grid grid-cols-3 gap-1.5">
                    {(field === 'pos' ? cameraNow.pos : cameraNow.target).map((v, i) => (
                      <label key={i} className="flex items-center gap-1 rounded-lg border border-white/10 bg-black/25 px-1.5 text-[10px] text-white/30">
                        {['X', 'Y', 'Z'][i]}
                        <input type="number" step={0.1} value={Math.round(v * 100) / 100} onChange={(e) => {
                          const n = Number(e.target.value)
                          if (!Number.isFinite(n)) return
                          const arr = [...(field === 'pos' ? cameraNow.pos : cameraNow.target)] as [number, number, number]
                          arr[i] = n
                          upsertCameraKey(time, { [field]: arr })
                        }} className="h-7 min-w-0 w-full bg-transparent text-[11px] tabular-nums text-white/80 outline-none" />
                      </label>
                    ))}
                  </div>
                </div>
              ))}
              <label className="text-[10px] text-white/40">
                焦段视角 FOV（度）
                <input type="number" min={15} max={110} step={1} value={Math.round(cameraNow.fov)} onChange={(e) => { const n = Number(e.target.value); if (Number.isFinite(n)) upsertCameraKey(time, { fov: Math.max(15, Math.min(110, n)) }) }} className="mt-1 h-7 w-full rounded-lg border border-white/10 bg-black/25 px-2 text-[11.5px] tabular-nums text-white/80 outline-none" />
              </label>
              <div>
                <div className="mb-1 flex items-center justify-between text-[10px] text-white/40">
                  <span>等效焦段（全画幅 mm）· 当前景别</span>
                  <span className="rounded bg-[#35e6c2]/12 px-1.5 py-0.5 text-[9.5px] text-[#a6f4e2]">{shotSizeLabel}</span>
                </div>
                <div className="flex items-center gap-1.5">
                  {[24, 35, 50, 85, 135].map((mm) => (
                    <button
                      key={mm}
                      onClick={() => upsertCameraKey(time, { fov: Math.max(15, Math.min(110, 2 * (Math.atan(18 / mm) / R)) ) })}
                      className={`flex-1 rounded-md border px-1 py-1 text-[10px] tabular-nums ${Math.abs(cameraNow.fov - 2 * (Math.atan(18 / mm) / R)) < 1.5 ? 'border-[#35e6c2]/40 bg-[#35e6c2]/12 text-[#a6f4e2]' : 'border-white/10 text-white/40 hover:bg-white/[0.06] hover:text-white/70'}`}
                      title={`${mm}mm ≈ FOV ${(2 * (Math.atan(18 / mm) / R)).toFixed(0)}°`}
                    >
                      {mm}
                    </button>
                  ))}
                </div>
                <div className="mt-1 text-[9px] leading-relaxed text-white/22">焦距只换算视角，不改变机位距离；景别由视角与主体距离估算：特写 / 近景 / 中景 / 全景 / 远景。</div>
              </div>
              <button onClick={() => autoFrameCamera()} className="flex h-7 w-full items-center justify-center rounded-lg border border-[#8b6cff]/30 bg-[#8b6cff]/12 text-[10.5px] text-[#d6ccff] hover:bg-[#8b6cff]/20" title="按各时间点角色分布重算全部相机关键帧的位置和注视目标，保留时间点与 FOV">一键自动取景全部机位</button>
              <div className="mt-1 flex gap-1.5">
                <button onClick={() => upsertCameraKey(time, { pos: cameraNow.pos, target: cameraNow.target, fov: cameraNow.fov })} className="flex h-7 flex-1 items-center justify-center gap-1 rounded-lg border border-[#35e6c2]/25 bg-[#35e6c2]/10 text-[10.5px] text-[#a6f4e2] hover:bg-[#35e6c2]/20"><Icon name="plus" size={10} /> 当前时间加/更新关键帧</button>
                {currentCameraExact ? <button onClick={() => removeCameraKey(time)} className="flex h-7 items-center justify-center rounded-lg border border-rose-400/25 px-2 text-[10.5px] text-rose-200 hover:bg-rose-400/10">删除</button> : null}
              </div>
              <div className="text-[9.5px] leading-relaxed text-white/25">机位关键帧控制景别、俯仰与运镜；在不同时间点改位置/目标/FOV 会自动插值出推、拉、摇、移、跟、环绕。</div>
            </>
          ) : selectedActor ? (
            <>
              <div className="flex items-center justify-between">
                <div className="text-[12px] font-medium text-white/80">{selectedActor.name}</div>
                <span className="rounded bg-[#35e6c2]/10 px-1.5 py-0.5 text-[9.5px] text-[#a6f4e2]">{poseLabel(interpActor(selectedActor, time).poseA)}</span>
              </div>
              <label className="text-[10px] text-white/40">
                名称
                <input value={selectedActor.name} onChange={(e) => updatePlan((p) => ({ ...p, actors: p.actors.map((a) => (a.id === selectedActor.id ? { ...a, name: e.target.value } : a)) }))} className="mt-1 h-7 w-full rounded-lg border border-white/10 bg-black/25 px-2 text-[11.5px] text-white/80 outline-none" />
              </label>
              <div>
                <div className="mb-1 text-[10px] text-white/40">位置 X / Z / 离地高度 Y（米）</div>
                <div className="grid grid-cols-3 gap-1.5">
                  {(['x', 'z', 'y'] as const).map((k) => (
                    <label key={k} className="flex items-center gap-1 rounded-lg border border-white/10 bg-black/25 px-1.5 text-[10px] text-white/30">
                      {k.toUpperCase()}
                      <input type="number" step={0.1} value={Math.round(interpActor(selectedActor, time)[k] * 100) / 100} onChange={(e) => { const n = Number(e.target.value); if (Number.isFinite(n)) upsertActorKey(selectedActor.id, time, { [k]: n }) }} className="h-7 min-w-0 w-full bg-transparent text-[11px] tabular-nums text-white/80 outline-none" />
                    </label>
                  ))}
                </div>
              </div>
              <label className="text-[10px] text-white/40">
                朝向 Yaw（度，0 = 面向 +Z）
                <input type="number" step={5} value={Math.round(interpActor(selectedActor, time).yaw)} onChange={(e) => { const n = Number(e.target.value); if (Number.isFinite(n)) upsertActorKey(selectedActor.id, time, { yaw: n }) }} className="mt-1 h-7 w-full rounded-lg border border-white/10 bg-black/25 px-2 text-[11.5px] tabular-nums text-white/80 outline-none" />
              </label>
              <label className="text-[10px] text-white/40">
                表演姿势（动作库）
                <select value={interpActor(selectedActor, time).poseA} onChange={(e) => upsertActorKey(selectedActor.id, time, { pose: e.target.value as DirectorPoseId })} className="mt-1 h-7 w-full rounded-lg border border-white/10 bg-black/30 px-1.5 text-[11.5px] text-white/80 outline-none">
                  {DIRECTOR_POSES.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
                </select>
              </label>
              <div className="flex gap-1.5">
                <button onClick={() => upsertActorKey(selectedActor.id, time, {})} className="flex h-7 flex-1 items-center justify-center gap-1 rounded-lg border border-[#35e6c2]/25 bg-[#35e6c2]/10 text-[10.5px] text-[#a6f4e2] hover:bg-[#35e6c2]/20"><Icon name="plus" size={10} /> 当前时间加关键帧</button>
                {currentActorExact ? <button onClick={() => removeActorKey(selectedActor.id, time)} className="flex h-7 items-center justify-center rounded-lg border border-rose-400/25 px-2 text-[10.5px] text-rose-200 hover:bg-rose-400/10">删除</button> : null}
              </div>
              <div className="text-[9.5px] leading-relaxed text-white/25">当前姿势是 {poseLabel(interpActor(selectedActor, time).poseA)}；修改位置/朝向/姿势会在当前播放头时间写入或更新关键帧。白模只做大动作示意（站位/移动/转身/坐下/下蹲/跳跃），挥手、指向、表情等小表演交给分镜提示词约束。人物会与实心道具和彼此自动避让，不穿模。</div>
              <button onClick={() => updatePlan((p) => ({ ...p, actors: p.actors.filter((a) => a.id !== selectedActor.id) }))} className="mt-auto flex h-7 items-center justify-center gap-1 rounded-lg border border-rose-400/20 text-[10.5px] text-rose-200/70 hover:bg-rose-400/10"><Icon name="trash" size={11} /> 删除角色</button>
            </>
          ) : selectedProp ? (
            <>
              <div className="flex items-center justify-between"><div className="text-[12px] font-medium text-white/80">{selectedProp.name}</div><span className="text-[9.5px] text-white/25">道具占位</span></div>
              <label className="text-[10px] text-white/40">名称<input value={selectedProp.name} onChange={(e) => updatePlan((p) => ({ ...p, props: p.props.map((x) => (x.id === selectedProp.id ? { ...x, name: e.target.value } : x)) }))} className="mt-1 h-7 w-full rounded-lg border border-white/10 bg-black/25 px-2 text-[11.5px] text-white/80 outline-none" /></label>
              <label className="text-[10px] text-white/40">形状<select value={selectedProp.shape} onChange={(e) => updatePlan((p) => ({ ...p, props: p.props.map((x) => (x.id === selectedProp.id ? { ...x, shape: e.target.value as DirectorProp['shape'] } : x)) }))} className="mt-1 h-7 w-full rounded-lg border border-white/10 bg-black/30 px-1.5 text-[11.5px] text-white/80 outline-none"><option value="box">方块</option><option value="cylinder">圆柱</option><option value="sphere">球体</option></select></label>
              <label className="flex cursor-pointer items-center gap-1.5 text-[10.5px] text-white/55" title="实心道具会阻挡人物；水面、雾、烟、光、影子、雨雪等非实体请取消勾选">
                <input type="checkbox" className="h-3.5 w-3.5 accent-[#35e6c2]" checked={selectedProp.collision !== false} onChange={(e) => updatePlan((p) => ({ ...p, props: p.props.map((x) => (x.id === selectedProp.id ? { ...x, collision: e.target.checked } : x)) }))} />
                实心参与碰撞（非实体取消勾选）
              </label>
              {(['pos', 'size'] as const).map((field) => (
                <div key={field}>
                  <div className="mb-1 text-[10px] text-white/40">{field === 'pos' ? '位置 X / Y / Z' : '尺寸 X / Y / Z'}</div>
                  <div className="grid grid-cols-3 gap-1.5">
                    {selectedProp[field].map((v, i) => (
                      <input key={i} type="number" step={0.1} value={v} onChange={(e) => { const n = Number(e.target.value); if (!Number.isFinite(n)) return; const arr = [...selectedProp[field]] as [number, number, number]; arr[i] = n; updatePlan((p) => ({ ...p, props: p.props.map((x) => (x.id === selectedProp.id ? { ...x, [field]: arr } : x)) })) }} className="h-7 w-full rounded-lg border border-white/10 bg-black/25 px-1.5 text-[11px] tabular-nums text-white/80 outline-none" />
                    ))}
                  </div>
                </div>
              ))}
              <button onClick={() => updatePlan((p) => ({ ...p, props: p.props.filter((x) => x.id !== selectedProp.id) }))} className="mt-auto flex h-7 items-center justify-center gap-1 rounded-lg border border-rose-400/20 text-[10.5px] text-rose-200/70 hover:bg-rose-400/10"><Icon name="trash" size={11} /> 删除道具</button>
            </>
          ) : null}

          {/* 3D 场景环境：只保留天空/地面/标签；全景图功能已按需求移除 */}
          <div className="mt-2 space-y-2.5 border-t border-white/[0.08] pt-3">
            <div className="flex items-center justify-between">
              <span className="text-[11.5px] font-medium text-white/70">3D 场景环境</span>
              <span className="text-[9px] text-white/25">多形态几何体示意</span>
            </div>
            <div className="grid grid-cols-2 gap-2">
              <label className="col-span-2 text-[10px] text-white/40">天空颜色
                <div className="mt-1 flex items-center gap-1">
                  <input type="color" value={plan.environment.skyColor} onChange={(e) => updatePlan((p) => ({ ...p, environment: { ...p.environment, skyColor: e.target.value } }))} className="h-7 w-8 cursor-pointer rounded border border-white/10 bg-transparent" />
                  <input value={plan.environment.skyColor} onChange={(e) => { const v = e.target.value.trim(); if (/^#[0-9a-fA-F]{0,6}$/.test(v)) updatePlan((p) => ({ ...p, environment: { ...p.environment, skyColor: v } })) }} className="h-7 min-w-0 flex-1 rounded-lg border border-white/10 bg-black/25 px-1.5 text-[10px] text-white/70 outline-none" />
                </div>
              </label>
              <label className="text-[10px] text-white/40">地面透明度 {Math.round(plan.environment.groundOpacity * 100)}%
                <input type="range" min={0} max={1} step={0.05} value={plan.environment.groundOpacity} onChange={(e) => updatePlan((p) => ({ ...p, environment: { ...p.environment, groundOpacity: Number(e.target.value) } }))} className="mt-1 h-1 w-full accent-[#35e6c2]" />
              </label>
              <label className="text-[10px] text-white/40">地面高度 {plan.environment.groundHeight.toFixed(1)} m
                <input type="range" min={-2} max={2} step={0.1} value={plan.environment.groundHeight} onChange={(e) => updatePlan((p) => ({ ...p, environment: { ...p.environment, groundHeight: Number(e.target.value) } }))} className="mt-1 h-1 w-full accent-[#35e6c2]" />
              </label>
            </div>
            <label className="flex items-center justify-between text-[10.5px] text-white/50">
              角色 / 道具头顶标签
              <input type="checkbox" checked={plan.environment.showLabels !== false} onChange={(e) => updatePlan((p) => ({ ...p, environment: { ...p.environment, showLabels: e.target.checked } }))} className="h-3.5 w-3.5 accent-[#35e6c2]" />
            </label>
          </div>
        </aside>
      </div>

      {/* 底部时间轴：播放头 / 拖动条 / 每角色与相机的关键帧轨道 */}
      <section className="flex h-[196px] shrink-0 flex-col border-t border-white/[0.08] bg-[#0b0e15]">
        <div className="flex h-10 shrink-0 items-center gap-2 border-b border-white/[0.05] px-3">
          <button onClick={() => { if (playing) { playingRef.current = false; setPlaying(false) } else { if (timeRef.current >= plan.duration - 0.02) setCurrentTime(0); playingRef.current = true; setPlaying(true) } }} disabled={exporting} className="flex h-7 w-7 items-center justify-center rounded-lg bg-gradient-to-r from-[#7c5cff] to-[#35e6c2] text-[#0b0d12] disabled:opacity-35" title={playing ? '暂停' : '播放白模预演'}>
            <Icon name={playing ? 'pause' : 'play'} size={12} />
          </button>
          <button onClick={() => setCurrentTime(0)} className="flex h-7 w-7 items-center justify-center rounded-lg border border-white/10 text-white/50 hover:bg-white/[0.07] hover:text-white" title="回到开头"><Icon name="refresh" size={11} /></button>
          <span className="w-[92px] text-[11px] tabular-nums text-white/65">{time.toFixed(2)} / {plan.duration.toFixed(2)} s</span>
          <input type="range" min={0} max={plan.duration} step={0.01} value={Math.min(plan.duration, time)} onChange={(e) => { setCurrentTime(Number(e.target.value)); playingRef.current = false; setPlaying(false) }} className="h-1 min-w-0 flex-1 accent-[#35e6c2]" />
          <span className="ml-2 rounded-md border border-white/10 bg-white/[0.03] px-2 py-1 text-[10px] text-white/40">时间轴 · 点击轨道/菱形可定位播放头</span>
          {exported ? <button onClick={() => void window.api.system.showItem(exported)} className="rounded-md border border-[#35e6c2]/25 px-2 py-1 text-[10px] text-[#a6f4e2] hover:bg-[#35e6c2]/10">打开白模视频</button> : null}
        </div>
        <div className="scroll-area min-h-0 flex-1 space-y-1 overflow-y-auto px-3 py-2">
          {/* 相机轨道 */}
          <div className="flex items-center gap-2">
            <button onClick={() => setSelected({ kind: 'camera', id: 'camera_1' })} className="w-[76px] shrink-0 truncate text-left text-[10.5px] text-[#cfc3ff]/80 hover:text-white">机位1</button>
            <div className="relative h-6 min-w-0 flex-1 cursor-pointer rounded-md bg-white/[0.035]" onClick={(e) => { const r = e.currentTarget.getBoundingClientRect(); setCurrentTime(((e.clientX - r.left) / r.width) * plan.duration); playingRef.current = false; setPlaying(false); setSelected({ kind: 'camera', id: 'camera_1' }) }}>
              {plan.camera.map((k, i) => (
                <button key={i} title={`相机关键帧 ${keyList(k.t)} · FOV ${k.fov}°`} onClick={(e) => { e.stopPropagation(); setCurrentTime(k.t); playingRef.current = false; setPlaying(false); setSelected({ kind: 'camera', id: 'camera_1' }) }} className="absolute top-1/2 h-2.5 w-2.5 -translate-x-1/2 -translate-y-1/2 rotate-45 rounded-[2px] border border-[#c9b8ff] bg-[#7c5cff] hover:scale-125" style={{ left: `${(k.t / plan.duration) * 100}%` }} />
              ))}
              <div className="pointer-events-none absolute bottom-0 top-0 w-px bg-[#35e6c2]/80" style={{ left: `${(time / plan.duration) * 100}%` }} />
            </div>
          </div>
          {plan.actors.map((actor) => (
            <div key={actor.id} className="flex items-center gap-2">
              <button onClick={() => setSelected({ kind: 'actor', id: actor.id })} className={`w-[76px] shrink-0 truncate text-left text-[10.5px] ${selected.kind === 'actor' && selected.id === actor.id ? 'text-[#a6f4e2]' : 'text-white/45 hover:text-white/75'}`}>{actor.name}</button>
              <div className="relative h-6 min-w-0 flex-1 cursor-pointer rounded-md bg-white/[0.035]" onClick={(e) => { const r = e.currentTarget.getBoundingClientRect(); setCurrentTime(((e.clientX - r.left) / r.width) * plan.duration); playingRef.current = false; setPlaying(false); setSelected({ kind: 'actor', id: actor.id }) }}>
                {actor.keys.map((k, i) => (
                  <button key={i} title={`${actor.name} 关键帧 ${keyList(k.t)} · ${poseLabel(k.pose)}`} onClick={(e) => { e.stopPropagation(); setCurrentTime(k.t); playingRef.current = false; setPlaying(false); setSelected({ kind: 'actor', id: actor.id }) }} className="absolute top-1/2 h-2.5 w-2.5 -translate-x-1/2 -translate-y-1/2 rotate-45 rounded-[2px] border border-[#8ef7dd] bg-[#1d8f7c] hover:scale-125" style={{ left: `${(k.t / plan.duration) * 100}%` }} />
                ))}
                <div className="pointer-events-none absolute bottom-0 top-0 w-px bg-[#35e6c2]/50" style={{ left: `${(time / plan.duration) * 100}%` }} />
              </div>
            </div>
          ))}
        </div>
      </section>

      {h3PromptOpen ? (
        <div className="absolute inset-0 z-[220] flex items-center justify-center bg-black/65 p-8" onClick={() => setH3PromptOpen(false)}>
          <div className="flex max-h-full w-[780px] flex-col overflow-hidden rounded-2xl border border-[#35e6c2]/20 bg-[#0d1119] shadow-2xl" onClick={(e) => e.stopPropagation()}>
            <div className="flex h-12 shrink-0 items-center gap-2 border-b border-white/[0.08] px-4">
              <span className="flex h-6 w-6 items-center justify-center rounded-md bg-[#35e6c2]/15 text-[#a6f4e2]"><Icon name="sparkle" size={13} /></span>
              <div className="text-[13px] font-medium text-white/90">H3 分镜提示词（融合导演台调度）</div>
              <button onClick={() => setH3PromptOpen(false)} className="ml-auto flex h-7 w-7 items-center justify-center rounded-lg text-white/45 hover:bg-white/[0.07] hover:text-white"><Icon name="x" size={13} /></button>
            </div>
            <div className="space-y-2 overflow-y-auto px-4 py-3">
              <div className="rounded-lg border border-white/[0.08] bg-white/[0.03] p-2.5 text-[11px] leading-relaxed text-white/55">
                已保留原六段结构、台词、表情、光线与声音描述，并把导演台最终关键帧对应的景别、运镜、站位、走位和镜尾时间码插入 detailed_description。复制后可替换回短剧工厂或 H3 视频生成提示词；本窗口不会自动覆盖分镜。
              </div>
              {h3Prompt.warnings.length ? (
                <div className="rounded-lg border border-amber-300/20 bg-amber-300/[0.07] p-2.5 text-[11px] leading-relaxed text-amber-100/80">
                  {h3Prompt.warnings.map((w) => <div key={w}>· {w}</div>)}
                </div>
              ) : null}
              <textarea readOnly value={h3Prompt.text} className="h-[340px] w-full resize-none rounded-xl border border-white/10 bg-black/30 p-3 text-[11.5px] leading-relaxed text-white/85 outline-none focus:border-[#35e6c2]/40" />
            </div>
            <div className="flex h-14 shrink-0 items-center justify-end gap-2 border-t border-white/[0.08] px-4">
              <button onClick={() => setH3PromptOpen(false)} className="h-8 rounded-lg border border-white/10 px-3 text-[11.5px] text-white/60 hover:bg-white/[0.07]">关闭</button>
              <button
                onClick={async () => {
                  try {
                    await navigator.clipboard.writeText(h3Prompt.text)
                    setH3PromptCopied(true)
                    toast('H3 分镜提示词已复制', 'ok')
                  } catch {
                    toast('复制失败，请手动全选文本复制', 'error')
                  }
                }}
                className="flex h-8 items-center gap-1.5 rounded-lg bg-gradient-to-r from-[#7c5cff] to-[#35e6c2] px-3.5 text-[11.5px] font-medium text-[#0b0d12]"
              >
                <Icon name={h3PromptCopied ? 'check' : 'copy'} size={12} /> {h3PromptCopied ? '已复制' : '复制提示词'}
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  )
}
