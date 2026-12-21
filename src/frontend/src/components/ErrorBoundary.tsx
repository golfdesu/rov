import { StableButtonLabel } from "./StableButtonLabel";
import { Component, type ContextType, type ErrorInfo, type ReactNode } from "react";
import { LanguageContext } from "../i18n/language";
import { isStaleChunkError, tryRecoverFromStaleChunk } from "../utils/chunkRecovery";
import { captureAnalyticsEvent } from "../utils/analytics";
import { trackTelemetryEvent } from "../utils/telemetry";

interface ErrorBoundaryProps {
  children: ReactNode;
  fallback?: ReactNode;
  /** Changing this key clears a caught error, e.g. when switching tabs */
  resetKey?: string;
}

interface ErrorBoundaryState {
  error: Error | null;
  resetKey?: string;
}

/** Keeps a crash inside one section from blanking the whole page. */
export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  static override contextType = LanguageContext;
  override state: ErrorBoundaryState = { error: null, resetKey: this.props.resetKey };

  static getDerivedStateFromError(error: Error): Partial<ErrorBoundaryState> {
    return { error };
  }

  static getDerivedStateFromProps(props: ErrorBoundaryProps, state: ErrorBoundaryState) {
    return props.resetKey !== state.resetKey ? { error: null, resetKey: props.resetKey } : null;
  }

  override componentDidCatch(error: Error, info: ErrorInfo) {
    if (this.props.fallback !== undefined) return;
    if (isStaleChunkError(error) && tryRecoverFromStaleChunk()) return;
    captureAnalyticsEvent("ui_error_boundary", {
      message: (error?.message || "unknown").slice(0, 200),
    });
    trackTelemetryEvent("ui_error_boundary", 1, false);
    console.error("UI error:", error, info.componentStack);
  }

  override render() {
    if (!this.state.error) return this.props.children;
    if (this.props.fallback !== undefined) return this.props.fallback;
    const { t } = this.context as ContextType<typeof LanguageContext>;
    const staleChunk = isStaleChunkError(this.state.error);
    return (
      <div role="alert" className="m-4 bg-red/10 p-4 text-sm text-red">
        <p className="font-semibold">{t("เกิดข้อผิดพลาดในส่วนนี้")}</p>
        <p className="mt-1 font-mono text-xs break-words text-muted">{this.state.error.message}</p>
        <button
          type="button"
          onClick={() => {
            if (staleChunk) {
              window.location.reload();
              return;
            }
            this.setState({ error: null });
          }}
          className="mt-3 inline-flex min-h-8 items-center border border-transparent bg-line px-3 py-1 text-xs text-ink hover:bg-line-strong focus-visible:outline-2 focus-visible:outline-gold"
        >
          <StableButtonLabel message="ลองใหม่" />
        </button>
      </div>
    );
  }
}
