import { Deliverables } from './features/projects/Deliverables';
import { lazy, Suspense } from 'react';
import { Navigate, Route, Routes } from 'react-router';
import { AppShell } from './components/AppShell';
import { CommsPage } from './features/comms/CommsPage';
import { AnalyticsPage } from './features/analytics/AnalyticsPage';
import { CommandCenter } from './features/command/CommandCenter';
import { EmployeesPage } from './features/employees/EmployeesPage';
import { KnowledgePage } from './features/knowledge/KnowledgePage';
import { MeetingsPage } from './features/meetings/MeetingsPage';
import { OrgPage } from './features/org/OrgPage';
import { ProjectsPage } from './features/projects/ProjectsPage';
import { MilestonePage } from './features/MilestonePage';
import { Wizard } from './features/onboarding/Wizard';
import { SettingsPage } from './features/settings/SettingsPage';
import { SkillsPage } from './features/skills/SkillsPage';
import { WorkflowsPage } from './features/workflows/WorkflowsPage';
import { NAV } from './nav';
import { RouteTitle } from './lib/title';

// The office pulls in PixiJS; load it only when Headquarters opens.
const Office = lazy(() => import('./office/Office').then((m) => ({ default: m.Office })));

export function App() {
  return (
    <>
    <RouteTitle />
    <Routes>
      <Route path="/welcome" element={<Wizard />} />
      <Route element={<AppShell />}>
        <Route index element={<Navigate to="/hq" replace />} />
        <Route path="/hq" element={<Suspense fallback={null}><Office /></Suspense>} />
        <Route path="/command" element={<CommandCenter />} />
        <Route path="/analytics" element={<AnalyticsPage />} />
        <Route path="/employees" element={<EmployeesPage />} />
        <Route path="/org" element={<OrgPage />} />
        <Route path="/deliverables" element={<Deliverables />} />
        <Route path="/projects" element={<ProjectsPage />} />
        <Route path="/projects/:id" element={<ProjectsPage />} />
        <Route path="/comms" element={<CommsPage />} />
        <Route path="/meetings" element={<MeetingsPage />} />
        <Route path="/meetings/:id" element={<MeetingsPage />} />
        <Route path="/workflows" element={<WorkflowsPage />} />
        <Route path="/workflows/:id" element={<WorkflowsPage />} />
        <Route path="/knowledge" element={<KnowledgePage />} />
        <Route path="/skills" element={<SkillsPage />} />
        <Route path="/settings" element={<SettingsPage />} />
        {NAV.filter((n) => n.milestone).map((n) => <Route key={n.path} path={n.path} element={<MilestonePage />} />)}
        <Route path="*" element={<Navigate to="/employees" replace />} />
      </Route>
    </Routes>
    </>
  );
}
