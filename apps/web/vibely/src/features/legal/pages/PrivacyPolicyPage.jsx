import React from 'react'
import { Link } from 'react-router-dom'
import { PolicyPage, termsPath } from '@/features/legal/components/PolicyPage.jsx'

const sections = [
  { id: 'stored-data', title: '账号与功能数据', body: <>
    <p>站点保存账号名、密码哈希、你填写的资料和头像，以及作品、评论、互动、关注关系、私信和举报等业务记录。</p>
    <p>登录会话保存在当前浏览器标签页。系统通过访问来源实施限流，并用播放和互动记录生成作品分析与热榜。创作者仅能读取名下作品的分析。</p>
    <p>开播时由浏览器管理相机和麦克风权限。选择录制后，原始录制片段在直播录制卷保留 24 小时，生成的回放进入你的 Studio 草稿。</p>
  </> },
  { id: 'visibility', title: '访问权限', body: <>
    <p>公开作品可以被访客查看。开启私密账号后，作品访问受关注审批约束。分享私密作品依然会检查观看者权限。</p>
    <p>私信附件仅供能查看该消息的会话参与者下载。删除自己的会话历史会隐藏该账号看到的旧消息和附件。对方已收到的历史可继续保留。</p>
  </> },
  { id: 'account-controls', title: '导出、停用与删除', body: <>
    <p>在<Link to="/login?redirect_url=%2Fsettings" className="font-semibold text-rose-500 hover:underline">账号设置</Link>可下载 JSON。导出包括头像、资料、作品元数据、互动、自己发送的消息与附件元数据、举报和申诉记录。</p>
    <p>自助停用会撤销会话并隐藏主页和作品，原账号和密码可以恢复。永久删除会清理账号资料和作品，MinIO 作品版本在旧签名到期后清理。</p>
    <p>已发送的私信及附件会随对方的会话历史保留，账号显示为已删除。审核操作记录继续保留，曾用账号名通过哈希记录保留占用。</p>
  </> },
]

export function PrivacyPolicyPage() {
  return <PolicyPage title="MediaFlow 隐私与数据" sections={sections} related={{ path: termsPath, label: '使用规则' }} />
}
