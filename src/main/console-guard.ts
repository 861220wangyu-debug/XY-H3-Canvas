// 主进程日志只是诊断输出：以无控制台方式启动、或终端/父进程退出导致 stdout/stderr 管道断开时，
// console.* 可能抛 EPIPE。这里只吞掉“写日志失败”，不能让它变成未捕获异常把 Electron 主进程打崩。
const con = console as unknown as Record<string, (...args: unknown[]) => void>
for (const name of ['log', 'info', 'warn', 'error', 'debug', 'trace', 'dir'] as const) {
  const original = con[name].bind(console)
  con[name] = (...args: unknown[]) => {
    try {
      original(...args)
    } catch {
      /* stdout/stderr 已关闭或没有读端：丢弃这条诊断日志即可 */
    }
  }
}

// Node 的流写入同时可能异步 emit('error', EPIPE)；没有监听器同样会升级为未捕获异常。
for (const stream of [process.stdout, process.stderr]) {
  stream.on('error', () => {
    /* 日志管道断开不是业务错误，也不影响窗口、LLM 或本地生成任务 */
  })
}
