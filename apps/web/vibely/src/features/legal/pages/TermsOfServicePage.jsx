import React from 'react'
import { Link } from 'react-router-dom'
import { PolicyPage, privacyPath } from '@/features/legal/components/PolicyPage.jsx'

const sections = [
  { id: 'account', title: '账号使用', body: <p>请保护登录密码并管理自己的作品和会话。在公共设备使用后退出登录。在设置中可以修改密码、管理关注申请以及停用或删除账号。</p> },
  { id: 'posting', title: '发布与互动', body: <>
    <p>请只上传你有权使用的图片、音视频和附件。未经同意，请勿发布他人的个人信息或分享私密会话。</p>
    <p>请勿利用作品、评论、直播或私信进行骚扰、冒充、欺诈或垃圾推广。</p>
    <p>发布前可在 Studio 预览作品。公开账号的公开作品可通过 Feed、热榜、搜索或分享链接浏览。开启私密账号可限制作品的观看范围。</p>
  </> },
  { id: 'moderation', title: '举报与内容审核', body: <>
    <p>可在 Feed 举报视频或图文。管理员可以处理举报、下架作品或停用账号。下架后停止公开访问和签发新的媒体地址，已有签名按其有效期失效。</p>
    <p>账号被管理员停用后，可用原账号和密码<Link to="/account/appeal" className="font-semibold text-rose-500 hover:underline">提交或查询申诉</Link>。</p>
  </> },
  { id: 'reliability', title: '上传与读取限制', body: <p>站点对部分操作有频率和文件大小限制。上传失败时可在 Studio 重试，私信附件可在会话内重试。具体格式、上限和操作入口见<Link to="/support" className="font-semibold text-rose-500 hover:underline">帮助中心</Link>。</p> },
]

export function TermsOfServicePage() {
  return <PolicyPage title="MediaFlow 使用规则" sections={sections} related={{ path: privacyPath, label: '隐私与数据' }} />
}
