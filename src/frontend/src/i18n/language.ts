import { BANGKOK_TIME_ZONE } from "../utils/bangkokTime";
import { browserStorage } from "../utils/storage";
import { createContext, useContext } from "react";

export type Language = "th" | "en";
type Value = string | number;
export type Translate = (message: string, ...values: Value[]) => string;
export type Message = string | [message: string, ...values: Value[]];

let cachedEnglishMessages: Readonly<Record<string, string>> | null = null;
let inflightEnglishPromise: Promise<Readonly<Record<string, string>>> | null = null;

export function getCachedEnglishMessages(): Readonly<Record<string, string>> | null {
  return cachedEnglishMessages;
}

export async function loadEnglishMessages(): Promise<Readonly<Record<string, string>>> {
  if (cachedEnglishMessages) return cachedEnglishMessages;
  if (inflightEnglishPromise) return inflightEnglishPromise;
  inflightEnglishPromise = import("./englishMessages")
    .then((mod) => {
      cachedEnglishMessages = mod.englishMessages;
      return mod.englishMessages;
    })
    .finally(() => {
      inflightEnglishPromise = null;
    });
  return inflightEnglishPromise;
}

export function translateMessage(t: Translate, message: Message): string {
  return typeof message === "string" ? t(message) : t(...message);
}

export function formatMatchCount(t: Translate, count: number): string {
  return count === 1 ? t("1 แมตช์") : t("{0} แมตช์", count);
}

export const languageStorageKey = "minidraft_language";
export const languageSwitchEnabled = true;

export function readLanguage(): Language {
  if (!languageSwitchEnabled) return "th";
  try {
    const saved = browserStorage.getItem(languageStorageKey);
    if (saved === "th" || saved === "en") return saved;
  } catch {
    // Storage can be blocked even when browser preferences are available.
  }

  if (typeof navigator !== "undefined") {
    const tags = navigator.languages?.length ? navigator.languages : [navigator.language];
    if (tags.some((tag) => /^th(?:-|$)/i.test(tag))) return "th";
  }
  try {
    if (typeof Intl !== "undefined" && Intl.DateTimeFormat().resolvedOptions().timeZone === BANGKOK_TIME_ZONE) {
      return "th";
    }
  } catch {
    // Time zone detection can be unavailable.
  }
  return "en";
}

const formatMessage: Translate = (message, ...values) =>
  message.replace(/\{(\d+)\}/g, (placeholder, index: string) => {
    const value = values[Number(index)];
    return value === undefined ? placeholder : String(value);
  });

export function createTranslator(
  language: Language,
  messages?: Readonly<Record<string, string>> | null,
): Translate {
  return (message, ...values) => {
    const dict = messages === undefined ? cachedEnglishMessages : messages;
    const text =
      languageSwitchEnabled && language === "en" && dict && Object.hasOwn(dict, message)
        ? dict[message]
        : message;
    return values.length ? formatMessage(text, ...values) : text;
  };
}

interface LanguageContextValue {
  language: Language;
  setLanguage: (language: Language) => void;
  t: Translate;
}

export const LanguageContext = createContext<LanguageContextValue>({
  language: "th",
  setLanguage: () => {},
  t: formatMessage,
});

export function useLanguage() {
  return useContext(LanguageContext);
}
