<script setup>
import { nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue';
import SceneStudio from '../../trumanmap/src/sceneStudio.vue';
import { createSceneDocument } from '../../trumanmap/src/sceneDocument';
import { downloadAsset, validateModel } from '../../trumanmap/src/assetLibrary';
import { resolveAssetModel } from '../../trumanmap/src/assetModelResolver';
import { renderModel } from '../../trumanmap/src/modelGeometry';
import { createH3DirectorBridge } from './h3DirectorBridge';

const EMBEDDED = window.parent !== window;
const SUPPORTED_FORMATS = new Set(['16:9', '9:16', '4:3', '2.39:1', '1.85:1']);

const document = shallowRef(createSceneDocument());
const upstreamText = ref('');
const shotContext = ref({});
const ready = ref(!EMBEDDED);
const bridgeError = ref('');
const studioRef = shallowRef(null);

const memoryModels = new Map();
const persistedPaths = new Set();
const pendingRpc = new Map();
let rpcSeq = 0;
let saveTimer = 0;
let saveChain = Promise.resolve();
let savePending = false;

function memoryPath(id) {
  // TrumanMap 工程校验要求 assets/ 内的相对 GLB 路径；二进制由 H3 工程文件桥持久化。
  return `assets/h3-memory/${id}.glb`;
}

function storeBuffer(path, buffer) {
  memoryModels.set(path, buffer);
}

function toArrayBuffer(data) {
  if (data instanceof ArrayBuffer) return data;
  if (ArrayBuffer.isView(data)) {
    return data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength);
  }
  if (data && typeof data === 'object' && data.type === 'Buffer' && Array.isArray(data.data)) {
    return Uint8Array.from(data.data).buffer;
  }
  throw new Error('模型二进制格式无效');
}

function parentRpc(type, payload = {}) {
  if (!EMBEDDED) return Promise.reject(new Error('独立预览页不支持 H3 文件桥'));
  const id = `rpc_${Date.now()}_${++rpcSeq}`;
  return new Promise((resolve, reject) => {
    pendingRpc.set(id, { resolve, reject });
    window.parent.postMessage({ type, id, ...payload }, '*');
  });
}

const h3Director = createH3DirectorBridge({
  rpc: parentRpc,
  studioRef,
  getContext: () => shotContext.value,
  getDocument: () => document.value,
});

const h3Models = Object.freeze([
  {
    providerId: 'h3',
    modelId: 'current',
    providerLabel: 'H3 画布模型',
    label: 'H3 当前文本模型',
  },
]);

async function generateText({ systemPrompt, prompt, images, signal }) {
  const result = await parentRpc('h3:llm-complete', {
    args: { system: systemPrompt, user: prompt, images: Array.isArray(images) ? images : undefined, temperature: 0.2, maxTokens: 4000 },
  });
  signal?.throwIfAborted();
  return result?.text ?? '';
}

async function generateAi(input) {
  const request = String(input.userPrompt || input.prompt || '').trim();
  if (!request) throw new Error('请输入要调整的预演内容');

  input.onStatus?.('连接 H3 导演模型');
  const result = await h3Director.run(request, {
    signal: input.signal,
    onStatus: (message) => {
      input.onStatus?.(message);
      input.onProgress?.({ type: 'status', message });
    },
  });

  await nextTick();
  const latest = document.value;
  return {
    document: latest,
    summary: result.summary || '已完成静态预演调整。',
    changed: result.changed,
  };
}

function collectReferencedPaths(root) {
  const paths = new Set();
  const seen = new WeakSet();
  const walk = (value) => {
    if (!value || typeof value !== 'object') return;
    if (seen.has(value)) return;
    seen.add(value);
    if (typeof value.path === 'string' && value.path.startsWith('assets/')) paths.add(value.path);
    for (const child of Object.values(value)) walk(child);
  };
  walk(root);
  return [...paths];
}

async function collectFilesForSave() {
  const paths = collectReferencedPaths(document.value);
  const files = [];
  for (const path of paths) {
    if (persistedPaths.has(path) || !memoryModels.has(path)) continue;
    files.push({ path, data: memoryModels.get(path) });
  }
  return files;
}

async function persistNow() {
  if (!EMBEDDED) {
    downloadJson();
    return;
  }

  const files = await collectFilesForSave();
  const result = await parentRpc('h3:save', {
    document: JSON.parse(JSON.stringify(document.value)),
    files,
  });
  if (!result?.ok) throw new Error(result?.error || 'H3 场景保存失败');
  for (const file of files) persistedPaths.add(file.path);
  savePending = false;
}

