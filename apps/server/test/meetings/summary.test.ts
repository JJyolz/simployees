import { describe, expect, it } from 'vitest';
import { parseSummary } from '../../src/meetings/summary';

describe('parseSummary', () => {
  it('reads a fenced JSON reply and drops placeholder list entries a small model writes ("[]", blanks)', () => {
    const r = parseSummary('```json\n{"summary":"S","decisions":["[]"," "],"disagreements":["Friday or next week"],"actionItems":[{"title":"Load test","ownerName":"Omar"}]}\n```');
    expect(r).toEqual({ parseFailed: false, summary: { summary: 'S', decisions: [], disagreements: ['Friday or next week'], actionItems: [{ title: 'Load test', ownerName: 'Omar' }] } });
  });
  it('a reply with the wrong shape keeps the raw text', () => {
    expect(parseSummary('{"summary": 3}')).toEqual({ parseFailed: true, summary: { summary: '{"summary": 3}', decisions: [], disagreements: [], actionItems: [] } });
  });
});
