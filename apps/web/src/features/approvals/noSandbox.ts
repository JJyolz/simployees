/** SEC-3: Simployees restricts agents at the application level only; the OS does not isolate what an approved command does. */
export const NO_SANDBOX = 'Approved commands run as your Windows user with no sandbox: they can read your files and control Simployees.';
export const IN_SANDBOX = 'Approved commands run in a Windows sandbox: only the workspace is writable, your other files, Simployees and the network are out of reach, and Stop ends everything they started.';
export const SANDBOX_DOWN = 'The Windows sandbox is not available, so Simployees refuses to run commands. See Settings for the reason.';

/** P0 item 3: what an approved command can reach, as this server reports it (undefined: an older server that does not say). */
export const sandboxNote = (isolation: boolean | undefined) => isolation === true ? IN_SANDBOX : isolation === false ? SANDBOX_DOWN : NO_SANDBOX;

/** Approvals that write files or run programs (risk like `write`, `exec`, `exec+network`). */
export const runsOnYourMachine = (a: { kind: string; detail: { risk?: unknown } }) =>
  a.kind !== 'merge' && /\b(write|exec|recovery)\b/.test(String(a.detail.risk ?? ''));

export function impact(a: { kind: string; detail: { risk?: string }; simulated?: boolean }) {
  if (a.detail.risk === 'recovery') return 'This may already have run before the restart. Check the result and exact arguments before allowing another attempt.';
  if (a.simulated) return 'Simulation only. This decision affects the demo company.';
  if (a.kind === 'merge') return 'Approval attempts to merge these changes into the project branch.';
  const risk = a.detail.risk ?? '';
  if (risk.includes('exec')) return risk.includes('network') ? 'Runs a command with network access.' : 'Runs a command on this computer.';
  if (risk.includes('write')) return 'Can create or change files in the workspace.';
  if (risk.includes('network')) return 'Can send information outside the workspace.';
  return 'Approval allows this specific request to proceed.';
}
