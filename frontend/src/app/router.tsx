import { lazy, Suspense, type ComponentType } from 'react'
import { Navigate, Route, Routes } from 'react-router-dom'
import { ShellLayout } from './layouts/shell-layout'
import { OnboardingLayout } from './layouts/onboarding-layout'
import { ProtectedRoute, PublicOnlyRoute, WomanEarningsRoute } from './protected-route'
import { NotFound } from './not-found'
import { AdminRoute } from '@/features/admin/admin-route'
import { AdminLayout } from '@/features/admin/admin-layout'
import { PageSpinner } from '@/components/ui/spinner'

function lazyPage<TName extends string, TModule extends Record<TName, ComponentType>>(
  load: () => Promise<TModule>,
  exportName: TName,
) {
  return lazy(() => load().then((module) => ({ default: module[exportName] })))
}

const LandingPage = lazyPage(() => import('@/features/marketing/landing-page'), 'LandingPage')
const SignUpPage = lazyPage(() => import('@/features/auth/pages/signup-page'), 'SignUpPage')
const LoginPage = lazyPage(() => import('@/features/auth/pages/login-page'), 'LoginPage')
const VerifyContactPage = lazyPage(() => import('@/features/auth/pages/verify-contact-page'), 'VerifyContactPage')
const ForgotPasswordPage = lazyPage(() => import('@/features/auth/pages/forgot-password-page'), 'ForgotPasswordPage')
const ResetPasswordPage = lazyPage(() => import('@/features/auth/pages/reset-password-page'), 'ResetPasswordPage')
const TermsPage = lazyPage(() => import('@/features/legal/terms-page'), 'TermsPage')
const LegalPrivacyPage = lazyPage(() => import('@/features/legal/privacy-page'), 'PrivacyPage')
const OnboardingPage = lazyPage(() => import('@/features/onboarding/pages/onboarding-page'), 'OnboardingPage')
const DiscoverPage = lazyPage(() => import('@/features/discovery/pages/discover-page'), 'DiscoverPage')
const ProfileDetailPage = lazyPage(() => import('@/features/discovery/pages/profile-detail-page'), 'ProfileDetailPage')
const ChatPage = lazyPage(() => import('@/features/messages/pages/chat-page'), 'ChatPage')
const MessagesInboxPage = lazyPage(() => import('@/features/messages/pages/messages-inbox-page'), 'MessagesInboxPage')
const EditProfilePage = lazyPage(() => import('@/features/profile/pages/edit-profile-page'), 'EditProfilePage')
const ProfilePage = lazyPage(() => import('@/features/profile/pages/profile-page'), 'ProfilePage')
const SettingsPage = lazyPage(() => import('@/features/settings/pages/settings-page'), 'SettingsPage')
const VerificationPage = lazyPage(() => import('@/features/settings/pages/verification-page'), 'VerificationPage')
const SecurityPage = lazyPage(() => import('@/features/settings/pages/security-page'), 'SecurityPage')
const SettingsPrivacyPage = lazyPage(() => import('@/features/settings/pages/privacy-page'), 'PrivacyPage')
const SafetyPage = lazyPage(() => import('@/features/safety/pages/safety-page'), 'SafetyPage')
const HelpPage = lazyPage(() => import('@/features/safety/pages/help-page'), 'HelpPage')
const BlockedPage = lazyPage(() => import('@/features/safety/pages/blocked-page'), 'BlockedPage')
const EmergencyContactsPage = lazyPage(() => import('@/features/safety/pages/emergency-contacts-page'), 'EmergencyContactsPage')
const StatusPage = lazyPage(() => import('@/features/status/pages/status-page'), 'StatusPage')
const LivePage = lazyPage(() => import('@/features/livestream/pages/live-page'), 'LivePage')
const LivestreamsPage = lazyPage(() => import('@/features/livestream/pages/livestreams-page'), 'LivestreamsPage')
const VipPage = lazyPage(() => import('@/features/subscription/pages/vip-page'), 'VipPage')
const WalletPage = lazyPage(() => import('@/features/wallet/pages/wallet-page'), 'WalletPage')
const GiftShopPage = lazyPage(() => import('@/features/wallet/pages/gift-shop-page'), 'GiftShopPage')
const RedeemGiftsPage = lazyPage(() => import('@/features/wallet/pages/redeem-gifts-page'), 'RedeemGiftsPage')
const ReferralsPage = lazyPage(() => import('@/features/wallet/pages/referrals-page'), 'ReferralsPage')
const PayoutPage = lazyPage(() => import('@/features/wallet/pages/payout-page'), 'PayoutPage')
const OffersPage = lazyPage(() => import('@/features/wallet/pages/offers-page'), 'OffersPage')
const CreditStorePage = lazyPage(() => import('@/features/wallet/pages/credit-store-page'), 'CreditStorePage')
const AdminAccountsPage = lazyPage(() => import('@/features/admin/admin-pages'), 'AdminAccountsPage')
const AdminAuditPage = lazyPage(() => import('@/features/admin/admin-pages'), 'AdminAuditPage')
const AdminLoginPage = lazyPage(() => import('@/features/admin/admin-pages'), 'AdminLoginPage')
const AdminMeetupDisputesPage = lazyPage(() => import('@/features/admin/admin-pages'), 'AdminMeetupDisputesPage')
const AdminReviewsPage = lazyPage(() => import('@/features/admin/admin-pages'), 'AdminReviewsPage')
const AdminSafetyReviewsPage = lazyPage(() => import('@/features/admin/admin-pages'), 'AdminSafetyReviewsPage')
const AdminCoinPricingPage = lazyPage(() => import('@/features/admin/pages/admin-coin-pricing-page'), 'AdminCoinPricingPage')
const AdminPayoutDeductionsPage = lazyPage(
  () => import('@/features/admin/pages/admin-payout-deductions-page'),
  'AdminPayoutDeductionsPage',
)
const AdminPhotoPricingPage = lazyPage(
  () => import('@/features/admin/pages/admin-photo-pricing-page'),
  'AdminPhotoPricingPage',
)
const AdminAuditEventsPage = lazyPage(() => import('@/features/admin/admin-operations-pages'), 'AdminAuditEventsPage')
const AdminContentPage = lazyPage(() => import('@/features/admin/admin-operations-pages'), 'AdminContentPage')
const AdminDashboardPage = lazyPage(() => import('@/features/admin/admin-operations-pages'), 'AdminDashboardPage')
const AdminGiftCatalogPage = lazyPage(() => import('@/features/admin/admin-operations-pages'), 'AdminGiftCatalogPage')
const AdminLiveStreamsPage = lazyPage(() => import('@/features/admin/admin-operations-pages'), 'AdminLiveStreamsPage')
const AdminPayoutsPage = lazyPage(() => import('@/features/admin/admin-operations-pages'), 'AdminPayoutsPage')
const AdminPrivacyRequestsPage = lazyPage(() => import('@/features/admin/admin-operations-pages'), 'AdminPrivacyRequestsPage')
const AdminSafetyReportsPage = lazyPage(() => import('@/features/admin/admin-operations-pages'), 'AdminSafetyReportsPage')
const AdminSecurityPage = lazyPage(() => import('@/features/admin/admin-operations-pages'), 'AdminSecurityPage')
const AdminSubscriptionsPage = lazyPage(() => import('@/features/admin/admin-operations-pages'), 'AdminSubscriptionsPage')
const AdminUsersPage = lazyPage(() => import('@/features/admin/admin-operations-pages'), 'AdminUsersPage')
const AdminWalletAdjustmentsPage = lazyPage(() => import('@/features/admin/admin-operations-pages'), 'AdminWalletAdjustmentsPage')
const AdminWalletTopUpIssuesPage = lazyPage(() => import('@/features/admin/admin-operations-pages'), 'AdminWalletTopUpIssuesPage')
const AdminWalletLedgerPage = lazyPage(() => import('@/features/admin/admin-operations-pages'), 'AdminWalletLedgerPage')
const AdminMonitoredAccountsPage = lazyPage(() => import('@/features/admin/admin-operations-pages'), 'AdminMonitoredAccountsPage')

