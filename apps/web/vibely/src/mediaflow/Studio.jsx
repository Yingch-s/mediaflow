import React from 'react'
import { StudioLayout } from '@/features/studio/components/StudioLayout.jsx'
import { UploadRoute, WorksPage } from '@mediaflow/studio'
import './studio.css'

export function MediaFlowUploadPage() {
  return <StudioLayout active="upload" hidePageHeader>
    <div className="mediaflow-studio"><UploadRoute /></div>
  </StudioLayout>
}

export function MediaFlowPostsPage() {
  return <StudioLayout active="posts" hidePageHeader>
    <div className="mediaflow-studio"><WorksPage /></div>
  </StudioLayout>
}
