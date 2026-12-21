import { editorEvents } from '../../trumanmap/src/editorEvents';
import { isH3WornOrAppearance } from '../../trumanmap/src/h3ScriptAdapter';
import { matchSetTemplate } from '../../trumanmap/src/setTemplates';

const ALLOWED_ACTIONS = new Set([
  'editorSetTemplate',
  'editorWorld',
  'editorAddAssets',
  'editorObjects',
]);

const COLORS = ['#7dd3fc', '#f9a8d4', '#fde68a', '#86efac', '#c4b5fd', '#fdba74', '#93c5fd', '#fca5a5'];
const MOODS = new Set(['日戏', '黄昏', '夜戏', '阴天', '雨夜']);

function clampNumber(value, min, max, fallback) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

function extractJson(text) {
  const raw = String(text || '').trim();
  if (!raw) throw new Error('H3 模型没有返回内容');
  const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const body = fenced?.[1]?.trim() || raw;
  try {
    return JSON.parse(body);
  } catch {
    const start = body.indexOf('{');
    const end = body.lastIndexOf('}');
    if (start >= 0 && end > start) return JSON.parse(body.slice(start, end + 1));
    throw new Error('H3 模型返回的导演计划不是有效 JSON');
  }
}

function compactState(state) {
  return {
    objectCount: state?.objectCount ?? 0,
    objects: (state?.objects ?? []).slice(0, 140).map((o) => ({
      id: o.id,
      name: o.name,
      asset: o.asset,
      shape: o.shape,
      at: o.at,
      facing: o.facing,
    })),
  };
}

function normalizeSemantic(value) {
  const characters = Array.isArray(value?.characters)
    ? value.characters.slice(0, 12).map((c, i) => ({
        name: String(c?.name || `角色${i + 1}`).slice(0, 40),
        color: COLORS[i % COLORS.length],
        x: clampNumber(c?.x, -8, 8, (i % 3 - 1) * 1.4),
        z: clampNumber(c?.z, -8, 8, 0),
        rotationY: clampNumber(c?.rotationY, -360, 360, 0),
      }))
    : [];

  const cleanQueries = (arr, max = 8) =>
    [...new Set((Array.isArray(arr) ? arr : []).map((x) => String(x || '').trim()).filter(Boolean))].slice(0, max);
  const physicalQueries = (arr, max = 10) => cleanQueries(arr, max).filter((x) => !isH3WornOrAppearance(x));

  return {
    summary: String(value?.summary || '').slice(0, 1200),
    mood: MOODS.has(value?.mood) ? value.mood : null,
    templateQueries: cleanQueries(value?.templateQueries, 3),
    assetQueries: physicalQueries([...(value?.propQueries || []), ...(value?.assetQueries || [])], 10),
    characters,
    missingProps: physicalQueries(value?.missingProps, 10),
  };
}

function isPersonItem(item) {
  const asset = String(item?.asset || '');
  return asset === 'riggedPerson' || asset === 'person' || /person/i.test(asset);
}

function vector2(value, fallback) {
  if (!value || typeof value !== 'object') return fallback;
  const x = clampNumber(value.x ?? value.leftRight, -12, 12, fallback?.x ?? 0);
  const z = clampNumber(value.z ?? value.depth ?? value.forwardBack, -12, 12, fallback?.z ?? 0);
  const y = Number(value.y);
  return { x, z, ...(Number.isFinite(y) ? { y } : {}) };
}

function normalizeAddItem(raw, index, semantic) {
  const asset = String(raw?.asset ?? raw.assetId ?? raw.id ?? raw.query ?? '').trim();
  if (!asset) return null;
  const named = semantic?.characters?.find((c) => c.name === raw.name) || semantic?.characters?.[index];
  const sourcePosition = raw.position ?? (raw.x !== undefined || raw.z !== undefined ? raw : null);
  const position = sourcePosition
    ? vector2(sourcePosition, named)
    : named ? { x: named.x, z: named.z } : undefined;
  const item = { asset };
  if (raw.name || named?.name) item.name = String(raw.name || named.name).slice(0, 160);
  if (position) item.position = position;
  const rotation = raw.rotationY ?? raw.rotation?.y ?? raw.rotation;
  if (rotation !== undefined && Number.isFinite(Number(rotation))) {
    item.rotation = clampNumber(rotation, -3600, 3600, 0);
  }
  if (raw.count !== undefined) item.count = clampNumber(raw.count, 1, 20, 1);
  return item;
}

