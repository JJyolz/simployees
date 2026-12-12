import { useEffect } from 'react';
import { useLocation } from 'react-router';
import { NAV } from '../nav';
import { BRAND } from './brand';

const APP = BRAND;

/** "<Section> · Simployees" for a path; a sub-page (/projects/:id) takes its section's name. */
export function titleFor(pathname: string): string {
  if (pathname === '/welcome') return `Welcome · ${APP}`;
  const item = NAV.find((n) => pathname === n.path || pathname.startsWith(`${n.path}/`));
  return item ? `${item.label} · ${APP}` : APP;
}

/** Keeps the tab and history titles in step with the route. Renders nothing. */
export function RouteTitle() {
  const { pathname } = useLocation();
  useEffect(() => { document.title = titleFor(pathname); }, [pathname]);
  return null;
}
