import { z } from 'zod';

export { z };

export function isBrowserAsrSupported() {
  return false;
}

export function createBrowserAsr() {
  throw new Error('H3 隔离宿主暂未接入语音识别');
}

export const nodeSkeleton = {
  name: 'NodeSkeletonShim',
  render() {
    return null;
  },
};

export function useNode() {
  throw new Error('H3 隔离宿主不使用 Toonflow Vue Flow 节点运行时');
}

export async function uploadNodeFile() {
  throw new Error('H3 隔离宿主尚未接入 Toonflow 工作区文件上传');
}

export default {
  z,
  isBrowserAsrSupported,
  createBrowserAsr,
  nodeSkeleton,
  useNode,
  uploadNodeFile,
};
