import React from 'react'
import { Navigate, Route, Routes, useSearchParams } from 'react-router-dom'
import { MoveRoute, StudioLogin } from '@/mediaflow/RouteStatus.jsx'
import { AdminRoute, AuthenticatedHomeRedirect, UserOnlyRoute } from '@/app/guards/AdminRoute.jsx'
import { GuestAuthModal } from '@/features/auth/components/GuestAuthModal.jsx'
import { GuestAuthUiProvider, RedirectToHomeLogin } from '@/features/auth/store/GuestAuthUiContext.jsx'
import { lazyWithChunkRetry } from '@/shared/utils/lazyWithChunkRetry.js'
import { resolveSafeLoginRedirect } from '@/features/auth/utils/loginRedirect.js'

function lazyNamed(loader, exportName) {
  return lazyWithChunkRetry(() =>
    loader().then((module) => ({ default: module[exportName] })),
  )
}

function SignupFinished({ isAdmin }) {
  const [params] = useSearchParams()
  const destination = isAdmin ? '/admin/monitor' : resolveSafeLoginRedirect(params) || '/profile'
  return <Navigate to={destination} replace />
}

const SignupPage = lazyNamed(() => import('@/features/auth/pages/SignupPage.jsx'), 'SignupPage')
const MediaFlowSignup = lazyNamed(() => import('@/mediaflow/Signup.jsx'), 'MediaFlowSignup')
const LoginPage = lazyNamed(() => import('@/features/auth/pages/LoginPage.jsx'), 'LoginPage')
const AccountAppealPage = lazyNamed(() => import('@/features/auth/pages/AccountAppealPage.jsx'), 'AccountAppealPage')
const FeedPage = lazyNamed(() => import('@/features/feed/pages/FeedPage.jsx'), 'FeedPage')
const BookmarksPage = lazyNamed(() => import('@/mediaflow/BookmarksPage.jsx'), 'BookmarksPage')
const FollowingPage = lazyNamed(() => import('@/features/feed/pages/FollowingPage.jsx'), 'FollowingPage')
const FriendsPage = lazyNamed(() => import('@/features/feed/pages/FriendsPage.jsx'), 'FriendsPage')
const MessagesPage = lazyNamed(() => import('@/features/chat/pages/MessagesPage.jsx'), 'MessagesPage')
const ActivityPage = lazyNamed(() => import('@/features/notification/components/ActivityPage.jsx'), 'ActivityPage')
const UploadPage = lazyNamed(() => import('@/mediaflow/Studio.jsx'), 'MediaFlowUploadPage')
const PhotoComposerPage = lazyNamed(
  () => import('@/features/upload/pages/PhotoComposerPage.jsx'),
  'PhotoComposerPage',
)
const StudioHomePage = lazyNamed(() => import('@/features/studio/pages/StudioHomePage.jsx'), 'StudioHomePage')
const StudioPostsPage = lazyNamed(() => import('@/mediaflow/Studio.jsx'), 'MediaFlowPostsPage')
const StudioEditPostPage = lazyNamed(() => import('@/features/studio/pages/StudioEditPostPage.jsx'), 'StudioEditPostPage')
const StudioAnalyticsPage = lazyNamed(() => import('@/features/studio/pages/StudioAnalyticsPage.jsx'), 'StudioAnalyticsPage')
const StudioVideoAnalyticsPage = lazyNamed(() => import('@/features/studio/pages/StudioVideoAnalyticsPage.jsx'), 'StudioVideoAnalyticsPage')
const StudioPostCommentsPage = lazyNamed(() => import('@/features/studio/pages/StudioPostCommentsPage.jsx'), 'StudioPostCommentsPage')
const StudioCommentsPage = lazyNamed(() => import('@/features/studio/pages/StudioCommentsPage.jsx'), 'StudioCommentsPage')
const StudioInspirationPage = lazyNamed(() => import('@/features/studio/pages/StudioInspirationPage.jsx'), 'StudioInspirationPage')
const ProfilePage = lazyNamed(() => import('@/features/profile/pages/ProfilePage.jsx'), 'ProfilePage')
const ProfileEmbedPage = lazyNamed(() => import('@/features/profile/pages/ProfileEmbedPage.jsx'), 'ProfileEmbedPage')
const SettingsPage = lazyNamed(() => import('@/features/settings/pages/SettingsPage.jsx'), 'MediaFlowSettingsPage')
const ActivityVideoWatchPage = lazyNamed(() => import('@/features/post/pages/ActivityVideoWatchPage.jsx'), 'ActivityVideoWatchPage')
const TermsOfServicePage = lazyNamed(() => import('@/features/legal/pages/TermsOfServicePage.jsx'), 'TermsOfServicePage')
const PrivacyPolicyPage = lazyNamed(() => import('@/features/legal/pages/PrivacyPolicyPage.jsx'), 'PrivacyPolicyPage')
const SoundPage = lazyNamed(() => import('@/features/post/pages/SoundPage.jsx'), 'SoundPage')
const HashtagPage = lazyNamed(() => import('@/features/post/pages/HashtagPage.jsx'), 'HashtagPage')
const ExplorePage = lazyNamed(() => import('@/features/explore/pages/ExplorePage.jsx'), 'ExplorePage')
const LivePage = lazyNamed(() => import('@/features/live/pages/LivePage.jsx'), 'LivePage')
const LiveDetailPage = lazyNamed(() => import('@/features/live/pages/LiveDetailPage.jsx'), 'LiveDetailPage')
const CreateLivePage = lazyNamed(() => import('@/features/live/pages/CreateLivePage.jsx'), 'CreateLivePage')
const LiveHostPage = lazyNamed(() => import('@/features/live/pages/LiveHostPage.jsx'), 'LiveHostPage')
const ReplayPage = lazyNamed(() => import('@/features/live/pages/ReplayPage.jsx'), 'ReplayPage')
const SupportPage = lazyNamed(() => import('@/features/support/pages/SupportPage.jsx'), 'SupportPage')
const PromotePage = lazyNamed(() => import('@/features/promote/pages/PromotePage.jsx'), 'PromotePage')
const NotFoundPage = lazyNamed(() => import('@/features/support/pages/NotFoundPage.jsx'), 'NotFoundPage')
const SearchResultsPage = lazyNamed(() => import('@/features/search/pages/SearchResultsPage.jsx'), 'SearchResultsPage')
const AdminDashboardPage = lazyNamed(() => import('@/features/admin/pages/AdminDashboardPage.jsx'), 'AdminDashboardPage')
const AdminMonitorPage = lazyNamed(() => import('@/features/admin/pages/AdminMonitorPage.jsx'), 'AdminMonitorPage')
const AdminUsersPage = lazyNamed(() => import('@/features/admin/pages/AdminUsersPage.jsx'), 'AdminUsersPage')
const AdminBannedUsersPage = lazyNamed(() => import('@/features/admin/pages/AdminBannedUsersPage.jsx'), 'AdminBannedUsersPage')
const AdminBanAppealsPage = lazyNamed(() => import('@/features/admin/pages/AdminBanAppealsPage.jsx'), 'AdminBanAppealsPage')
const AdminPostsPage = lazyNamed(() => import('@/features/admin/pages/AdminPostsPage.jsx'), 'AdminPostsPage')
const AdminPostDetailPage = lazyNamed(() => import('@/features/admin/pages/AdminPostDetailPage.jsx'), 'AdminPostDetailPage')
const AdminModerationPage = lazyNamed(() => import('@/features/admin/pages/AdminModerationPage.jsx'), 'AdminModerationPage')