function scheduleSave() {
  if (!EMBEDDED) {
    downloadJson();
    return;
  }
  window.clearTimeout(saveTimer);
  savePending = true;
  saveTimer = window.setTimeout(() => {
    saveChain = saveChain.then(persistNow).catch((error) => {
      bridgeError.value = error instanceof Error ? error.message : String(error);
      window.parent.postMessage({ type: 'h3:save-error', error: bridgeError.value }, '*');
    });
  }, 700);
}

async function flushSave() {
  window.clearTimeout(saveTimer);
  await saveChain;
  await persistNow();
}

function flushSaveBeforeUnload() {
  if (!EMBEDDED || !savePending) return;
  const { projectId, shotId } = shotContext.value;
  const saveSync = window.api?.truman?.saveSceneSync;
  if (!projectId || !shotId || typeof saveSync !== 'function') return;
  try {
    saveSync(projectId, shotId, {
      document: JSON.parse(JSON.stringify(document.value)),
      files: [],
    });
    savePending = false;
  } catch {
    // 同步落盘只用于窗口关闭/刷新的最后兜底；常规保存仍走异步文件桥并展示错误。
  }
}

watch(document, () => {
  if (ready.value) scheduleSave();
});

async function loadModel(asset) {
  if (asset.path && memoryModels.has(asset.path)) {
    return memoryModels.get(asset.path);
  }

  if (EMBEDDED && typeof asset.path === 'string' && asset.path.startsWith('assets/')) {
    const result = await parentRpc('h3:read-asset', { path: asset.path });
    if (result?.ok && result.data) {
      const buffer = toArrayBuffer(result.data);
      storeBuffer(asset.path, buffer);
      persistedPaths.add(asset.path);
      return buffer;
    }
  }

  const model = resolveAssetModel(asset);
  if (model) {
    const file = await renderModel(model);
    const buffer = await file.arrayBuffer();
    if (asset.path) storeBuffer(asset.path, buffer);
    return buffer;
  }

  if (asset.url) {
    const buffer = await downloadAsset(asset);
    if (asset.path) storeBuffer(asset.path, buffer);
    return buffer;
  }

  throw new Error(`H3 文件桥找不到模型内容：${asset.name ?? asset.id}`);
}

async function prepareAsset(asset, signal) {
  if (asset.kind === 'primitive' || asset.path) return { ...asset };

  const model = resolveAssetModel(asset);
  if (model) {
    const file = await renderModel(model, signal);
    const buffer = await file.arrayBuffer();
    const path = memoryPath(asset.id);
    storeBuffer(path, buffer);
    return { ...asset, path, bytes: buffer.byteLength, normalize: false };
  }

  if (asset.url) {
    const buffer = await downloadAsset(asset, signal);
    const path = memoryPath(asset.id);
    storeBuffer(path, buffer);
    const { url: _url, ...stored } = asset;
    return { ...stored, path, bytes: buffer.byteLength };
  }

  return { ...asset };
}

async function importModel(file) {
  if (!/\.glb$/i.test(file.name) || file.size > 100 * 1024 * 1024) {
    throw new Error('请选择不超过 100 MB 的自包含 GLB 模型');
  }

  const buffer = await file.arrayBuffer();
  validateModel(buffer);

  const id = crypto.randomUUID();
  const path = memoryPath(id);
  storeBuffer(path, buffer);

  return {
    id,
    name: file.name.replace(/\.glb$/i, '').slice(0, 160) || '模型',
    category: '本地',
    kind: 'model',
    path,
    bytes: buffer.byteLength,
  };
}

