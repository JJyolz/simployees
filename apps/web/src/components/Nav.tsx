import { NavLink } from 'react-router';
import { NAV } from '../nav';
import { cn } from '../lib/cn';
import { BRAND } from '../lib/brand';
import { BrandMark } from './BrandMark';

const headings: Record<string, string> = {
  '/hq': 'Overview', '/projects': 'Work', '/employees': 'People', '/workflows': 'Resources', '/analytics': 'Management',
};

export function Nav() {
  return (
    <nav aria-label="Main" className="flex h-full w-[var(--nav-w)] shrink-0 flex-col border-r border-line bg-bg-sunken max-[899px]:w-14">
      <div className="flex h-[var(--topbar-h)] items-center gap-3 border-b border-line px-5 max-[899px]:justify-center max-[899px]:px-0">
        <span aria-hidden className="flex size-7 items-center justify-center rounded-sm bg-bg ring-1 ring-line">
          <BrandMark className="size-5" color="var(--action)" />
        </span>
        <span className="text-[17px] font-medium tracking-[-0.02em] text-ink max-[899px]:sr-only">{BRAND}</span>
      </div>
      <ul className="flex flex-1 flex-col gap-0.5 overflow-y-auto p-3 max-[899px]:px-1.5">
        {NAV.map(({ path, label, icon: Icon, milestone }) => (
          <li key={path}>
            {headings[path] && <p className="mb-1 mt-3 px-3 text-[10px] font-semibold uppercase tracking-[0.14em] text-muted max-[899px]:hidden">{headings[path]}</p>}
            <NavLink
              to={path}
              aria-label={label}
              title={label}
              className={({ isActive }) => cn(
                'row-hover relative flex h-9 items-center gap-3 rounded-sm px-3 text-small font-medium max-[899px]:justify-center max-[899px]:px-0',
                isActive ? 'bg-action/10 text-action before:absolute before:inset-y-2 before:left-0 before:w-0.5 before:rounded-full before:bg-action'
                  : 'text-ink-2 hover:text-ink',
              )}
            >
              <Icon className="size-4 shrink-0" aria-hidden />
              <span className="flex-1 truncate max-[899px]:hidden">{label}</span>
              {milestone ? <span className="font-mono text-label text-muted max-[899px]:hidden" title={`Arrives in Milestone ${milestone}`}>M{milestone}</span> : null}
            </NavLink>
          </li>
        ))}
      </ul>
      <p className="border-t border-line px-5 py-4 text-label text-muted max-[899px]:hidden">Local server · 127.0.0.1</p>
    </nav>
  );
}
