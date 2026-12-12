import { describe, expect, it } from 'vitest';
import { render } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { RouteTitle, titleFor } from './title';

describe('U7: every route has its own document title', () => {
  it('names each section, sub-pages included', () => {
    expect(titleFor('/hq')).toBe('Headquarters · Simployees');
    expect(titleFor('/command')).toBe('Command Center · Simployees');
    expect(titleFor('/projects/prj_1')).toBe('Projects · Simployees');
    expect(titleFor('/welcome')).toBe('Welcome · Simployees');
    expect(titleFor('/nowhere')).toBe('Simployees');
  });
  it('sets document.title from the location', () => {
    render(<MemoryRouter initialEntries={['/meetings/mtg_1']}><RouteTitle /></MemoryRouter>);
    expect(document.title).toBe('Meetings · Simployees');
  });
});

describe('Simployees brand', () => {
  it('the nav shows the new name and mark; no visible text uses the old name', async () => {
    const { Nav } = await import('../components/Nav');
    const { MemoryRouter } = await import('react-router');
    const { render, screen } = await import('@testing-library/react');
    const { container } = render(<MemoryRouter><Nav /></MemoryRouter>);
    expect(screen.getByText('Simployees')).toBeInTheDocument();
    expect(container.querySelector('[data-brand-mark]')).not.toBeNull();
    expect(container.textContent).not.toMatch(new RegExp('nex' + 'us', 'i'));
  });
});
