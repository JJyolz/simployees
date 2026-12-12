import type { QueryClient, QueryKey } from '@tanstack/react-query';

/**
 * Read a query again because something changed on the server.
 *
 * `invalidateQueries` alone is not enough while the query's FIRST fetch is still in flight: with no data yet there is
 * nothing to restart, so it joins that request, and that request was sent before the change and cannot contain it. The
 * list then looks fresh and never updates (P8: a hire made while the Employees list was loading never showed up).
 * Dropping the in-flight request first makes the refetch start after the change.
 */
export function refresh(qc: QueryClient, queryKey: QueryKey): void {
  void qc.cancelQueries({ queryKey }).then(() => qc.invalidateQueries({ queryKey }));
}
