/**
 * Lightweight History API router for the CloudNest SPA.
 * Maps sidebar navigation items and Settings subsections to clean URLs so
 * browser Back/Forward, direct links, and page refreshes preserve state.
 */

export const NAV_ITEMS = [
  'Dashboard',
  'Files',
  'Uploads',
  'Downloads',
  'Shared Links',
  'Cloud Accounts',
  'Settings',
] as const;

export type NavItem = (typeof NAV_ITEMS)[number];
export type SettingsRouteSection = 'general' | 'users';

export const NAV_PATHS: Record<NavItem, string> = {
  Dashboard: '/dashboard',
  Files: '/files',
  Uploads: '/uploads',
  Downloads: '/downloads',
  'Shared Links': '/shared-links',
  'Cloud Accounts': '/cloud-accounts',
  Settings: '/settings',
};

export interface ParsedRoute {
  nav: NavItem;
  settingsSection: SettingsRouteSection;
}

export function parseRoute(pathname: string): ParsedRoute {
  const clean = pathname.replace(/\/+$/, '') || '/';
  switch (clean) {
    case '/':
    case '/dashboard':
      return { nav: 'Dashboard', settingsSection: 'general' };
    case '/files':
      return { nav: 'Files', settingsSection: 'general' };
    case '/uploads':
      return { nav: 'Uploads', settingsSection: 'general' };
    case '/downloads':
      return { nav: 'Downloads', settingsSection: 'general' };
    case '/shared-links':
      return { nav: 'Shared Links', settingsSection: 'general' };
    case '/cloud-accounts':
      return { nav: 'Cloud Accounts', settingsSection: 'general' };
    case '/settings/users':
      return { nav: 'Settings', settingsSection: 'users' };
    default:
      if (clean === '/settings' || clean.startsWith('/settings/')) {
        return { nav: 'Settings', settingsSection: 'general' };
      }
      return { nav: 'Dashboard', settingsSection: 'general' };
  }
}

export function routePathFor(nav: NavItem, settingsSection: SettingsRouteSection = 'general'): string {
  if (nav === 'Settings' && settingsSection === 'users') return '/settings/users';
  return NAV_PATHS[nav];
}

export function pushRoute(nav: NavItem, settingsSection: SettingsRouteSection = 'general'): void {
  if (typeof window === 'undefined') return;
  const target = routePathFor(nav, settingsSection);
  if (window.location.pathname !== target) {
    window.history.pushState({ nav, settingsSection }, '', target);
  }
}

export function replaceRoute(nav: NavItem, settingsSection: SettingsRouteSection = 'general'): void {
  if (typeof window === 'undefined') return;
  const target = routePathFor(nav, settingsSection);
  if (window.location.pathname !== target || window.location.search !== '') {
    window.history.replaceState({ nav, settingsSection }, '', target);
  }
}
