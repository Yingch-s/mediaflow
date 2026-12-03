import React from 'react'
import { useParams } from 'react-router-dom'
import { StudioAnalyticsWorkspace } from './StudioAnalyticsPage.jsx'

export function StudioVideoAnalyticsPage() {
  const { publicId } = useParams()
  return <StudioAnalyticsWorkspace key={publicId} videoId={publicId} />
}
