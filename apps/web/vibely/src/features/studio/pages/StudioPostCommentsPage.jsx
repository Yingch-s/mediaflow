import React from 'react'
import { useParams, useSearchParams } from 'react-router-dom'
import { StudioCommentWorkspace } from './StudioCommentsPage.jsx'

export function StudioPostCommentsPage() {
  const { publicId } = useParams()
  const [params] = useSearchParams()
  const thread = params.get('thread') || undefined
  return <StudioCommentWorkspace key={publicId + ':' + (thread || '')} videoId={publicId} thread={thread} />
}
