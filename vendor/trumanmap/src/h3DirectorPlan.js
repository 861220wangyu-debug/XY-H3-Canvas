import {
  extractH3Blocking,
  extractH3Names,
  extractH3Props,
  extractH3Timeline,
  h3CameraArc,
  normalizeH3Text,
} from "./h3ScriptAdapter";

const VERSION = "h3-director-plan/v1";
const TEMPLATES = new Set(["insert", "close", "two_shot", "ots", "follow", "push", "pull", "truck", "pan", "master"]);

const round = (value, digits = 2) => {
  const scale = 10 ** digits;
  return Math.round(Number(value || 0) * scale) / scale;
};

const vec = (x = 0, z = 0) => ({ x: round(x), z: round(z) });
const length = (x, z) => Math.hypot(x, z) || 1;
const norm = (x, z) => {
  const d = length(x, z);
  return { x: x / d, z: z / d };
};
const distance = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);
const clamp = (value, min, max) => Math.max(min, Math.min(max, value));

function cleanName(value) {
  return String(value || "").trim();
}

function nameIncludes(text, name) {
  const source = normalizeH3Text(text);
  const needle = normalizeH3Text(name);
  return needle.length >= 2 && source.includes(needle);
}

function propMentioned(text, label) {
  const source = normalizeH3Text(text);
  const full = normalizeH3Text(label);
  if (full.length >= 2 && source.includes(full)) return true;
  const core = full.replace(/^(?:圣诞|鲜红色?|红色?|绿色?|金色?|大号|中号|小号|一个|一只)+/, "");
  return core.length >= 2 && core !== full && source.includes(core);
}

function moveVerbs(kind) {
  if (kind === "enter") return ["入画", "走进", "走入", "跑进", "进来", "enter", "walk in", "comes in"];
  if (kind === "exit") return ["离开", "走出", "跑出", "出去", "exit", "walk out"];
  return ["走向", "走到", "走近", "跑向", "奔向", "靠近", "approach", "walk toward", "move toward"];
}

/** 视觉模型只允许返回粗略顶视图：x/z 为归一化坐标，不能直接写场景实体 ID 或关键帧。 */
export function parseH3ReferenceLayout(raw) {
  const text = String(raw || "");
  const jsonText = text.match(/\{[\s\S]*\}/)?.[0];
  if (!jsonText) return { furniture: [], people: [] };
  let parsed;
  try {
    parsed = JSON.parse(jsonText);
  } catch {
    return { furniture: [], people: [] };
  }
  const toUnit = (item) => {
    let x = Number(item?.x);
    let z = Number(item?.z);
    if (!Number.isFinite(x) || !Number.isFinite(z)) return undefined;
    // 允许模型输出 0..1 或 -1..1；统一成 -1..1，z=-1 为靠近主机位/前景。
    if (x >= 0 && x <= 1 && z >= 0 && z <= 1) {
      x = x * 2 - 1;
      z = z * 2 - 1;
    }
    return { x: clamp(x, -1, 1), z: clamp(z, -1, 1) };
  };
  const furniture = Array.isArray(parsed.furniture)
    ? parsed.furniture.map((item) => {
        const unit = toUnit(item);
        return {
          label: cleanName(item?.label || item?.name).slice(0, 24),
          x: unit?.x ?? 0,
          z: unit?.z ?? 0,
          confidence: clamp(Number(item?.confidence ?? 0.5), 0, 1),
        };
      }).filter(item => item.label && Number.isFinite(item.x) && Number.isFinite(item.z) && item.confidence >= 0.35)
    : [];
  const people = Array.isArray(parsed.people)
    ? parsed.people.map((item) => {
        const unit = toUnit(item);
        return {
          name: cleanName(item?.name).slice(0, 24),
          x: unit?.x ?? 0,
          z: unit?.z ?? 0,
          rotationY: Number(item?.rotationY),
          confidence: clamp(Number(item?.confidence ?? 0.5), 0, 1),
        };
      }).filter(item => item.name && Number.isFinite(item.x) && Number.isFinite(item.z))
    : [];
  return { furniture, people };
}