function normalizeObjectItem(raw) {
  const target = String(raw?.target ?? raw.id ?? raw.objectId ?? raw.name ?? '').trim();
  if (!target) return null;
  const item = { target };
  if (raw.name !== undefined) item.name = String(raw.name).slice(0, 160);
  if (typeof raw.visible === 'boolean') item.visible = raw.visible;
  if (typeof raw.gravity === 'boolean') item.gravity = raw.gravity;
  if (typeof raw.color === 'string' && /^#[\da-f]{6}$/i.test(raw.color)) item.color = raw.color;
  if (raw.position || raw.x !== undefined || raw.z !== undefined) {
    const p = raw.position ?? raw;
    item.position = {};
    if (p.x !== undefined) item.position.x = clampNumber(p.x, -12, 12, 0);
    if (p.z !== undefined) item.position.z = clampNumber(p.z, -12, 12, 0);
    if (p.y !== undefined && Number.isFinite(Number(p.y))) item.position.y = Number(p.y);
  }
  const rotationY = raw.rotationY ?? raw.rotation?.y;
  if (rotationY !== undefined && Number.isFinite(Number(rotationY))) {
    item.rotation = { y: clampNumber(rotationY, -3600, 3600, 0) };
  }
  if (raw.scale !== undefined) item.scale = raw.scale;
  if (raw.height !== undefined && Number.isFinite(Number(raw.height))) item.height = Number(raw.height);
  return item;
}

function normalizeArgs(tool, rawArgs, semantic) {
  const args = rawArgs && typeof rawArgs === 'object' ? rawArgs : {};

  if (tool === 'editorSetTemplate') {
    return { template: String(args.template ?? args.templateId ?? args.id ?? args.name ?? '').trim() };
  }

  if (tool === 'editorWorld') {
    const mood = args.mood ?? args.timeMood;
    return MOODS.has(mood) ? { mood } : {};
  }

  if (tool === 'editorAddAssets') {
    const rawItems = Array.isArray(args.items)
      ? args.items
      : args.asset || args.assetId
        ? [args]
        : [];
    const items = rawItems.map((item, index) => normalizeAddItem(item, index, semantic)).filter(Boolean);
    return { items };
  }

  if (tool === 'editorObjects') {
    const action = ['edit', 'remove', 'duplicate', 'group', 'ungroup', 'renameGroup', 'replace'].includes(args.action)
      ? args.action
      : args.items || args.target || args.targets ? 'edit' : undefined;
    if (!action) return {};
    const normalized = { action };
    if (Array.isArray(args.targets)) normalized.targets = args.targets.map(String).filter(Boolean).slice(0, 500);
    if (args.target && !normalized.targets?.length) normalized.targets = [String(args.target)];
    if (Array.isArray(args.items)) {
      normalized.items = args.items.map(normalizeObjectItem).filter(Boolean).slice(0, 200);
    } else if (action === 'edit') {
      const one = normalizeObjectItem(args);
      if (one) normalized.items = [one];
    }
    if (args.asset) normalized.asset = String(args.asset);
    if (args.group) normalized.group = String(args.group);
    if (args.name) normalized.name = String(args.name).slice(0, 40);
    return normalized;
  }

  return args;
}

function sanitizeActions(actions, semantic) {
  if (!Array.isArray(actions)) return [];

  return actions.slice(0, 30).map((action) => {
    const tool = action?.tool || action?.name;
    const rawArgs = action?.args ?? action?.parameters ?? {};
    if (!ALLOWED_ACTIONS.has(tool)) {
      return { tool: String(tool || 'unknown'), invalid: true, error: `H3 静态模式不允许执行 ${tool}` };
    }

    const normalized = normalizeArgs(tool, rawArgs, semantic);
    const schema = editorEvents[tool]?.parameters;
    const parsed = schema ? schema.safeParse(normalized) : { success: true, data: normalized };
    if (!parsed.success) {
      const error = parsed.error.issues.slice(0, 3)
        .map(issue => `${issue.path.join('.') || '参数'} ${issue.message}`)
        .join('；');
      return { tool, invalid: true, error };
    }
    return { tool, args: parsed.data };
  });
}

export function createH3DirectorBridge({ rpc, studioRef, getContext, getDocument }) {
  async function llmJson(system, user, signal) {
    signal?.throwIfAborted();
    const result = await rpc('h3:llm-complete', {
      args: { system, user, json: true, temperature: 0.25, maxTokens: 6000 },
    });
    signal?.throwIfAborted();
    return extractJson(result?.text);
  }

  async function callStudio(name, args) {
    const studio = studioRef.value;
    if (!studio?.runHostEvent) throw new Error('预演台尚未准备完成');
    return studio.runHostEvent(name, args);
  }

  async function searchCatalog(semantic) {
    const queries = [...new Set([
      ...semantic.templateQueries,
      ...semantic.assetQueries,
    ])].slice(0, 10);

    const results = await Promise.all(queries.map(async (query) => {
      try {
        const res = await callStudio('editorFindAssets', { query, limit: 12 });
        return { query, assets: res.assets ?? [], templates: res.setTemplates ?? [] };
      } catch (error) {
        return { query, assets: [], templates: [], error: error instanceof Error ? error.message : String(error) };
      }
    }));

    if (semantic.characters.length) {
      const people = await callStudio('editorFindAssets', { query: 'riggedPerson', limit: 5 }).catch(() => null);
      if (people) results.unshift({ query: 'riggedPerson', assets: people.assets ?? [], templates: [] });
    }
    return results;
  }

  async function analyze(request, state, context, signal) {
    const system = `你是 H3 分镜预演台的静态美术导演。只输出 JSON，不输出 Markdown。
当前模式只生成静态白模场景、角色初始站位和道具检索计划；禁止生成走位、表演、运镜、镜头关键帧或时间轴动画。
H3 提示词可能是中文、英文或中英混合，包含 subject_definitions、summary、retention_analysis、detailed_description、时间码和 <d> 对白。你需要忽略视频生成参数，提取场景、角色、关键道具、时间氛围和初始空间关系。
角色参考图不会变成真实 3D 外观，只能创建同名白模；不要声称还原五官或服装。
角色穿着的羽绒服、外套、裙装、围巾、帽子、鞋靴，以及发型、五官、妆容都不是道具；只有被拿取、递送、打开、掉落或作为场景陈设的物品才进入 keyProps / assetQueries / missingProps。
JSON 字段：summary(string), mood("日戏"|"黄昏"|"夜戏"|"阴天"|"雨夜"|null), templateQueries(string[]), assetQueries(string[]), characters([{name,x,z,rotationY}]), keyProps([{query,name,x,z}]), missingProps(string[])。
坐标单位米，房间中心约为原点，观众/主机位通常在 +Z；两人对话通常相距 1.5 到 2.5 米。无法判断坐标时给 0 或小幅左右分布。`;

    const user = `镜头标题：${context.shotTitle || ''}
时长：${context.duration || ''} 秒；画幅：${context.aspect || ''}
H3 分镜原文：
${String(context.prompt || '').slice(0, 10000)}

当前场景状态：
${JSON.stringify(state).slice(0, 12000)}

用户本轮要求：
${request}

如果当前场景已有物体，不要要求整套模板重建；只提取需要增量添加或修改的内容。若用户只是移动/改名/改时间，也按上述结构返回，查询数组可以为空。`;

    return normalizeSemantic(await llmJson(system, user, signal));
  }

  async function planActions(request, state, semantic, catalog, signal) {
    const empty = (state.objectCount ?? 0) === 0;
    const system = `你是 TrumanMap 白模预演台的执行规划器。只输出 JSON：{"summary":string,"actions":[]}。
只能使用这些工具：editorSetTemplate、editorWorld、editorAddAssets、editorObjects。
- editorSetTemplate 只能在场景为空且模板确实匹配时调用；当前非空时禁止套模板。
- editorWorld 只用于 mood。
- editorAddAssets 的 asset 必须来自检索结果中的真实 id；主角使用 riggedPerson，普通群演使用 person。每项可给 name、position{x,z}、rotation（角度）。
- editorObjects 用于按已有物体 id 改名、移动、旋转、改色；action 用 edit，items 中 target 填 id。除非用户明确要求删除，否则不要删除或替换物体。
- 禁止输出镜头、分镜、表演、走位、导出、播放相关工具。
- 检索不到同一种道具时不要用沾边素材硬凑；把它列入 missingProps，不生成该 action。
- 坐标必须是米制有限数，室内主要表演区控制在 x/z ±6 米。一次最多 24 个添加项。
- 不要生成动画 clips、tracks、cameras、shots。`;

    const user = `用户要求：${request}
当前精简场景：${JSON.stringify(state).slice(0, 10000)}
语义提取：${JSON.stringify(semantic)}
素材检索结果：${JSON.stringify(catalog).slice(0, 16000)}
场景是否为空：${empty}
请给出可顺序执行的 actions。若没有安全可执行的动作，返回空数组，并在 summary 说明需要用户手动补充什么。`;

    const raw = await llmJson(system, user, signal);
    return {
      summary: String(raw?.summary || semantic.summary || '').slice(0, 1600),
      actions: sanitizeActions(raw?.actions, semantic),
    };
  }

  async function colorCharacters(addedByItem, semantic) {
    const colorByName = new Map(semantic.characters.map((c) => [c.name, c.color]));
    const items = [];
    for (const entry of addedByItem) {
      if (!entry.person || !entry.id) continue;
      const color = colorByName.get(entry.name) || COLORS[items.length % COLORS.length];
      items.push({ target: entry.id, color });
    }
    if (!items.length) return;
    await callStudio('editorObjects', { action: 'edit', items }).catch(() => undefined);
  }

  async function executeStaticBuild(semantic, context, onStatus) {
    const executed = [];
    const failures = [];
    const addedPeople = [];

    const template = matchSetTemplate(`${context.shotTitle || ''}\n${context.prompt || ''}`);
    if (template?.id) {
      try {
        onStatus?.(`套用${template.name}模板`);
        await callStudio('editorSetTemplate', { template: template.id });
        executed.push(`场景模板：${template.name}`);
      } catch (error) {
        failures.push(`场景模板：${error instanceof Error ? error.message : String(error)}`);
      }
    }

    if (semantic.mood) {
      try {
        await callStudio('editorWorld', { mood: semantic.mood });
        executed.push(`氛围：${semantic.mood}`);
      } catch (error) {
        failures.push(`氛围：${error instanceof Error ? error.message : String(error)}`);
      }
    }

    if (semantic.characters.length) {
      try {
        onStatus?.('放置命名白模角色');
        const result = await callStudio('editorAddAssets', {
          items: semantic.characters.map((c) => ({
            asset: 'riggedPerson',
            name: c.name,
            position: { x: c.x, z: c.z },
            rotation: c.rotationY,
          })),
        });
        (result?.added ?? []).forEach((added, index) => {
          const expected = semantic.characters[index];
          addedPeople.push({ id: added.id, name: added.name || expected?.name, person: true });
        });
        executed.push(`角色站位：${semantic.characters.map((c) => c.name).join('、')}`);
      } catch (error) {
        failures.push(`角色：${error instanceof Error ? error.message : String(error)}`);
      }
    }

    if (addedPeople.length) await colorCharacters(addedPeople, semantic);
    await new Promise((resolve) => setTimeout(resolve, 300));

    const props = semantic.assetQueries.filter(Boolean).slice(0, 8);
    const notes = [];
    if (!template?.id) notes.push('未匹配到整套场景模板，可在左侧素材面板手动搭景，或继续用对话补充家具。');
    if (props.length) notes.push(`请核对特殊道具是否需要手动添加：${props.join('、')}；模板通常已包含沙发、桌椅等大件。`);
    if (failures.length) notes.push(`部分操作未执行：${failures.slice(0, 4).join('；')}`);

    return {
      summary: [
        executed.length ? `已生成静态白模初稿：${executed.join('；')}。` : '未能自动放置场景或角色。',
        '未生成走位、运镜、镜头或表演关键帧，可手动 K 帧。',
        ...notes,
      ].join('\n'),
      changed: executed.length > 0,
    };
  }

  async function run(request, { signal, onStatus } = {}) {
    try {
      onStatus?.('读取预演台当前物体');
      await studioRef.value?.hostReady?.();
      const state = compactState(await callStudio('editorState', { objects: true }));
      const context = getContext();

      onStatus?.('理解 H3 分镜与修改要求');
      const semantic = await analyze(request, state, context, signal);

      const buildIntent = /搭建|搭景|布置|导入.{0,12}分镜|识别.{0,12}分镜|按.{0,20}分镜|生成.{0,12}场景/.test(request);
      if (buildIntent && state.objectCount === 0) {
        return await executeStaticBuild(semantic, context, onStatus);
      }

      onStatus?.('检索 TrumanMap 内置素材');
      const catalog = await searchCatalog(semantic);

      onStatus?.('生成静态搭景操作');
      const plan = await planActions(request, state, semantic, catalog, signal);

      const executed = [];
      const failures = [];
      const addedPeople = [];

      for (const action of plan.actions.slice(0, 30)) {
        signal?.throwIfAborted();
        if (action.invalid) {
          failures.push(`${action.tool}: ${action.error}`);
          continue;
        }
        try {
          onStatus?.(`执行 ${action.tool}`);
          const result = await callStudio(action.tool, action.args);
          executed.push(action.tool);

          if (action.tool === 'editorAddAssets' && Array.isArray(result?.added)) {
            const requestItems = action.args.items ?? [];
            result.added.forEach((added, index) => {
              const source = requestItems[index];
              if (source && isPersonItem(source)) {
                addedPeople.push({ id: added.id, name: added.name || source.name, person: true });
              }
            });
          }
        } catch (error) {
          failures.push(`${action.tool}: ${error instanceof Error ? error.message : String(error)}`);
        }
      }

      if (addedPeople.length) await colorCharacters(addedPeople, semantic);

      // 检索不到的关键道具不阻塞预演：用基础几何体占位，名称保留语义，方便后续手动替换。
      const geometryProps = semantic.missingProps.slice(0, 10);
      if (geometryProps.length) {
        try {
          const items = geometryProps.map((name, index) => {
            const angle = -Math.PI * 0.35 + index * 0.22;
            const radius = 2.2 + (index % 3) * 0.45;
            return {
              asset: /(杯|瓶|罐|筒|伞|树干)/.test(name) ? 'cylinder' : 'box',
              name: `${name}（几何占位）`,
              position: { x: Math.sin(angle) * radius, z: -Math.cos(angle) * radius },
            };
          });
          await callStudio('editorAddAssets', { items });
          executed.push(`几何占位道具：${geometryProps.join('、')}`);
        } catch (error) {
          failures.push(`几何占位：${error instanceof Error ? error.message : String(error)}`);
        }
      }

      await new Promise((resolve) => setTimeout(resolve, 300));
      const missing = semantic.missingProps.length ? `已用几何体占位：${semantic.missingProps.join('、')}。` : '';
      const failed = failures.length ? `部分操作未执行：${failures.slice(0, 4).join('；')}` : '';
      const done = executed.length ? `已完成 ${[...new Set(executed)].join('、')}。` : '没有可自动执行的安全改动。';
      return {
        summary: [plan.summary, done, missing, failed].filter(Boolean).join('\n'),
        changed: executed.length > 0,
      };
    } catch (error) {
      if (signal?.aborted) throw error;
      console.warn('[H3 director]', error);
      return {
        summary: `H3 导演计划未能执行：${error instanceof Error ? error.message : String(error)}。请换更具体的修改指令，或手动调整场景。`,
        changed: false,
      };
    }
  }

  return { run };
}