function downloadJson() {
  const blob = new Blob([JSON.stringify(document.value, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const anchor = window.document.createElement('a');
  anchor.href = url;
  anchor.download = `truman-scene-${Date.now()}.json`;
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function buildUpstreamText(context = {}) {
  const lines = [];
  if (context.shotTitle) lines.push(`镜头：${context.shotTitle}`);
  if (context.duration) lines.push(`时长：${context.duration}s`);
  if (context.fps) lines.push(`帧率：${context.fps}fps`);
  if (context.aspect) lines.push(`画幅：${context.aspect}`);
  if (context.prompt) lines.push('', context.prompt);
  return lines.join('\n');
}

function applyInit(payload = {}) {
  const context = payload.context ?? {};
  shotContext.value = context;
  if (payload.document && typeof payload.document === 'object') {
    document.value = payload.document;
  } else {
    const next = createSceneDocument();
    const format = SUPPORTED_FORMATS.has(context.aspect) ? context.aspect : '9:16';
    next.film = { ...(next.film ?? {}), format };
    document.value = next;
  }

  // 分镜工作台的画幅是本镜提交参数，打开预演台时以它为准。
  const format = SUPPORTED_FORMATS.has(context.aspect) ? context.aspect : null;
  if (format) document.value.film = { ...(document.value.film ?? {}), format };

  upstreamText.value = buildUpstreamText(context);
  ready.value = true;
}

function handleParentMessage(event) {
  if (event.source !== window.parent) return;
  const msg = event.data;
  if (!msg || typeof msg !== 'object') return;

  if (msg.type === 'h3:init') {
    applyInit(msg);
    return;
  }

  if (msg.type === 'h3:response' && msg.id && pendingRpc.has(msg.id)) {
    const pending = pendingRpc.get(msg.id);
    pendingRpc.delete(msg.id);
    if (msg.ok) pending.resolve(msg.data);
    else pending.reject(new Error(msg.error || 'H3 文件桥调用失败'));
  }
}

function handleSave() {
  scheduleSave();
  return true;
}

async function handleClose() {
  if (!EMBEDDED) return;
  try {
    await flushSave();
    window.parent.postMessage({ type: 'h3:close', ok: true }, '*');
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    bridgeError.value = message;
    window.parent.postMessage({ type: 'h3:close', ok: false, error: message }, '*');
  }
}

async function chooseAssetFolder(defaultName) {
  return String(defaultName || 'h3-truman-export').slice(0, 120);
}

async function exportAssets(folder, entries) {
  const files = [];
  for (const entry of entries ?? []) {
    if (!entry?.path || !entry?.file) continue;
    files.push({ path: entry.path, data: await entry.file.arrayBuffer() });
  }
  if (!files.length) throw new Error('没有可导出的文件');
  const result = await parentRpc('h3:export-bundle', { folder, files });
  if (!result?.ok) throw new Error(result?.error || '导出到 H3 项目失败');
  return result.folder;
}

onMounted(() => {
  window.addEventListener('message', handleParentMessage);
  window.addEventListener('pagehide', flushSaveBeforeUnload);
  if (EMBEDDED) window.parent.postMessage({ type: 'h3:ready' }, '*');
  else applyInit();
});

onBeforeUnmount(() => {
  window.removeEventListener('message', handleParentMessage);
  window.removeEventListener('pagehide', flushSaveBeforeUnload);
  window.clearTimeout(saveTimer);
  for (const pending of pendingRpc.values()) pending.reject(new Error('预演台已关闭'));
  pendingRpc.clear();
});
</script>

<template>
  <div class="h3-truman-island">
    <SceneStudio
      v-if="ready"
      ref="studioRef"
      :model-value="document"
      :load-model="loadModel"
      :prepare-asset="prepareAsset"
      :import-model="importModel"
      :export-assets="exportAssets"
      :choose-asset-folder="chooseAssetFolder"
      :upstream-text="upstreamText"
      :film-seconds="Number(shotContext.duration) > 0 ? Number(shotContext.duration) : undefined"
      :h3-scene-hint="shotContext.sceneHint || ''"
      :h3-reference-image="shotContext.referenceImage || ''"
      :ai-models="h3Models"
      :models-loading="false"
      :generate-ai="generateAi"
      :generate-text="generateText"
      @update:model-value="document = $event"
      @save="handleSave"
      @close="handleClose"
    />
    <div v-else class="h3-truman-loading">正在连接 H3 分镜工程…</div>
    <div v-if="bridgeError" class="h3-truman-error" :title="bridgeError">保存异常：{{ bridgeError }}</div>
  </div>
</template>

<style scoped>
.h3-truman-island {
  position: fixed;
  inset: 0;
  width: 100vw;
  height: 100vh;
  overflow: hidden;
  background: #111418;
}

.h3-truman-loading {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  color: rgba(255, 255, 255, 0.58);
  font-size: 13px;
}

.h3-truman-error {
  position: absolute;
  left: 12px;
  bottom: 12px;
  z-index: 20;
  max-width: min(560px, calc(100vw - 24px));
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  border: 1px solid rgba(251, 113, 133, 0.35);
  border-radius: 8px;
  background: rgba(80, 18, 28, 0.92);
  padding: 7px 10px;
  color: #fecdd3;
  font-size: 11px;
}
</style>