export async function requestH3ReferenceLayout(generateText, input) {
  if (typeof generateText !== "function") return { furniture: [], people: [] };
  const images = input.image ? [input.image] : undefined;
  const result = await generateText({
    modelKey: input.modelKey,
    images,
    signal: input.signal,
    systemPrompt: [
      "你是影视预演的顶视图布局分析器。只根据参考图推断主要家具和人物的相对平面位置。",
      "输出 JSON，不要 Markdown：{\"furniture\":[{\"label\":\"沙发|茶几|圣诞树|门|窗|餐桌|床|柜台\",\"x\":-1到1,\"z\":-1到1,\"confidence\":0到1}],\"people\":[{\"name\":\"人物名\",\"x\":-1到1,\"z\":-1到1,\"rotationY\":角度,\"confidence\":0到1}]}",
      "x=-1 画面左侧，x=1 右侧；z=-1 靠近镜头/前景，z=1 远离镜头/背景。只输出能确认的大件，不输出服装、小装饰和无法判断的坐标。",
    ].join("\n"),
    prompt: [`H3 场景参考词：${input.sceneHint || "无"}`, `本场人物：${(input.names || []).join("、")}`, `H3 文本：${String(input.prompt || "").slice(0, 5000)}`].join("\n\n"),
  });
  return parseH3ReferenceLayout(result);
}

export function parseH3DirectorChoices(raw, count) {
  const text = String(raw || "");
  const jsonText = text.match(/\[[\s\S]*\]/)?.[0] || text.match(/\{[\s\S]*\}/)?.[0];
  if (!jsonText) return [];
  let parsed;
  try {
    parsed = JSON.parse(jsonText);
  } catch {
    return [];
  }
  const list = Array.isArray(parsed) ? parsed : Array.isArray(parsed.shots) ? parsed.shots : [];
  return list.slice(0, count).map((item, index) => {
    const shotIndex = Number.isInteger(Number(item?.shotIndex)) ? Number(item.shotIndex) : index;
    const template = TEMPLATES.has(item?.template) ? item.template : "";
    return {
      shotIndex: clamp(shotIndex, 0, Math.max(0, count - 1)),
      template,
      target: ["hand", "face", "body", "group"].includes(item?.target) ? item.target : "",
      reason: cleanName(item?.reason).slice(0, 160),
    };
  }).filter(item => item.template);
}

function matchObject(objects, label, person = false) {
  const needle = normalizeH3Text(label).replace(/几何占位/g, "");
  if (needle.length < 2) return undefined;
  const candidates = objects.filter(object => {
    const isPerson = /person/i.test(object.asset?.shape ?? object.shape ?? "");
    return person ? isPerson : !isPerson;
  });
  return candidates.find(object => normalizeH3Text(object.name).includes(needle))
    || candidates.find(object => needle.includes(normalizeH3Text(object.name)) && normalizeH3Text(object.name).length >= 2);
}

function cameraDistance(focal, visibleHeight, aspect = 0.5625) {
  // 三分之二画幅的垂直传感器约 24mm；竖屏还需为横向人物间距额外拉远。
  return clamp((visibleHeight * focal) / 24, 0.45, 9);
}

function focalForSize(size, fallback = 38) {
  if (/大特写/.test(size)) return 92;
  if (/特写/.test(size)) return 72;
  if (/中近景|近景/.test(size)) return 52;
  if (/中景/.test(size)) return 38;
  if (/全景|全身/.test(size)) return 28;
  if (/远景/.test(size)) return 22;
  return fallback;
}

