import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { TopBar } from './TopBar';
import { ProviderBadge } from './ProviderBadge';
import { mockFetch } from '../test/fetch';
import { renderWithQuery } from '../test/render';

afterEach(() => vi.unstubAllGlobals());
const boot = (testMode: boolean) => ({ company: { name: 'Acme' }, settings: {}, departments: [], employees: [], seq: 0, testMode });

describe('simulated labels', () => {
  it('the top bar shows a persistent test-mode chip when the server runs simulated agents', async () => {
    mockFetch({ 'GET /api/bootstrap': boot(true) });
    renderWithQuery(<TopBar />);
    expect(await screen.findByText('TEST MODE — simulated agents')).toBeInTheDocument();
  });

  it('U6: the chip has a short form for narrow windows, so it never clips mid-word', async () => {
    mockFetch({ 'GET /api/bootstrap': boot(true) });
    renderWithQuery(<TopBar />);
    const long = await screen.findByText('TEST MODE — simulated agents');
    expect(long.className).toMatch(/max-\[1299px\]:hidden|min-\[1300px\]/);
    expect(screen.getByText('TEST MODE')).toBeInTheDocument();
  });

  it('no chip in a normal run', async () => {
    mockFetch({ 'GET /api/bootstrap': boot(false) });
    renderWithQuery(<TopBar />);
    await screen.findByText('Acme');
    expect(screen.queryByText(/TEST MODE/)).not.toBeInTheDocument();
  });

  it('the mock provider reads "Mock (simulated)"', () => {
    render(<ProviderBadge provider="mock" model="mock" />);
    expect(screen.getByText('Mock (simulated)')).toBeInTheDocument();
  });
});
