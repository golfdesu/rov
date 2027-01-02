import { type Message, type Translate, translateMessage, useLanguage } from "../i18n/language";
import { EMPTY_LIST } from "../utils/emptyDefaults";

interface StableButtonLabelProps {
  message: Message;
  alternatives?: readonly Message[];
  suffixes?: readonly Message[];
  className?: string;
}

function formatLabel(translate: Translate, message: Message, suffixes: readonly Message[]): string {
  return translateMessage(translate, message) + suffixes.map((part) => translateMessage(translate, part)).join("");
}

/** Keeps a toggling button a steady width across its active-language `alternatives` states. */
export function StableButtonLabel({
  message,
  alternatives = EMPTY_LIST,
  suffixes = EMPTY_LIST,
  className = "inline-grid",
}: StableButtonLabelProps) {
  const { t } = useLanguage();
  const label = formatLabel(t, message, suffixes);
  const variants = new Set<string>();
  for (const variant of [message, ...alternatives]) {
    variants.add(formatLabel(t, variant, suffixes));
  }
  variants.add(label);

  if (variants.size <= 1) {
    return className && className !== "inline-grid" ? (
      <span className={`min-w-0 max-w-full ${className}`}>{label}</span>
    ) : (
      <>{label}</>
    );
  }

  return (
    <span className={`min-w-0 max-w-full ${className}`}>
      {[...variants].map((variant) => (
        <span
          key={variant}
          aria-hidden={variant !== label}
          className={`col-start-1 row-start-1 self-center ${variant === label ? "" : "invisible"}`}
        >
          {variant}
        </span>
      ))}
    </span>
  );
}
