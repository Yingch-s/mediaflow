import { toQuery } from '@/shared/api/http.js'
import { ApiError, request } from '@mediaflow/api'
import { fileManifest, putSignedFile } from '@/mediaflow/uploadFiles.js'

const thread = (id) => '/chat/conversations/' + encodeURIComponent(id)
const action = (id, name, token, body) => request(thread(id) + '/' + name, { method: 'POST', body }, token)

export const chatApi = {
  getChatConversations: (token, { cursor, signal } = {}) => request('/chat/conversations' + toQuery({ cursor }), { signal }, token),
  getChatConversation: (id, token, signal) => request(thread(id), { signal }, token),
  getChatUnreadCount: (token, signal) => request('/chat/unread-count', { signal }, token),
  createOrGetDirectConversation: (userId, token) => action('direct', encodeURIComponent(userId), token),
  getChatMessages: (id, token, { before, after, size = 50, signal } = {}) =>
    request(thread(id) + '/messages' + toQuery({ before, after, limit: size }), { signal }, token),
  sendChatMessage: (id, content, token, key = crypto.randomUUID()) =>
    request(thread(id) + '/messages', { method: 'POST', body: { content }, key }, token),
  markChatConversationRead: (id, token, through) => action(id, 'read', token, { through }),
  acceptChatMessageRequest: (id, token) => action(id, 'accept', token),
  rejectChatMessageRequest: (id, token) => action(id, 'reject', token),
  deleteChatConversation: (id, token) => action(id, 'delete', token),
  pinChatConversation: (id, token) => action(id, 'pin', token),
  unpinChatConversation: (id, token) => action(id, 'unpin', token),
  muteChatConversation: (id, token) => action(id, 'mute', token),
  unmuteChatConversation: (id, token) => action(id, 'unmute', token),
}

export async function sendChatAttachment(id, item, token) {
  const path = thread(id)
  const attempt = item.attempt
  const send = () => request(path + '/messages', { method: 'POST',
    body: { attachmentId: attempt.grant.id }, key: attempt.messageKey }, token)

  if (attempt.uploaded) {
    // Try the original message first. A response may have been lost even after the transaction committed.
    try {
      return await send()
    } catch (failure) {
      if (failure.code === 'object_missing') {
        attempt.uploaded = false
      } else if (failure.code === 'attachment_expired'
          || (failure.status === 404 && Date.parse(attempt.grant.expiresAt) <= Date.now())) {
        attempt.grant = null
        attempt.uploaded = false
        attempt.uploadKey = crypto.randomUUID()
      } else {
        throw failure
      }
    }
  }

  if (attempt.grant && Date.parse(attempt.grant.expiresAt) <= Date.now()) {
    attempt.grant = null
    attempt.uploadKey = crypto.randomUUID()
  }
  if (!attempt.grant) {
    attempt.manifest ??= { fileName: item.file.name, ...await fileManifest(item.file) }
    attempt.grant = await request(path + '/attachments', { method: 'POST', body: attempt.manifest, key: attempt.uploadKey }, token)
  }
  const upload = await putSignedFile(attempt.grant, item.file)
  if (!upload.ok) throw new ApiError(upload.status, 'attachment_upload_failed')
  attempt.uploaded = true
  return send()
}

export async function getChatAttachment(id, attachmentId, token, signal) {
  const response = await fetch('/api/v1' + thread(id) + '/attachments/' + encodeURIComponent(attachmentId), {
    headers: { Authorization: 'Bearer ' + token }, cache: 'no-store', signal,
  })
  if (!response.ok) {
    const failure = await response.json().catch(() => null)
    throw new ApiError(response.status, failure?.code ?? 'attachment_unavailable')
  }
  return response.blob()
}
