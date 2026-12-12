import type { Bootstrap } from './types';
import { createContext } from 'react';

declare const __SIMPLOYEES_P1__: boolean;

const legacy = { objectivePlan: false, correctedStats: false, restore: false, monthlyBudgets: false, requiredEvidence: false, nudge: false };
const paired = { objectivePlan: false, correctedStats: true, restore: true, monthlyBudgets: true, requiredEvidence: true, nudge: true };
/** Newer servers only; absent means unsupported. isolation undefined: the server does not say (older builds ran commands on the host). */
type Newer = { proposals?: boolean; overnight?: boolean; isolation?: boolean; cliConnector?: boolean };

export const ServerContracts = createContext<typeof legacy & Newer>(legacy);
export function contractsFor(currentRuntime: boolean, caps?: Bootstrap['capabilities']): typeof legacy & Newer {
  // Compatibility with the paired P1 build before explicit capabilities were added.
  if (!caps) return __SIMPLOYEES_P1__ && currentRuntime ? paired : legacy;
  const p0 = caps.p0 === true;
  return { correctedStats: p0, restore: p0, monthlyBudgets: p0, requiredEvidence: caps.taskEvidence === true,
    nudge: caps.taskNudge === true, objectivePlan: caps.objectivePlan === true, proposals: caps.objectiveProposals === true,
    overnight: caps.overnight === true, isolation: caps.isolation, cliConnector: caps.cliConnector === true };
}
