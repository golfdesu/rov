/**
 * Shared, frozen empty defaults for optional props. A literal `= []` or `= {}` in a parameter list creates a new
 * object on every render, which defeats React.memo and hook dependency arrays (oxlint
 * react/no-object-type-as-default-prop). Frozen so an accidental push throws instead of leaking across components.
 */
export const EMPTY_LIST = Object.freeze([]) as never[];
export const EMPTY_RECORD = Object.freeze({}) as Record<string, never>;
