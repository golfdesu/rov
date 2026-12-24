import type { components } from "../api/generated";
import { useLanguage } from "../i18n/language";
import type { BillingPaymentMethod } from "../utils/billingMoney";

type Duration = components["schemas"]["BillingPackage"]["days"];

interface BillingPlanControlsProps {
  sectionId: string;
  busy: boolean;
  paymentMethod: BillingPaymentMethod;
  onPaymentMethodChange: (method: BillingPaymentMethod) => void;
  availableDurations: readonly Duration[];
  effectiveDuration: Duration;
  setDuration: (days: Duration) => void;
  maxSavingsPct: number;
}

export function BillingPlanControls({
  sectionId,
  busy,
  paymentMethod,
  onPaymentMethodChange,
  availableDurations,
  effectiveDuration,
  setDuration,
  maxSavingsPct,
}: BillingPlanControlsProps) {
  const { t } = useLanguage();
  const durIdx = Math.max(0, availableDurations.indexOf(effectiveDuration));
  const durCols = availableDurations.length === 2 ? "grid-cols-2" : availableDurations.length === 1 ? "grid-cols-1" : "grid-cols-3";
  const durWidth = availableDurations.length === 2 ? "w-[calc((100%-0.5rem)/2)]" : availableDurations.length === 1 ? "w-[calc(100%-0.5rem)]" : "w-[calc((100%-0.5rem)/3)]";
  return (
    <>
      <fieldset
        className="relative mx-auto grid w-full max-w-md grid-cols-2 bg-bg/75 p-1"
        disabled={busy}
      >
        <legend className="sr-only">{t("ช่องทางชำระเงิน")}</legend>
        <span
          aria-hidden="true"
          className={`pointer-events-none absolute inset-y-1 left-1 w-[calc((100%-0.5rem)/2)] bg-gold/15 transition-transform duration-200 motion-reduce:transition-none ${paymentMethod === "promptpay" ? "" : "translate-x-full"}`}
        />
        {(["promptpay", "card"] as const).map((method) => (
          <label key={method} className="relative min-w-0 cursor-pointer">
            <input
              className="peer sr-only"
              type="radio"
              name={`${sectionId}-payment-method`}
              checked={paymentMethod === method}
              onChange={() => onPaymentMethodChange(method)}
            />
            <span className="flex h-full min-h-10 items-center justify-center px-2 text-center text-xs font-semibold text-muted hover:text-ink peer-checked:text-gold peer-focus-visible:outline-2 peer-focus-visible:outline-gold peer-disabled:opacity-50 sm:text-sm">
              {method === "promptpay" ? t("PromptPay (สำหรับคนไทย)") : t("บัตร / Apple Pay · USD")}
            </span>
          </label>
        ))}
      </fieldset>
      {availableDurations.length > 0 && (
        <fieldset
          className={`relative mx-auto grid w-full max-w-sm ${durCols} bg-bg/75 p-1`}
          disabled={busy}
        >
          <legend className="sr-only">{t("ระยะเวลาแพ็ก")}</legend>
          <span
            aria-hidden="true"
            className={`pointer-events-none absolute inset-y-1 left-1 ${durWidth} bg-gold/15 transition-transform duration-200 motion-reduce:transition-none`}
            style={{ transform: `translateX(${durIdx * 100}%)` }}
          />
          {availableDurations.map((days) => (
            <label key={days} className="relative min-w-0 cursor-pointer">
              <input
                className="peer sr-only"
                type="radio"
                name={`${sectionId}-duration`}
                checked={effectiveDuration === days}
                onChange={() => setDuration(days)}
              />
              <span className="flex min-h-10 items-center justify-center gap-1.5 px-2 text-sm font-semibold text-muted hover:text-ink peer-checked:text-gold peer-focus-visible:outline-2 peer-focus-visible:outline-gold peer-disabled:opacity-50">
                <span>{t("{0} วัน", days)}</span>
                {days === 90 && maxSavingsPct > 0 && (
                  <span className="border border-transparent bg-good/15 px-1.5 py-0.5 font-mono text-[10px] leading-none font-bold text-good">
                    -{maxSavingsPct}%
                  </span>
                )}
              </span>
            </label>
          ))}
        </fieldset>
      )}
    </>
  );
}
