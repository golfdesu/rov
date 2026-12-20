import { cloneElement, isValidElement, useId, type ReactElement, type ReactNode } from "react";

interface FormFieldProps {
  label: ReactNode;
  htmlFor?: string;
  hint?: ReactNode;
  error?: ReactNode;
  className?: string;
  labelClassName?: string;
  children: ReactNode;
}

/** Shared form field wrapper: connects label, hint and error copy to the control via id / aria-describedby. */
export function FormField({
  label,
  htmlFor,
  hint,
  error,
  className = "",
  labelClassName = "",
  children,
}: FormFieldProps) {
  const autoId = useId();
  const controlId = htmlFor ?? autoId;
  const descId = error ? `${controlId}-error` : hint ? `${controlId}-hint` : undefined;
  const control =
    isValidElement<{ id?: string; "aria-describedby"?: string; invalid?: boolean }>(children) && !htmlFor
      ? cloneElement(children as ReactElement<{ id?: string; "aria-describedby"?: string }>, {
          id: children.props.id ?? controlId,
          ...(descId ? { "aria-describedby": children.props["aria-describedby"] ?? descId } : {}),
        })
      : children;

  return (
    <div className={`flex min-w-0 flex-col gap-1 ${className}`}>
      <label htmlFor={controlId} className={`font-display text-xs font-semibold text-muted ${labelClassName}`}>
        {label}
      </label>
      {control}
      {error ? (
        <p id={`${controlId}-error`} role="alert" className="text-[11px] leading-snug text-red">
          {error}
        </p>
      ) : hint ? (
        <p id={`${controlId}-hint`} className="text-[11px] leading-snug text-dim">
          {hint}
        </p>
      ) : null}
    </div>
  );
}
