import {
  Bot,
  ChartColumnBig,
  Grid2x2,
  ListOrdered,
  Radio,
  Swords,
  type IconProps,
} from "@keyline-icons/react/sharp";
import {
  Bot as BotFill,
  ChartColumnBig as ChartColumnBigFill,
  Grid2x2 as Grid2x2Fill,
  ListOrdered as ListOrderedFill,
  Radio as RadioFill,
  Swords as SwordsFill,
} from "@keyline-icons/react/sharp/fill";
import type { ComponentType } from "react";
import type { Tab } from "../appTabs";

export type TabIcon = ComponentType<IconProps>;

/** One icon per page for the desktop dock, the phone bottom bar and the phone menu, so they never disagree. */
export const TAB_ICONS: Partial<Record<Tab, { idle: TabIcon; active: TabIcon }>> = {
  draft: { idle: Grid2x2, active: Grid2x2Fill },
  rank: { idle: Swords, active: SwordsFill },
  tier: { idle: ListOrdered, active: ListOrderedFill },
  practice: { idle: Bot, active: BotFill },
  room: { idle: Radio, active: RadioFill },
  analytics: { idle: ChartColumnBig, active: ChartColumnBigFill },
};

export const FALLBACK_TAB_ICON = { idle: Grid2x2, active: Grid2x2Fill };