export function GuestRoutes() {
  return (
    <GuestAuthUiProvider>
    <Routes>
      <Route path="/" element={<FeedPage />} />
      <Route path="/watch" element={<FeedPage />} />
      <Route path="/favorites" element={<StudioLogin />} />
      <Route path="/studio" element={<MoveRoute to="/vibelystudio/posts" />} />
      <Route path="/studio/videos" element={<MoveRoute to="/vibelystudio/posts" />} />
      <Route path="/studio/upload" element={<MoveRoute to="/vibelystudio/upload" />} />
      <Route path="/foryou" element={<Navigate to="/" replace />} />
      <Route path="/following" element={<FollowingPage />} />
      <Route path="/friends" element={<StudioLogin />} />
      <Route path="/messages" element={<StudioLogin />} />
      <Route path="/activity" element={<StudioLogin />} />
      <Route path="/feed" element={<Navigate to="/" replace />} />
      <Route path="/login" element={<LoginPage />} />
      <Route path="/account/appeal" element={<AccountAppealPage />} />
      <Route path="/Login" element={<Navigate to="/login" replace />} />
      <Route path="/signin" element={<Navigate to="/login" replace />} />
      <Route path="/signup" element={<MediaFlowSignup />} />
      <Route path="/Signup" element={<Navigate to="/signup" replace />} />
      <Route path="/register" element={<Navigate to="/signup" replace />} />
      <Route path="/legal/page/row/terms-of-service" element={<TermsOfServicePage />} />
      <Route path="/legal/page/row/privacy-policy" element={<PrivacyPolicyPage />} />
      <Route path="/sound" element={<SoundPage />} />
      <Route path="/explore" element={<ExplorePage />} />
      <Route path="/live" element={<LivePage />} />
      <Route path="/live/create" element={<StudioLogin />} />
      <Route path="/live/:liveId" element={<LiveDetailPage />} />
      <Route path="/live/:liveId/host" element={<StudioLogin />} />
      <Route path="/replay/:liveId" element={<ReplayPage />} />
      <Route path="/support" element={<SupportPage />} />
      <Route path="/promote" element={<RedirectToHomeLogin />} />
      <Route path="/promote/web/main" element={<RedirectToHomeLogin />} />
      <Route path="/explore/view/:publicId" element={<FeedPage />} />
      <Route path="/search" element={<SearchResultsPage />} />
      <Route path="/tag/:tag" element={<HashtagPage />} />
      <Route path="/watch/:publicId" element={<FeedPage />} />
      <Route path="/settings" element={<RedirectToHomeLogin />} />
      <Route path="/upload" element={<MoveRoute to="/vibelystudio/upload" />} />
      <Route path="/vibelystudio" element={<StudioLogin />} />
      <Route path="/vibelystudio/home" element={<Navigate to="/vibelystudio" replace />} />
      <Route path="/vibelystudio/posts" element={<StudioLogin />} />
      <Route path="/vibelystudio/analytics" element={<StudioLogin />} />
      <Route path="/vibelystudio/analytics/:publicId" element={<StudioLogin />} />
      <Route path="/vibelystudio/upload" element={<StudioLogin />} />
      <Route path="/vibelystudio/upload/post/photo" element={<StudioLogin />} />
      <Route path="/vibelystudio/upload/post/:publicId" element={<StudioLogin />} />
      <Route path="/vibelystudio/comment/:publicId" element={<StudioLogin />} />
      <Route path="/vibelystudio/comments" element={<StudioLogin />} />
      <Route path="/vibelystudio/inspiration" element={<StudioLogin />} />
      <Route path="/admin" element={<StudioLogin />} />
      <Route path="/admin/dashboard" element={<StudioLogin />} />
      <Route path="/admin/monitor" element={<StudioLogin />} />
      <Route path="/admin/users" element={<StudioLogin />} />
      <Route path="/admin/banned-users" element={<StudioLogin />} />
      <Route path="/admin/posts" element={<StudioLogin />} />
      <Route path="/admin/posts/:publicId" element={<StudioLogin />} />
      <Route path="/admin/moderation" element={<StudioLogin />} />
      <Route path="/admin/ban-appeals" element={<StudioLogin />} />
      <Route path="/activity/:username/video/:publicId" element={<ActivityVideoWatchPage />} />
      <Route path="/embed/profile/:username" element={<ProfileEmbedPage />} />
      <Route path="/:username/video/:publicId" element={<FeedPage />} />
      <Route path="/:username/:publicId" element={<FeedPage />} />
      <Route path="/profile" element={<RedirectToHomeLogin />} />
      <Route path="/404" element={<NotFoundPage />} />
      <Route path="/:username" element={<ProfilePage />} />
      <Route path="*" element={<Navigate to="/404" replace />} />
    </Routes>
    <GuestAuthModal />
    </GuestAuthUiProvider>
  )
}

