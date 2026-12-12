import { describe, expect, it } from 'vitest';
import { waitingForYou } from './waiting';

describe('U1: what waits for the CEO', () => {
  it('counts tool approvals and tasks awaiting approval, like the Command Center', () => {
    expect(waitingForYou([{}, {}], [{ status: 'awaiting_approval' }, { status: 'in_progress' }, { status: 'awaiting_approval' }])).toBe(4);
  });
  it('is zero while nothing has loaded', () => {
    expect(waitingForYou(undefined, undefined)).toBe(0);
  });
});
