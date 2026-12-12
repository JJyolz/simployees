import {
  BarChart3, BookOpen, Building2, CalendarClock, FolderKanban, Files, LayoutDashboard, MessagesSquare, Network,
  Settings, Sparkles, Users, Workflow, type LucideIcon,
} from 'lucide-react';

export interface NavItem { path: string; label: string; icon: LucideIcon; milestone?: number; blurb: string }

/** The main sections (directive §19). `milestone` marks the ones not built yet. */
export const NAV: NavItem[] = [
  { path: '/hq', label: 'Headquarters', icon: Building2, blurb: '' },
  { path: '/command', label: 'Command Center', icon: LayoutDashboard, blurb: 'One screen for running work, approvals, limits and alerts.' },
  { path: '/projects', label: 'Projects', icon: FolderKanban, blurb: 'Track tasks and dependencies.' },
  { path: '/deliverables', label: 'Deliverables', icon: Files, blurb: 'Review the evidence behind finished work.' },
  { path: '/employees', label: 'Employees', icon: Users, blurb: '' },
  { path: '/org', label: 'Organization', icon: Network, blurb: 'Departments, managers and the org chart.' },
  { path: '/comms', label: 'Communications', icon: MessagesSquare, blurb: 'Every message and thread between employees, and with you.' },
  { path: '/meetings', label: 'Meetings', icon: CalendarClock, blurb: 'Meetings with an agenda, turns and a written summary.' },
  { path: '/workflows', label: 'Workflows', icon: Workflow, blurb: 'Team, debate, pipeline and other ways of working together.' },
  { path: '/knowledge', label: 'Knowledge', icon: BookOpen, blurb: 'Shared company knowledge every employee can search.' },
  { path: '/skills', label: 'Skills', icon: Sparkles, blurb: 'Skills and MCP servers you can give to employees.' },
  { path: '/analytics', label: 'Analytics', icon: BarChart3, blurb: 'Usage and cost, each figure marked measured, estimated or unavailable.' },
  { path: '/settings', label: 'Settings', icon: Settings, blurb: '' },
];
