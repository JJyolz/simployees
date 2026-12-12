import { useSettings } from '../../lib/queries';
import { PageHeader } from '../../components/PageHeader';
import { ApiKeyPanel } from './ApiKeyPanel';
import { ModePanel } from './ModePanel';
import { useMode } from '../demo/mode';
import { ProvidersPanel } from './ProvidersPanel';
import { SettingsForm } from './SettingsForm';
import { ConnectCliPanel } from './ConnectCliPanel';
import { useContext } from 'react';
import { ServerContracts } from '../../lib/contracts';

export function SettingsPage() {
  const settings = useSettings();
  const demo = useMode((s) => s.mode) === 'demo';
  const cli = useContext(ServerContracts).cliConnector === true;
  return (
    <div className="mx-auto flex max-w-[1200px] flex-col gap-6 px-4 py-6 min-[900px]:px-8 min-[900px]:py-10">
      <PageHeader title="Settings" lead="Choose providers and set limits. Cloud providers receive the work you assign to them." />
      <ModePanel />
      <ProvidersPanel />
      {cli && !demo ? <ConnectCliPanel /> : null}
      {settings.data ? <SettingsForm settings={settings.data} />
        : settings.isError ? <p role="alert" className="text-small text-danger">Could not load settings: {(settings.error as Error).message}</p>
        : <p className="text-small text-muted">Loading settings…</p>}
      {/* the API key is the machine's, not the company's: the demo leaves it alone */}
      {demo ? null : <ApiKeyPanel />}
    </div>
  );
}
