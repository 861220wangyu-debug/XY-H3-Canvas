export function explainTaskError(jobKind: string | undefined, raw: string): string {
  const message = String(raw || '').trim()
  if (!/decoded .*frames|host RAM headroom/i.test(message)) return message

  const stage = /image/i.test(jobKind || '') ? '高清图片解码/保存' : '视频解码、封装或长帧缓冲'
  return [
    `主机内存（RAM）安全余量不足，拦截发生在${stage}阶段；这不是显存（VRAM）不足，也通常不是提示词、LoRA 或模型文件错误。`,
    '同一组参数此前能成功、现在失败，通常是连续生成后的缓存、其他程序占用或当前可用物理内存下降，不是参数必然不兼容。',
    '先重启 Tela 后端或画布释放生成进程缓存，并关闭浏览器、短视频、聊天软件等后台程序。',
    '溢出目录只能增加磁盘缓冲，不能替代物理内存；仍失败时降低图片百万像素/分辨率，视频则缩短时长、减少帧数或降低分辨率。',
    `引擎原始信息：${message}`
  ].join('\n')
}