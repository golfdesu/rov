import { lazy, Suspense } from "react";
import { visibleTabs, type DraftToolModal, type Tab } from "../appTabs";
import { translateMessage, useLanguage, type Message } from "../i18n/language";
import type { AdminNotification, AdminNotificationSection } from "../types/adminNotifications";
import type { SiteAnnouncement } from "../types/announcements";
import type { AuthUser, PricingSurveyChoice } from "../types/auth";
import type { InboxMessage } from "../types/inbox";
import type { PendingGuestDraft } from "../utils/appStorage";
import { navigateTo } from "../utils/navigation";

const AuthModal = lazy(() =>
  import("./AuthModal").then((m) => ({ default: m.AuthModal })),
);
const GuestMigrationNotice = lazy(() => import("./GuestMigrationNotice"));
const GuestMigrationConfirmModal = lazy(() =>
  import("./GuestMigrationConfirmModal").then((m) => ({
    default: m.GuestMigrationConfirmModal,
  })),
);
const DonateModal = lazy(() =>
  import("./DonateModal").then((m) => ({ default: m.DonateModal })),
);
const MobileNavDrawer = lazy(() =>
  import("./MobileNavDrawer").then((m) => ({ default: m.MobileNavDrawer })),
);
const PricingSurveyModal = lazy(() =>
  import("./PricingSurveyModal").then((m) => ({ default: m.PricingSurveyModal })),
);
const InboxModal = lazy(() =>
  import("./InboxModal").then((m) => ({ default: m.InboxModal })),
);
const AnnouncementModal = lazy(() =>
  import("./AnnouncementModal").then((m) => ({ default: m.AnnouncementModal })),
);
const AdminNotificationsModal = lazy(() =>
  import("./admin/AdminNotificationsModal").then((m) => ({ default: m.AdminNotificationsModal })),
);
const UserGuideModal = lazy(() =>
  import("./UserGuideModal").then((m) => ({ default: m.UserGuideModal })),
);

export interface AppOverlaysProps {
  tab: Tab;
  requestedTab: Tab;
  authUser: AuthUser | null;
  isAdminUser: boolean;
  billingEnabled: boolean;
  freePromoUntil: number | null;
  activeNameFrameColor: string | null;
  googleLoginEnabled: boolean;
  discordLoginEnabled: boolean;
  oauthError: string | null;
  migrationNoticeFor: string | null;
  onCloseMigrationNotice: () => void;
  mobileDrawerOpen: boolean;
  onCloseMobileDrawer: () => void;
  inboxOpen: boolean;
  onCloseInbox: () => void;
  inbox: {
    messages: InboxMessage[];
    unread: number;
    loading: boolean;
    failed: boolean;
    retry: () => void;
    markRead: (ids: number[]) => Promise<void>;
  };
  announcementsModalOpen: boolean;
  onCloseAnnouncements: (dismissedIds: number[]) => void;
  siteAnnouncements: {
    announcements: SiteAnnouncement[];
    unreadCount: number;
    loading: boolean;
    failed: boolean;
    retry: () => void;
  };
  adminNotificationsOpen: boolean;
  onCloseAdminNotifications: () => void;
  adminNotifications: {
    notifications: AdminNotification[];
    unread: number;
    loading: boolean;
    failed: boolean;
    retry: () => void;
    markRead: (ids: number[]) => Promise<void>;
    markAllRead: () => Promise<void>;
  };
  pricingSurveyOpen: boolean;
  surveyBusy: boolean;
  surveyError: Message | null;
  feedbackSent: boolean;
  donateModalOpen: boolean;
  onCloseDonate: () => void;
  guideModalOpen: boolean;
  onCloseGuide: () => void;
  authModalOpen: boolean;
  onCloseAuthModal: () => void;
  pendingMigration: { user: AuthUser; draft: PendingGuestDraft } | null;
  migrationBusy: boolean;
  migrationError: Message | null;
  onSelectTab: (next: Tab) => void;
  onOpenGuide: () => void;
  onOpenAnnouncements: () => void;
  onOpenInbox: () => void;
  onOpenAdminNotifications: () => void;
  onNavigateAdminSection: (section: AdminNotificationSection) => void;
  onOpenFeedback: () => void;
  onOpenDonate: () => void;
  onOpenDraftTool: (tool: DraftToolModal) => void;
  onOpenAuthModal: () => void;
  onLogout: () => void;
  onSubmitFeedback: (message: string) => Promise<boolean>;
  onAfterFeedbackSubmit: () => void;
  onAcknowledgeAnnouncement: () => void;
  onSnoozeSurvey: () => void;
  onAuthSuccess: (
    user: AuthUser,
    surveyAnswered: boolean,
    surveyChoice?: PricingSurveyChoice | null,
    isAdmin?: boolean,
  ) => void;
  onIgnoreMigration: () => void;
  onConfirmMigration: () => Promise<void>;
}

