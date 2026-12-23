import { useAnimatedNumber } from "../../hooks/useAnimatedNumber";

interface AnimatedMetricProps {
  value: number;
  format?: (value: number) => string;
  durationMs?: number;
}

/** Isolates 60fps number tweening to a leaf node so parent tables/charts never re-render during transitions. */
export function AnimatedMetric({ value, format, durationMs = 550 }: AnimatedMetricProps) {
  const animated = useAnimatedNumber(value, durationMs);
  return <>{format ? format(animated) : Math.round(animated).toLocaleString()}</>;
}
