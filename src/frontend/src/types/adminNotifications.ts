export type AdminNotificationKind =
  | "feedback"
  | "subscription"
  | "signup"
  | "promo"
  | "gift"
  | "survey";

export type AdminNotificationSection = "overview" | "messages" | "revenue" | "members";

export type AdminNotificationFilter = "all" | "feedback" | "subscription" | "signup" | "other";

export const ADMIN_NOTIFICATION_KIND_LABEL: Record<AdminNotificationKind, string> = {
  feedback: "ฟีดแบ็ก",
  subscription: "แพ็กเกจ",
  signup: "สมาชิกใหม่",
  promo: "โปรโมชัน",
  gift: "ของขวัญ",
  survey: "แบบสำรวจ",
};

export interface AdminNotification {
  id: number;
  kind: AdminNotificationKind;
  title: string;
  body: string;
  title_th: string;
  body_th: string;
  actor_username: string | null;
  target_section: AdminNotificationSection;
  created_at: string;
  is_read: boolean;
}

export interface AdminNotificationsResponse {
  notifications: AdminNotification[];
  unread_count: number;
}
