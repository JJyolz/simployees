import { RefreshCw } from 'lucide-react';
import { useProviders } from '../../lib/queries';
import { Button } from '../../components/ui/button';
import { Chip } from '../../components/ui/chip';
import { Panel } from '../../components/ui/panel';
import { cn } from '../../lib/cn';

export function ProvidersPanel() {
  const providers = useProviders();
  return (
    <Panel
      title="Providers"
      actions={
        <Button size="sm" variant="secondary" onClick={() => void providers.refetch()} disabled={providers.isFetching}>
          <RefreshCw className={cn('size-3.5', providers.isFetching && 'animate-spin')} aria-hidden />
          {providers.isFetching ? 'Checking…' : 'Check again'}
        </Button>
      }
    >
      {providers.isError ? <p role="alert" className="text-small text-danger">{(providers.error as Error).message}</p> : null}
      <ul className="grid gap-3 sm:grid-cols-2">
        {(providers.data ?? []).map((p) => (
          <li key={p.id} className="flex flex-col gap-3 rounded-sm border border-line bg-bg-sunken p-4">
            <div className="flex items-center justify-between gap-3">
              <span className="text-body font-medium text-ink">{p.label}</span>
              <Chip tone={p.available ? 'good' : 'bad'}>{p.available ? 'Available' : 'Unavailable'}</Chip>
            </div>
            <p className="text-small text-ink-2">{p.detail}</p>
            {p.models.length ? (
              <p className="text-label text-muted">
                Models: <span className="font-mono text-ink-2">{p.models.join(', ')}</span>
              </p>
            ) : null}
            <p className="text-label text-muted">Usage data: {p.capabilities.usage}</p>
          </li>
        ))}
      </ul>
    </Panel>
  );
}