function visibleHeightFor(focal, size = "") {
  if (/大特写/.test(size)) return 0.24;
  if (/特写/.test(size)) return 0.42;
  if (/中近景|近景/.test(size)) return 0.78;
  if (/中景/.test(size)) return 1.28;
  if (/全景|全身/.test(size)) return 2.25;
  if (/远景/.test(size)) return 3.4;
  if (focal >= 70) return 0.46;
  if (focal >= 50) return 0.78;
  if (focal >= 34) return 1.28;
  return 2.25;
}

function chooseTemplate(group, mentionedCount, hasMotion, choice) {
  const text = group.text || "";
  // 硬语义优先：手部道具 insert、入画跟随和对话机位不能被模型选成一个泛化 pull/master。
  if (group.detail || (/手部|手指|掌心|手里|托着|捧着|拿着|握着|苹果|礼盒|钥匙|杯子/.test(text) && /特写|近景/.test(text))) return "insert";
  if (hasMotion && /入画|走进|走入|跑向|走向|走近|跟|follow|track/i.test(text)) return "follow";
  if (mentionedCount >= 2 && /说|问|答|道|喊|看|对视|递|接|对话|speak|ask|reply/i.test(text)) return mentionedCount === 2 ? "ots" : "two_shot";
  if (/推近|推至|缓推|轻推|微推|向前推|dolly in|push in/i.test(text)) return "push";
  if (/后拉|拉远|拉宽|拉至|拉出|缓拉|轻拉|微拉|向后拉|dolly out|pull out/i.test(text)) return "pull";
  if (/横移|平移|跟移|truck|tracking/i.test(text)) return "truck";
  if (/横摇|摇镜|pan /i.test(text)) return "pan";
  if (mentionedCount >= 2) return "two_shot";
  // AI 只允许在对话/群像/主机位之间做构图选择；运镜幅度由本地时间组和景别弧光决定。
  if (choice && ["ots", "two_shot", "master"].includes(choice.template)) return choice.template;
  return "master";
}

function hasFramingArc(group, startFocal, endFocal) {
  return Math.abs(endFocal - startFocal) >= 6 || (!!group.endShotSize && group.endShotSize !== group.shotSize);
}

function weakMove(group, arcChanged) {
  const text = group.text || "";
  return !arcChanged && /缓推|轻推|微推|缓慢推|缓拉|轻拉|微拉|缓慢拉/.test(text);
}

/**
 * 纯确定性导演计划。所有坐标都是世界 x/z；y 由应用层按地面/骨骼高度补。
 * 不直接生成口型、手指动画或群演 AI。
 */
