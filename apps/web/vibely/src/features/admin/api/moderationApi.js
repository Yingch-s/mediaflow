import { useEffect, useState } from 'react'
import { request } from '@mediaflow/api'
import { toQuery } from '@/shared/api/http.js'
import { useAuth } from '@/features/auth/hooks/useAuth.js'

export const pageSize = 20
export const adminListPath = (path, filters) => path + toQuery({ ...filters, size: pageSize })
export const adminAction = (token, path, body) => request(path, { method: 'POST', body }, token)

export function moderationError(error) {
  switch (error?.code) {
    case 'publication_changed': return '这次发布已结束。请核对作品的当前状态。'
    case 'report_resolved': return '这条举报已经处理，请刷新列表。'
    case 'appeal_closed': return '这条申诉已经结束，请刷新列表。'
    case 'moderation_changed': return '记录刚刚发生变化，请刷新后再操作。'
    case 'protected_account': return '管理员账号受保护。'
    case 'invalid_request': return '请核对操作条件及说明。'
    default: return error?.status === 404 ? '该记录已不可用。' : '暂时无法完成请求，请重试。'
  }
}

export function useAdminRecord(path) {
  const { token } = useAuth()
  const [refresh, setRefresh] = useState(0)
  const [result, setResult] = useState(null)
  useEffect(() => {
    if (!token || !path) return
    const controller = new AbortController()
    request(path, { signal: controller.signal }, token).then(value => {
      if (!controller.signal.aborted) setResult({ path, refresh, token, value })
    }).catch(error => {
      if (!controller.signal.aborted) setResult({ path, refresh, token, error: moderationError(error) })
    })
    return () => controller.abort()
  }, [path, refresh, token])
  const current = result?.path === path && result.refresh === refresh && result.token === token ? result : null
  return { value: current?.value, error: current?.error, busy: Boolean(token && path && !current),
    reload: () => setRefresh(value => value + 1) }
}
