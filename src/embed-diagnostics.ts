// 保持无依赖：端点不可用时，通知、健康记录和 doctor 都必须能离线给出相同判断。
export function isModelLoading(status: number, body: string): boolean {
  if (status !== 503) return false
  try {
    const error = JSON.parse(body)?.error
    return error?.type === 'unavailable_error' && error.message === 'Loading model'
  } catch {
    return false
  }
}

export const LOADING_CONTEXT = ' after embed-http-503: Loading model'

export function embedFailureHint(reason: string): string | undefined {
  const message = reason.replace(/^embed-failed: /, '')
  const timeout = message.startsWith('embed-timeout:')
  const prefix = 'embed-http-503: '
  if (
    (timeout && message.endsWith(LOADING_CONTEXT)) ||
    (message.startsWith(prefix) && isModelLoading(503, message.slice(prefix.length)))
  ) {
    return '端点已响应，但曾报告模型加载中。等加载完成后用新文本验证一次 /v1/embeddings，别连续重试。'
  }
  if (timeout) {
    return '请求超时。即使 /health 正常，也要核对 /v1/embeddings 耗时与服务端排队、取消记录。'
  }
  return undefined
}
