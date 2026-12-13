/** State types shared by the draft board, its hooks and its dialogs. */
import type { getFreeProPromoError } from "../api/billing";
import { type Message } from "../i18n/language";
import type { TournamentRef } from "./draft";

export type LateHeroMap = Record<string, { gameKey: string; reason: "late" | "autolock" }>;

export type PromoClaimState =
  | { status: "claiming" }
  | { status: "claimed"; expiresAt: number }
  | ({ status: "error" } & ReturnType<typeof getFreeProPromoError>);

export interface NewSeriesContext {
  tournament: TournamentRef | null;
  options?: TournamentRef[];
  discardCurrentDraft?: boolean;
}

export interface BoardConfirm {
  title: string;
  message: string;
  confirmLabel: Message;
  cancelLabel?: string;
  discardAction?: { label: Message; onClick: () => void };
  tone?: "gold" | "danger";
  onConfirm: () => void;
}

export type MobileDraftView = "draft" | "ai" | "teams";
