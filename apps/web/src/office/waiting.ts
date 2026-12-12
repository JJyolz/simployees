/** What waits for the CEO: pending tool approvals plus tasks reported done that need approval (the Command Center counts both). */
export const waitingForYou = (approvals: readonly unknown[] | undefined, tasks: readonly { status: string }[] | undefined): number =>
  (approvals?.length ?? 0) + (tasks ?? []).filter((t) => t.status === 'awaiting_approval').length;