export function OnboardingRoutes() {
  return (
    <Routes>
      <Route path="/signup" element={<SignupPage />} />
      <Route path="*" element={<Navigate to="/signup?onboarding=oauth" replace />} />
    </Routes>
  )
}

export function AuthenticatedRoutes({ user, isAdmin }) {
  return (
    <Routes>
      {/* Trang chủ — admin redirect về dashboard, user thường xem feed */}
      <Route
        path="/"
        element={
          isAdmin ? <Navigate to="/admin/monitor" replace /> : <FeedPage />
        }
      />
      <Route path="/foryou" element={<Navigate to="/" replace />} />
      <Route path="/watch" element={<FeedPage />} />
      <Route path="/favorites" element={<BookmarksPage />} />
      <Route path="/studio" element={<MoveRoute to="/vibelystudio/posts" />} />
      <Route path="/studio/videos" element={<MoveRoute to="/vibelystudio/posts" />} />
      <Route path="/studio/upload" element={<MoveRoute to="/vibelystudio/upload" />} />

      {/* Các trang chỉ dành cho user thường */}
      <Route
        path="/following"
        element={<UserOnlyRoute user={user}><FollowingPage /></UserOnlyRoute>}
      />
      <Route
        path="/friends"
        element={<UserOnlyRoute user={user}><FriendsPage /></UserOnlyRoute>}
      />
      <Route
        path="/messages"
        element={<UserOnlyRoute user={user}><MessagesPage /></UserOnlyRoute>}
      />
      <Route path="/activity" element={<UserOnlyRoute user={user}><ActivityPage /></UserOnlyRoute>} />
      <Route
        path="/settings"
        element={<UserOnlyRoute user={user}><SettingsPage /></UserOnlyRoute>}
      />
      <Route path="/upload" element={<Navigate to="/vibelystudio/upload" replace />} />
      <Route
        path="/vibelystudio"
        element={<UserOnlyRoute user={user}><StudioHomePage /></UserOnlyRoute>}
      />
      <Route
        path="/vibelystudio/home"
        element={<Navigate to="/vibelystudio" replace />}
      />
      <Route
        path="/vibelystudio/posts"
        element={<UserOnlyRoute user={user}><StudioPostsPage /></UserOnlyRoute>}
      />
      <Route
        path="/vibelystudio/upload"
        element={<UserOnlyRoute user={user}><UploadPage /></UserOnlyRoute>}
      />
      <Route
        path="/vibelystudio/upload/post/photo"
        element={<UserOnlyRoute user={user}><PhotoComposerPage /></UserOnlyRoute>}
      />
      <Route
        path="/vibelystudio/upload/post/:publicId"
        element={<UserOnlyRoute user={user}><StudioEditPostPage /></UserOnlyRoute>}
      />
      <Route
        path="/vibelystudio/analytics"
        element={<UserOnlyRoute user={user}><StudioAnalyticsPage /></UserOnlyRoute>}
      />
      <Route
        path="/vibelystudio/analytics/:publicId"
        element={<UserOnlyRoute user={user}><StudioVideoAnalyticsPage /></UserOnlyRoute>}
      />
      <Route
        path="/vibelystudio/comment/:publicId"
        element={<UserOnlyRoute user={user}><StudioPostCommentsPage /></UserOnlyRoute>}
      />
      <Route
        path="/vibelystudio/comments"
        element={<UserOnlyRoute user={user}><StudioCommentsPage /></UserOnlyRoute>}
      />
      <Route
        path="/vibelystudio/inspiration"
        element={<UserOnlyRoute user={user}><StudioInspirationPage /></UserOnlyRoute>}
      />
      <Route
        path="/explore"
        element={<UserOnlyRoute user={user}><ExplorePage /></UserOnlyRoute>}
      />
      <Route
        path="/live"
        element={<UserOnlyRoute user={user}><LivePage /></UserOnlyRoute>}
      />
      <Route
        path="/live/create"
        element={<UserOnlyRoute user={user}><CreateLivePage /></UserOnlyRoute>}
      />
      <Route
        path="/live/:liveId"
        element={<UserOnlyRoute user={user}><LiveDetailPage /></UserOnlyRoute>}
      />
      <Route
        path="/live/:liveId/host"
        element={<UserOnlyRoute user={user}><LiveHostPage /></UserOnlyRoute>}
      />
      <Route
        path="/replay/:liveId"
        element={<UserOnlyRoute user={user}><ReplayPage /></UserOnlyRoute>}
      />
      <Route path="/support" element={<SupportPage />} />
      <Route
        path="/promote"
        element={<Navigate to="/promote/web/main?enter_from=menu_creator_tool" replace />}
      />
      <Route
        path="/promote/web/main"
        element={<UserOnlyRoute user={user}><PromotePage /></UserOnlyRoute>}
      />
      <Route
        path="/search"
        element={<UserOnlyRoute user={user}><SearchResultsPage /></UserOnlyRoute>}
      />
      <Route
        path="/admin"
        element={
          <AdminRoute user={user}>
            <Navigate to="/admin/monitor" replace />
          </AdminRoute>
        }
      />
      <Route
        path="/admin/monitor"
        element={<AdminRoute user={user}><AdminMonitorPage /></AdminRoute>}
      />
      <Route
        path="/admin/dashboard"
        element={
          <AdminRoute user={user}>
            <AdminDashboardPage />
          </AdminRoute>
        }
      />
      <Route
        path="/admin/users"
        element={
          <AdminRoute user={user}>
            <AdminUsersPage />
          </AdminRoute>
        }
      />
      <Route
        path="/admin/posts"
        element={
          <AdminRoute user={user}>
            <AdminPostsPage />
          </AdminRoute>
        }
      />
      <Route
        path="/admin/banned-users"
        element={
          <AdminRoute user={user}>
            <AdminBannedUsersPage />
          </AdminRoute>
        }
      />
      <Route
        path="/admin/ban-appeals"
        element={
          <AdminRoute user={user}>
            <AdminBanAppealsPage />
          </AdminRoute>
        }
      />
      <Route
        path="/admin/moderation"
        element={
          <AdminRoute user={user}>
            <AdminModerationPage />
          </AdminRoute>
        }
      />
      <Route
        path="/admin/posts/:publicId"
        element={
          <AdminRoute user={user}>
            <AdminPostDetailPage />
          </AdminRoute>
        }
      />
      {/* Trang công khai — cả admin và user đều vào được */}
      <Route path="/feed" element={<AuthenticatedHomeRedirect user={user} />} />
      <Route path="/login" element={<LoginPage />} />
      <Route path="/account/appeal" element={<AccountAppealPage />} />
      <Route path="/signin" element={<AuthenticatedHomeRedirect user={user} />} />
      <Route path="/signup" element={<SignupFinished isAdmin={isAdmin} />} />
      <Route path="/register" element={<AuthenticatedHomeRedirect user={user} />} />
      <Route path="/legal/page/row/terms-of-service" element={<TermsOfServicePage />} />
      <Route path="/legal/page/row/privacy-policy" element={<PrivacyPolicyPage />} />
      <Route path="/sound" element={<SoundPage />} />
      <Route path="/explore/view/:publicId" element={<FeedPage />} />
      <Route path="/tag/:tag" element={<HashtagPage />} />
      <Route path="/activity/:username/video/:publicId" element={<ActivityVideoWatchPage />} />
      <Route path="/embed/profile/:username" element={<ProfileEmbedPage />} />
      <Route path="/:username/video/:publicId" element={<FeedPage />} />
      <Route path="/:username/:publicId" element={<FeedPage />} />
      <Route path="/profile" element={<ProfilePage />} />
      <Route path="/404" element={<NotFoundPage />} />
      <Route path="/:username" element={<ProfilePage />} />
      <Route path="/watch/:publicId" element={<FeedPage />} />
      <Route path="*" element={<Navigate to="/404" replace />} />
    </Routes>
  )
}
