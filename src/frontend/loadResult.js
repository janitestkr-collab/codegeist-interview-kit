/**
 * Apply a resolver load result to view state. A failed (re)load clears the previously rendered
 * state, so an old approval badge, restriction info, or zero-filled KPI is never shown as if it
 * were current (docs/DECISION_MODEL.md §8).
 */
export function applyLoadResult(res, fallbackError) {
  if (res?.ok) {
    return { state: res, errorMsg: null };
  }
  return { state: null, errorMsg: res?.error || fallbackError };
}
