import { Navigate, useLocation } from 'react-router';
import { NAV } from '../nav';
import { PageHeader } from '../components/PageHeader';
import { EmptyState } from '../components/ui/empty-state';

/** Honest placeholder for sections that are not built yet. */
export function MilestonePage() {
  const { pathname } = useLocation();
  const item = NAV.find((n) => n.path === pathname);
  if (!item?.milestone) return <Navigate to="/employees" replace />;
  return (
    <div className="mx-auto max-w-[1200px] px-4 py-6 min-[900px]:px-8 min-[900px]:py-10">
      <PageHeader title={item.label} />
      <EmptyState icon={item.icon} title={`Arrives in Milestone ${item.milestone}`}>
        {item.blurb} This screen is not built yet, so nothing here is simulated.
      </EmptyState>
    </div>
  );
}