export function AppOverlays({
  tab,
  requestedTab,
  authUser,
  isAdminUser,
  billingEnabled,
  freePromoUntil,
  activeNameFrameColor,
  googleLoginEnabled,
  discordLoginEnabled,
  oauthError,
  migrationNoticeFor,
  onCloseMigrationNotice,
  mobileDrawerOpen,
  onCloseMobileDrawer,
  inboxOpen,
  onCloseInbox,
  inbox,
  announcementsModalOpen,
  onCloseAnnouncements,
  siteAnnouncements,
  adminNotificationsOpen,
  onCloseAdminNotifications,
  adminNotifications,
  pricingSurveyOpen,
  surveyBusy,
  surveyError,
  feedbackSent,
  donateModalOpen,
  onCloseDonate,
  guideModalOpen,
  onCloseGuide,
  authModalOpen,
  onCloseAuthModal,
  pendingMigration,
  migrationBusy,
  migrationError,
  onSelectTab,
  onOpenGuide,
  onOpenAnnouncements,
  onOpenInbox,
  onOpenAdminNotifications,
  onNavigateAdminSection,
  onOpenFeedback,
  onOpenDonate,
  onOpenDraftTool,
  onOpenAuthModal,
  onLogout,
  onSubmitFeedback,
  onAfterFeedbackSubmit,
  onAcknowledgeAnnouncement,
  onSnoozeSurvey,
  onAuthSuccess,
  onIgnoreMigration,
  onConfirmMigration,
}: AppOverlaysProps) {
  const { t } = useLanguage();

  return (
    <>
      {migrationNoticeFor && migrationNoticeFor === authUser?.username && (
        <Suspense fallback={null}>
          <GuestMigrationNotice onClose={onCloseMigrationNotice} />
        </Suspense>
      )}
      {mobileDrawerOpen && (
        <Suspense fallback={null}>
          <MobileNavDrawer
            tabs={visibleTabs(billingEnabled)}
            activeTab={tab}
            authUser={authUser}
            isAdmin={isAdminUser}
            billingEnabled={billingEnabled}
            nameFrameColor={activeNameFrameColor}
            unreadInbox={inbox.unread}
            unreadAnnouncements={siteAnnouncements.unreadCount}
            unreadAdminNotifications={isAdminUser ? adminNotifications.unread : 0}
            onSelectTab={(next) => onSelectTab(next as Tab)}
            onOpenGuide={onOpenGuide}
            onOpenAnnouncements={onOpenAnnouncements}
            onOpenInbox={onOpenInbox}
            onOpenAdminNotifications={isAdminUser ? onOpenAdminNotifications : undefined}
            onOpenFeedback={onOpenFeedback}
            onOpenDonate={onOpenDonate}
            onOpenAdminDashboard={() => onSelectTab("admin")}
            onOpenHeroPools={() => onOpenDraftTool("pools")}
            onOpenPlans={() => {
              onSelectTab("plans");
              // Plans belong to an account: a guest signs in first, then lands on /plans.
              if (!authUser) onOpenAuthModal();
            }}
            onOpenAuth={onOpenAuthModal}
            onOpenProfile={() => onSelectTab("profile")}
            onLogout={onLogout}
            onClose={onCloseMobileDrawer}
          />
        </Suspense>
      )}
      {inboxOpen && (
        <Suspense fallback={null}>
          <InboxModal
            {...inbox}
            onClose={onCloseInbox}
            onOpenFeedback={onOpenFeedback}
          />
        </Suspense>
      )}
      {adminNotificationsOpen && isAdminUser && (
        <Suspense fallback={null}>
          <AdminNotificationsModal
            {...adminNotifications}
            onNavigateSection={onNavigateAdminSection}
            onClose={onCloseAdminNotifications}
          />
        </Suspense>
      )}
      {announcementsModalOpen && (
        <Suspense fallback={null}>
          <AnnouncementModal
            announcements={siteAnnouncements.announcements}
            loading={siteAnnouncements.loading}
            failed={siteAnnouncements.failed}
            retry={siteAnnouncements.retry}
            onNavigate={(path) => navigateTo(path)}
            onOpenFeedback={onOpenFeedback}
            onClose={onCloseAnnouncements}
          />
        </Suspense>
      )}
      {pricingSurveyOpen && (
        <Suspense fallback={null}>
          <PricingSurveyModal
            busy={surveyBusy}
            error={surveyError && translateMessage(t, surveyError)}
            feedbackSent={feedbackSent}
            onSubmitFeedback={onSubmitFeedback}
            onAfterSubmit={onAfterFeedbackSubmit}
            onAcknowledge={onAcknowledgeAnnouncement}
            onSnooze={onSnoozeSurvey}
            onOpenAnalytics={billingEnabled ? () => onSelectTab("analytics") : undefined}
            freePromoUntil={authUser?.is_paid ? null : freePromoUntil}
            isAuthenticated={authUser !== null}
            onOpenPromoProfile={
              billingEnabled
                ? (authUser ? () => onSelectTab("profile") : onOpenAuthModal)
                : undefined
            }
          />
        </Suspense>
      )}
      {donateModalOpen && (
        <Suspense fallback={null}>
          <DonateModal onClose={onCloseDonate} />
        </Suspense>
      )}
      {guideModalOpen && (
        <Suspense fallback={null}>
          <UserGuideModal onClose={onCloseGuide} />
        </Suspense>
      )}
      {authModalOpen && (
        <Suspense fallback={null}>
          <AuthModal
            googleLoginEnabled={googleLoginEnabled}
            discordLoginEnabled={discordLoginEnabled}
            initialError={oauthError}
            onSuccess={(user, surveyAnswered, surveyChoice, isAdmin) =>
              onAuthSuccess(user, Boolean(surveyAnswered), surveyChoice ?? null, Boolean(isAdmin))
            }
            onClose={() => {
              onCloseAuthModal();
              if (requestedTab === "plans" && !authUser) onSelectTab("draft");
            }}
          />
        </Suspense>
      )}
      {pendingMigration && (
        <Suspense fallback={null}>
          <GuestMigrationConfirmModal
            pendingMigration={pendingMigration}
            migrationBusy={migrationBusy}
            migrationError={migrationError}
            onIgnore={onIgnoreMigration}
            onConfirm={onConfirmMigration}
          />
        </Suspense>
      )}
    </>
  );
}
