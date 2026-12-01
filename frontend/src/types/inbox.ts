export type InboxCategory = "update" | "direct" | "billing" | "promo";

export const INBOX_CATEGORY_LABEL: Record<InboxCategory, string> = {
  update: "อัปเดต",
  direct: "ข้อความส่วนตัว",
  billing: "การชำระเงิน",
  promo: "โปรโมชัน",
};

export interface InboxMessage {
  id: number;
  category: InboxCategory;
  title: string;
  body: string;
  title_th?: string | null;
  body_th?: string | null;
  created_at: string;
  reply_to_feedback_id: number | null;
  quoted_feedback: string | null;
  is_read: boolean;
  is_broadcast?: boolean;
}

export interface InboxResponse {
  messages: InboxMessage[];
  unread_count: number;
}

export interface SentInboxMessage {
  id: number;
  category: InboxCategory;
  title: string;
  body: string;
  created_at: string;
  target_user_id: number | null;
  target_username: string | null;
  reply_to_feedback_id: number | null;
}