export function buildH3DirectorPlan(input = {}) {
  const prompt = String(input.prompt || "");
  const objects = Array.isArray(input.objects) ? input.objects : [];
  const timeline = extractH3Timeline(prompt);
  const names = extractH3Names(prompt);
  const blocking = extractH3Blocking(prompt);
  const props = extractH3Props(prompt);
  const aspect = clamp(Number(input.aspect) || 0.5625, 0.35, 2.4);
  const half = clamp(Number(input.half) || 3.4, 1.8, 8);
  const viewForward = norm(input.forward?.x ?? 0, input.forward?.z ?? -1);
  const viewRight = { x: -viewForward.z, z: viewForward.x };
  const reference = input.referenceLayout || { furniture: [], people: [] };
  const choices = Array.isArray(input.choices) ? input.choices : [];

  const people = objects.filter(object => /person/i.test(object.asset?.shape ?? object.shape ?? ""));
  const furniture = objects.filter(object => object.visible !== false && !/person/i.test(object.asset?.shape ?? object.shape ?? ""));
  const byName = new Map(people.map(object => [object.name, object]));
  const originalPosition = (name) => {
    const object = byName.get(name);
    return object ? vec(object.position.x, object.position.z) : undefined;
  };

  const centroid = () => {
    const points = people.length ? people : furniture;
    if (!points.length) return vec();
    return vec(points.reduce((sum, o) => sum + o.position.x, 0) / points.length, points.reduce((sum, o) => sum + o.position.z, 0) / points.length);
  };
  const center = centroid();

  const layoutMatches = [];
  for (const item of reference.furniture || []) {
    const object = matchObject(furniture, item.label);
    if (!object) continue;
    const position = vec(item.x * half * 0.82, item.z * half * 0.82);
    layoutMatches.push({ label: item.label, objectId: object.id, from: vec(object.position.x, object.position.z), to: position, confidence: item.confidence });
  }
  const furniturePosition = (label) => {
    const matched = layoutMatches.find(item => item.label === label || label.includes(item.label) || item.label.includes(label));
    if (matched) return matched.to;
    const object = matchObject(furniture, label);
    return object ? vec(object.position.x, object.position.z) : undefined;
  };

  const positions = new Map();
  for (const name of names) {
    const existing = originalPosition(name);
    if (existing) positions.set(name, existing);
  }

  // 第一轮：家具锚点、画面方位和已有角色位置。
  for (const item of blocking) {
    if (positions.has(item.name) && !item.start?.anchor && !item.start?.screen) continue;
    let position = positions.get(item.name) || { ...center };
    const anchorLabel = item.start?.anchor?.label;
    const anchor = anchorLabel ? furniturePosition(anchorLabel) : undefined;
    if (anchor) {
      const side = item.start.anchor.side;
      const width = item.start.anchor.width || 1.1;
      const depth = item.start.anchor.depth || 0.8;
      if (side === "left" || side === "right") {
        const sign = side === "left" ? -1 : 1;
        position = vec(anchor.x + viewRight.x * sign * Math.max(0.72, width / 2 + 0.28), anchor.z + viewRight.z * sign * Math.max(0.72, width / 2 + 0.28) + 0.45);
      } else if (side === "back") {
        position = vec(anchor.x - viewForward.x * (depth / 2 + 0.42), anchor.z - viewForward.z * (depth / 2 + 0.42));
      } else {
        position = vec(anchor.x + viewForward.x * (depth / 2 + 0.58), anchor.z + viewForward.z * (depth / 2 + 0.58));
      }
    } else if (item.start?.screen) {
      const screen = item.start.screen;
      position = vec(center.x + viewRight.x * screen.x * 1.55 + viewForward.x * screen.depth * 1.15, center.z + viewRight.z * screen.x * 1.55 + viewForward.z * screen.depth * 1.15);
    }
    positions.set(item.name, vec(clamp(position.x, -half, half), clamp(position.z, -half, half)));
  }

  // 第二轮：人物相对关系优先，保证“走到某人正前方”不被初始画面方位覆盖。
  const facing = new Map();
  for (const item of blocking) {
    const relation = item.stop?.relation;
    if (!relation?.target || !names.includes(relation.target)) continue;
    const target = positions.get(relation.target) || originalPosition(relation.target) || center;
    const actor = positions.get(item.name) || originalPosition(item.name) || { ...target };
    let dir;
    const targetFace = blocking.find(candidate => candidate.name === relation.target)?.face;
    if (targetFace?.type === "target" && targetFace.target) {
      const look = positions.get(targetFace.target) || originalPosition(targetFace.target) || target;
      dir = norm(look.x - target.x, look.z - target.z);
    } else if (targetFace?.type === "screen") {
      dir = norm(viewRight.x * targetFace.x + viewForward.x * targetFace.depth, viewRight.z * targetFace.x + viewForward.z * targetFace.depth);
    } else {
      dir = norm(actor.x - target.x, actor.z - target.z);
    }
    const left = { x: dir.z, z: -dir.x };
    const right = { x: -dir.z, z: dir.x };
    if (relation.side === "left") dir = left;
    if (relation.side === "right") dir = right;
    if (relation.side?.includes("front-left")) dir = norm(dir.x * 0.72 + left.x * 0.69, dir.z * 0.72 + left.z * 0.69);
    if (relation.side?.includes("front-right")) dir = norm(dir.x * 0.72 + right.x * 0.69, dir.z * 0.72 + right.z * 0.69);
    if (relation.side?.includes("back-left")) dir = norm(-dir.x * 0.72 + left.x * 0.69, -dir.z * 0.72 + left.z * 0.69);
    if (relation.side?.includes("back-right")) dir = norm(-dir.x * 0.72 + right.x * 0.69, -dir.z * 0.72 + right.z * 0.69);
    const d = clamp(Number(relation.distance) || 1.55, 0.65, 3.2);
    positions.set(item.name, vec(clamp(target.x + dir.x * d, -half, half), clamp(target.z + dir.z * d, -half, half)));
    facing.set(item.name, relation.target);
    if (!facing.has(relation.target)) facing.set(relation.target, item.name);
  }

  // 没有解析出的角色也给一个可预览位置，避免顶视图缺人。
  names.forEach((name, index) => {
    if (!positions.has(name)) {
      const angle = (index / Math.max(1, names.length)) * Math.PI * 1.2 - Math.PI * 0.6;
      positions.set(name, vec(center.x + Math.sin(angle) * 1.25, center.z + Math.cos(angle) * 1.25));
    }
  });

  const axisPairs = [];
  for (const item of blocking) {
    const target = item.face?.target || item.stop?.relation?.target;
    if (!target || !positions.has(item.name) || !positions.has(target)) continue;
    const a = positions.get(item.name);
    const b = positions.get(target);
    const axis = norm(b.x - a.x, b.z - a.z);
    const perp = { x: -axis.z, z: axis.x };
    axisPairs.push({ a: item.name, b: target, axis, perp, side: 1 });
  }
  const axisForPair = (aName, bName) => {
    const existing = axisPairs.find(pair =>
      (pair.a === aName && pair.b === bName) || (pair.a === bName && pair.b === aName));
    if (existing) return existing;
    const a = positions.get(aName) || center;
    const b = positions.get(bName) || center;
    const axis = norm(b.x - a.x, b.z - a.z);
    const perp = { x: -axis.z, z: axis.x };
    const pair = { a: aName, b: bName, axis, perp, side: 1 };
    axisPairs.push(pair);
    return pair;
  };

  const moves = [];
  timeline.groups.forEach((group, groupIndex) => {
    for (const item of blocking) {
      if (!item.motion) continue;
      const verbs = moveVerbs(item.motion.kind);
      const text = group.text || "";
      const targetName = item.motion.target || item.stop?.relation?.target || "";
      const matched = nameIncludes(text, item.name) && (
        verbs.some(verb => text.includes(normalizeH3Text(verb))) ||
        (targetName && nameIncludes(text, targetName))
      );
      if (!matched) continue;
      const to = positions.get(item.name) || center;
      const original = originalPosition(item.name) || to;
      let from = original;
      if (item.motion.kind === "enter") {
        const outward = item.start?.screen
          ? norm(viewRight.x * item.start.screen.x + viewForward.x * (item.start.screen.depth || -1), viewRight.z * item.start.screen.x + viewForward.z * (item.start.screen.depth || -1))
          : norm(to.x - center.x, to.z - center.z);
        from = vec(clamp(to.x + outward.x * 2.35, -half - 0.8, half + 0.8), clamp(to.z + outward.z * 2.35, -half - 0.8, half + 0.8));
      } else if (item.motion.kind === "exit") {
        const outward = norm(to.x - center.x, to.z - center.z);
        from = to;
        positions.set(item.name, vec(clamp(to.x + outward.x * 2.2, -half - 0.8, half + 0.8), clamp(to.z + outward.z * 2.2, -half - 0.8, half + 0.8)));
      }
      if (distance(from, to) < 0.35) continue;
      moves.push({
        actor: item.name,
        groupIndex,
        start: group.start + 0.08,
        end: Math.max(group.start + 0.8, group.end - 0.12),
        from,
        to,
        kind: item.motion.kind,
        target: targetName,
      });
    }
  });

  const propPosition = (groupText, focusPosition, actorY = 0) => {
    const heldCandidates = props.filter(prop => propMentioned(groupText, prop.label));
    const handIndex = groupText.search(/托着|捧着|拿着|握着|举着|接过/);
    const held = heldCandidates.sort((a, b) => {
      const score = (prop) => {
        const full = normalizeH3Text(prop.label);
        const core = full.replace(/^(?:圣诞|鲜红色?|红色?|绿色?|金色?|大号|中号|小号|一个|一只)+/, "");
        const at = groupText.indexOf(core) >= 0 ? groupText.indexOf(core) : groupText.indexOf(full);
        let value = core.length;
        if (/苹果|杯|手机|钥匙|卡片|礼物|礼盒/.test(core)) value += 8;
        if (handIndex >= 0 && at >= handIndex && at - handIndex <= 24) value += 20;
        return value;
      };
      return score(b) - score(a);
    })[0];
    const object = held ? matchObject(furniture, held.label) : undefined;
    if (object && distance(object.position, focusPosition) < 1.4) {
      return { x: object.position.x, y: object.position.y + 0.08, z: object.position.z, label: object.name };
    }
    return { x: focusPosition.x, y: actorY + 1.08, z: focusPosition.z, label: held?.label || "手部道具点" };
  };

  const shots = timeline.groups.map((group, groupIndex) => {
    const mentioned = names.filter(name => nameIncludes(group.text, name));
    const focusName = group.focus && names.includes(group.focus) ? group.focus : mentioned[0] || names[0] || "";
    const focusPosition = positions.get(focusName) || center;
    const focusObject = byName.get(focusName);
    const actorY = focusObject?.position.y || 0;
    const choice = choices.find(item => item.shotIndex === groupIndex);
    const motion = moves.find(item => item.groupIndex === groupIndex && item.actor === focusName)
      || moves.find(item => item.groupIndex === groupIndex);
    const template = chooseTemplate(group, mentioned.length, !!motion, choice);
    const startFocal = group.focalLength || focalForSize(group.shotSize, 38);
    const endFocal = group.endFocalLength || startFocal;
    const duration = Math.max(0.4, group.end - group.start);

    let target = { x: focusPosition.x, y: actorY + 1.38, z: focusPosition.z };
    let camera = { x: focusPosition.x - viewForward.x * 2.4, y: actorY + 1.52, z: focusPosition.z - viewForward.z * 2.4 };
    let endCamera;
    let aimEnd;
    let path;
    let track;
    const reason = choice?.reason || "";

    if (template === "insert") {
      target = propPosition(group.text, focusPosition, actorY);
      const dir = norm(camera.x - target.x, camera.z - target.z);
      const startD = cameraDistance(Math.max(startFocal, 72), 0.34, aspect);
      camera = { x: target.x + dir.x * startD, y: target.y + 0.16, z: target.z + dir.z * startD };
      const reveal = /后拉|拉远|拉至|拉出|pull\s*out|dolly\s*out/i.test(group.text || "");
      if (reveal) {
        const endVisible = clamp(visibleHeightFor(endFocal, group.endShotSize || group.shotSize), 0.72, 1.55);
        const endD = clamp(cameraDistance(endFocal, endVisible, aspect), startD * 1.18, 3.2);
        endCamera = { x: target.x + dir.x * endD, y: actorY + 1.46, z: target.z + dir.z * endD };
        aimEnd = { x: focusPosition.x, y: actorY + 1.34, z: focusPosition.z };
      } else {
        endCamera = { ...camera };
      }
      track = { kind: "point", point: target };
    } else if (template === "ots" && mentioned.length >= 2) {
      const otherName = mentioned.find(name => name !== focusName) || mentioned[1];
      const other = positions.get(otherName) || focusPosition;
      const pair = axisForPair(focusName, otherName);
      const dir = pair.a === focusName ? pair.axis : { x: -pair.axis.x, z: -pair.axis.z };
      const shoulder = { x: other.x - dir.x * 0.34 + pair.perp.x * 0.34 * pair.side, z: other.z - dir.z * 0.34 + pair.perp.z * 0.34 * pair.side };
      target = { x: focusPosition.x, y: actorY + 1.42, z: focusPosition.z };
      camera = { x: shoulder.x, y: actorY + 1.5, z: shoulder.z };
      endCamera = { ...camera };
      track = { kind: "point", point: target };
    } else if (template === "two_shot" && mentioned.length >= 2) {
      const points = mentioned.map(name => positions.get(name)).filter(Boolean);
      const mid = points.reduce((sum, p) => ({ x: sum.x + p.x / points.length, z: sum.z + p.z / points.length }), { x: 0, z: 0 });
      const sep = points.reduce((max, p) => Math.max(max, ...points.map(q => distance(p, q))), 0.8);
      const pair = axisForPair(mentioned[0], mentioned[1]);
      const d = cameraDistance(startFocal, clamp((sep + 0.9) / aspect, 1.8, 5.2), aspect);
      target = { x: mid.x, y: actorY + 1.34, z: mid.z };
      camera = { x: mid.x + pair.perp.x * pair.side * d, y: actorY + 1.5, z: mid.z + pair.perp.z * pair.side * d };
      endCamera = { ...camera };
      track = { kind: "point", point: target };
    } else if (template === "follow" && motion) {
      const moveDir = norm(motion.to.x - motion.from.x, motion.to.z - motion.from.z);
      const side = { x: -moveDir.z, z: moveDir.x };
      const mid = { x: (motion.from.x + motion.to.x) / 2, z: (motion.from.z + motion.to.z) / 2 };
      const d = 3.1;
      camera = { x: mid.x + side.x * d, y: actorY + 1.55, z: mid.z + side.z * d };
      endCamera = { x: camera.x + (motion.to.x - motion.from.x) * 0.55, y: camera.y, z: camera.z + (motion.to.z - motion.from.z) * 0.55 };
      target = { x: mid.x, y: actorY + 1.35, z: mid.z };
      path = [camera, endCamera];
      track = { kind: "object", objectName: focusName };
    } else {
      const arcChanged = hasFramingArc(group, startFocal, endFocal);
      const subtle = weakMove(group, arcChanged);
      const startVisible = visibleHeightFor(startFocal, group.shotSize);
      let endVisible = visibleHeightFor(endFocal, group.endShotSize || group.shotSize);
      if (template === "push" && arcChanged) endVisible = Math.max(0.42, startVisible * 0.62);
      if (template === "pull" && arcChanged) endVisible = Math.max(endVisible, startVisible * 1.45);
      const d = cameraDistance(startFocal, startVisible, aspect);
      const dir = norm(camera.x - target.x, camera.z - target.z);
      camera = { x: target.x + dir.x * d, y: actorY + 1.52, z: target.z + dir.z * d };
      let endD = cameraDistance(endFocal, endVisible, aspect);
      if (subtle && (template === "push" || template === "pull")) {
        // 同景别、同焦段里的“缓推/缓拉”只保留轻微呼吸感，不能在 4–7 秒里持续大幅走位。
        endD = d + (template === "pull" ? 0.22 : -0.18);
      } else if (!arcChanged && (template === "push" || template === "pull")) {
        const maxMove = /缓慢|轻轻|微微|缓/.test(group.text || "") ? 0.28 : 0.48;
        endD = clamp(endD, d - maxMove, d + maxMove);
      }
      endCamera = { x: target.x + dir.x * endD, y: actorY + 1.52, z: target.z + dir.z * endD };
      if (template === "truck") {
        const right = { x: dir.z, z: -dir.x };
        endCamera.x += right.x * 0.55;
        endCamera.z += right.z * 0.55;
      }
      if (template === "pan") {
        const right = { x: dir.z, z: -dir.x };
        aimEnd = { x: target.x + right.x * 0.7, y: target.y, z: target.z + right.z * 0.7 };
      }
      if (distance(camera, endCamera) > 0.08) path = [camera, endCamera];
      track = { kind: "object", objectName: focusName };
    }

    camera.x = clamp(camera.x, -half - 0.35, half + 0.35);
    camera.z = clamp(camera.z, -half - 0.35, half + 0.35);
    if (endCamera) {
      endCamera.x = clamp(endCamera.x, -half - 0.35, half + 0.35);
      endCamera.z = clamp(endCamera.z, -half - 0.35, half + 0.35);
    }

    return {
      groupIndex,
      start: group.start,
      end: group.end,
      focusName,
      mentioned,
      template,
      reason,
      focal: Math.round(startFocal * 10) / 10,
      endFocal: Math.round(endFocal * 10) / 10,
      target: { x: round(target.x), y: round(target.y), z: round(target.z) },
      position: { x: round(camera.x), y: round(camera.y), z: round(camera.z) },
      endPosition: endCamera ? { x: round(endCamera.x), y: round(endCamera.y), z: round(endCamera.z) } : undefined,
      aimEnd: aimEnd ? { x: round(aimEnd.x), y: round(aimEnd.y), z: round(aimEnd.z) } : undefined,
      path: path?.map(p => ({ x: round(p.x), y: round(p.y), z: round(p.z) })),
      track,
      duration,
    };
  });

  const issues = [];
  if (!timeline.groups.length) issues.push("未解析出明确的 H3 [Shot] 时间组，将保留通用分镜结果。");
  for (const shot of shots) {
    if (!shot.focusName) issues.push(`${shot.start.toFixed(1)}–${shot.end.toFixed(1)}s 未匹配焦点角色。`);
    if (shot.position && Math.max(Math.abs(shot.position.x), Math.abs(shot.position.z)) > half + 0.2) {
      issues.push(`第${shot.groupIndex + 1}镜机位超出场景边界。`);
    }
    if (shot.focusName) {
      const p = positions.get(shot.focusName);
      if (p && distance(shot.position, p) < 0.42) issues.push(`第${shot.groupIndex + 1}镜相机距离角色过近，可能穿模。`);
    }
  }
  for (const move of moves) {
    const speed = distance(move.from, move.to) / Math.max(0.4, move.end - move.start);
    if (speed > 2.2) issues.push(`${move.actor}走位速度约 ${speed.toFixed(1)}m/s，超过慢走示意，需延长镜头或缩短距离。`);
  }
  for (const prop of props.slice(0, 8)) {
    if (!matchObject(furniture, prop.label)) issues.push(`道具「${prop.label}」缺少几何占位，应用时会由现有兜底补建。`);
  }

  return {
    version: VERSION,
    duration: timeline.duration,
    aspect,
    half,
    axis: { forward: viewForward, right: viewRight },
    center,
    actors: names.map(name => ({ name, position: positions.get(name) || center, facing: facing.get(name) || "" })),
    furniture: furniture.map(object => ({ id: object.id, name: object.name, position: vec(object.position.x, object.position.z) })),
    layoutMatches,
    moves,
    shots,
    issues: [...new Set(issues)].slice(0, 16),
  };
}

export function planSvgProjection(plan, width = 720, height = 420) {
  const pad = 34;
  const range = Math.max(2.2, plan.half + 0.7);
  const sx = (x) => pad + ((x + range) / (range * 2)) * (width - pad * 2);
  // SVG 上方为远景 z+，下方为前景 z-。
  const sy = (z) => pad + ((z + range) / (range * 2)) * (height - pad * 2);
  return { sx, sy, width, height };
}