export function AppRouter() {
  return (
    <Suspense fallback={<PageSpinner label="Loading page" />}>
    <Routes>
      <Route element={<ShellLayout />}>
        <Route index element={<LandingPage />} />
        <Route
          path="signup"
          element={
            <PublicOnlyRoute>
              <SignUpPage />
            </PublicOnlyRoute>
          }
        />
        <Route
          path="login"
          element={
            <PublicOnlyRoute>
              <LoginPage />
            </PublicOnlyRoute>
          }
        />
        <Route
          path="verify-contact"
          element={
            <ProtectedRoute allow={['needs-verification']}>
              <VerifyContactPage />
            </ProtectedRoute>
          }
        />
        <Route path="password/forgot" element={<ForgotPasswordPage />} />
        <Route path="password/reset" element={<ResetPasswordPage />} />
        <Route path="terms" element={<TermsPage />} />
        <Route path="privacy" element={<LegalPrivacyPage />} />
        <Route path="safety" element={<SafetyPage />} />
        <Route path="help" element={<HelpPage />} />

        <Route
          path="discover"
          element={
            <ProtectedRoute allow={['active']}>
              <DiscoverPage />
            </ProtectedRoute>
          }
        />
        <Route
          path="profiles/:profileId"
          element={
            <ProtectedRoute allow={['active']}>
              <ProfileDetailPage />
            </ProtectedRoute>
          }
        />
        <Route
          path="messages"
          element={
            <ProtectedRoute allow={['active']}>
              <MessagesInboxPage />
            </ProtectedRoute>
          }
        />
        <Route
          path="messages/calls"
          element={<Navigate to="/messages" replace state={{ messagesTab: 'calls' }} />}
        />
        <Route
          path="messages/:threadId"
          element={
            <ProtectedRoute allow={['active']}>
              <ChatPage />
            </ProtectedRoute>
          }
        />
        <Route
          path="settings/profile"
          element={
            <ProtectedRoute allow={['active']}>
              <EditProfilePage />
            </ProtectedRoute>
          }
        />
        <Route
          path="profile"
          element={
            <ProtectedRoute allow={['active']}>
              <ProfilePage />
            </ProtectedRoute>
          }
        />
        <Route
          path="settings"
          element={
            <ProtectedRoute allow={['active']}>
              <SettingsPage />
            </ProtectedRoute>
          }
        />
        <Route
          path="settings/verification"
          element={
            <ProtectedRoute allow={['active']}>
              <VerificationPage />
            </ProtectedRoute>
          }
        />
        <Route
          path="settings/security"
          element={
            <ProtectedRoute allow={['active']}>
              <SecurityPage />
            </ProtectedRoute>
          }
        />
        <Route
          path="settings/privacy"
          element={
            <ProtectedRoute allow={['active']}>
              <SettingsPrivacyPage />
            </ProtectedRoute>
          }
        />
        <Route
          path="blocked"
          element={
            <ProtectedRoute allow={['active']}>
              <BlockedPage />
            </ProtectedRoute>
          }
        />
        <Route
          path="safety/emergency-contacts"
          element={
            <ProtectedRoute allow={['active']}>
              <EmergencyContactsPage />
            </ProtectedRoute>
          }
        />
        <Route
          path="status"
          element={
            <ProtectedRoute allow={['active']}>
              <StatusPage />
            </ProtectedRoute>
          }
        />
        <Route
          path="live"
          element={
            <ProtectedRoute allow={['active']}>
              <LivestreamsPage />
            </ProtectedRoute>
          }
        />
        <Route
          path="vip"
          element={
            <ProtectedRoute allow={['active']}>
              <VipPage />
            </ProtectedRoute>
          }
        />
        <Route
          path="wallet"
          element={
            <ProtectedRoute allow={['active']}>
              <WalletPage />
            </ProtectedRoute>
          }
        />
        <Route
          path="gifts/shop"
          element={
            <ProtectedRoute allow={['active']}>
              <GiftShopPage />
            </ProtectedRoute>
          }
        />
        <Route
          path="gifts/redeem"
          element={
            <ProtectedRoute allow={['active']}>
              <WomanEarningsRoute>
                <RedeemGiftsPage />
              </WomanEarningsRoute>
            </ProtectedRoute>
          }
        />
        <Route
          path="referrals"
          element={
            <ProtectedRoute allow={['active']}>
              <ReferralsPage />
            </ProtectedRoute>
          }
        />
        <Route
          path="payout"
          element={
            <ProtectedRoute allow={['active']}>
              <WomanEarningsRoute>
                <PayoutPage />
              </WomanEarningsRoute>
            </ProtectedRoute>
          }
        />
        <Route
          path="offers"
          element={
            <ProtectedRoute allow={['active']}>
              <WomanEarningsRoute>
                <OffersPage />
              </WomanEarningsRoute>
            </ProtectedRoute>
          }
        />
        <Route
          path="credits/shop"
          element={
            <ProtectedRoute allow={['active']}>
              <CreditStorePage />
            </ProtectedRoute>
          }
        />

        <Route path="*" element={<NotFound />} />
      </Route>

      <Route element={<OnboardingLayout />}>
        <Route
          path="onboarding"
          element={
            <ProtectedRoute allow={['needs-onboarding']}>
              <OnboardingPage />
            </ProtectedRoute>
          }
        />
      </Route>

      {/* Full-screen, no header/bottom-nav chrome, like a real livestream takeover. */}
      <Route
        path="live/:streamId"
        element={
          <ProtectedRoute allow={['active']}>
            <LivePage />
          </ProtectedRoute>
        }
      />

      <Route path="admin/login" element={<AdminLoginPage />} />
      <Route element={<AdminRoute />}>
        <Route element={<AdminLayout />}>
          <Route path="admin" element={<AdminDashboardPage />} />
          <Route path="admin/security" element={<AdminSecurityPage />} />
          <Route path="admin/reviews" element={<AdminReviewsPage />} />
          <Route path="admin/admins" element={<AdminAccountsPage />} />
          <Route path="admin/audit" element={<AdminAuditPage />} />
          <Route path="admin/coin-pricing" element={<AdminCoinPricingPage />} />
          <Route path="admin/payout-deductions" element={<AdminPayoutDeductionsPage />} />
          <Route path="admin/photo-pricing" element={<AdminPhotoPricingPage />} />
          <Route path="admin/safety-reviews" element={<AdminSafetyReviewsPage />} />
          <Route path="admin/safety-reports" element={<AdminSafetyReportsPage />} />
          <Route path="admin/meetup-disputes" element={<AdminMeetupDisputesPage />} />
          <Route path="admin/users" element={<AdminUsersPage />} />
          <Route path="admin/monitoring" element={<AdminMonitoredAccountsPage />} />
          <Route path="admin/privacy-requests" element={<AdminPrivacyRequestsPage />} />
          <Route path="admin/payouts" element={<AdminPayoutsPage />} />
          <Route path="admin/wallet-adjustments" element={<AdminWalletAdjustmentsPage />} />
          <Route path="admin/wallet-top-up-issues" element={<AdminWalletTopUpIssuesPage />} />
          <Route path="admin/wallet-ledger" element={<AdminWalletLedgerPage />} />
          <Route path="admin/gifts" element={<AdminGiftCatalogPage />} />
          <Route path="admin/subscriptions" element={<AdminSubscriptionsPage />} />
          <Route path="admin/live-streams" element={<AdminLiveStreamsPage />} />
          <Route path="admin/content" element={<AdminContentPage />} />
          <Route path="admin/audit/events" element={<AdminAuditEventsPage />} />
        </Route>
      </Route>
    </Routes>
    </Suspense>
  )
}
