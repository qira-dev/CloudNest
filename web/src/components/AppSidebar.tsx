import {
  Cloud, CloudUpload, Download, Folder, House, Link, Menu, Moon, Settings as SettingsIcon, Sun, X,
} from 'lucide-react';
import { useI18n } from '../i18n-context.js';
import type { NavItem } from '../router.js';

const NAV_KEYS: Record<NavItem, keyof import('../i18n.js').AppStrings['nav']> = {
  Dashboard: 'dashboard',
  Files: 'files',
  Uploads: 'uploads',
  Downloads: 'downloads',
  'Shared Links': 'sharedLinks',
  'Cloud Accounts': 'cloudAccounts',
  Settings: 'settings',
};

const NAV_ICONS: Record<NavItem, typeof Cloud> = {
  Dashboard: House,
  Files: Folder,
  Uploads: CloudUpload,
  Downloads: Download,
  'Shared Links': Link,
  'Cloud Accounts': Cloud,
  Settings: SettingsIcon,
};

export function AppSidebar({
  visibleNav,
  active,
  mobileNavOpen,
  onToggleMobileNav,
  onCloseMobileNav,
  onNavigate,
  health,
  uiMode,
  onRequestModeSwitch,
  theme,
  onToggleTheme,
}: {
  visibleNav: readonly NavItem[];
  active: NavItem;
  mobileNavOpen: boolean;
  onToggleMobileNav: () => void;
  onCloseMobileNav: () => void;
  onNavigate: (item: NavItem) => void;
  health: { status: string; version: string } | null;
  uiMode: 'personal' | 'business';
  onRequestModeSwitch: (target: 'personal' | 'business') => void;
  theme: 'light' | 'dark';
  onToggleTheme: () => void;
}) {
  const { t, tf } = useI18n();
  const navLabel = (item: NavItem): string => t.nav[NAV_KEYS[item]];

  return (
    <aside className="sidebar">
      <div className="brand">
        <span className="brand-mark" aria-hidden="true"><Cloud size={19} strokeWidth={2} /></span>
        <span className="brand-name">CloudNest</span>
        <button
          type="button"
          className="mobile-nav-toggle"
          aria-label={mobileNavOpen ? t.common.close : t.nav.aria}
          aria-expanded={mobileNavOpen}
          aria-controls="primary-navigation"
          onClick={onToggleMobileNav}
          onKeyDown={(e) => {
            if (e.key === 'Escape' && mobileNavOpen) onCloseMobileNav();
          }}
        >
          {mobileNavOpen ? <X size={19} aria-hidden="true" /> : <Menu size={19} aria-hidden="true" />}
        </button>
      </div>
      <nav
        id="primary-navigation"
        className={`nav${mobileNavOpen ? ' is-open' : ''}`}
        aria-label={t.nav.aria}
        onKeyDown={(e) => {
          if (e.key === 'Escape' && mobileNavOpen) {
            onCloseMobileNav();
            document.querySelector<HTMLButtonElement>('.mobile-nav-toggle')?.focus();
          }
        }}
      >
        {visibleNav.map((item) => {
          const Icon = NAV_ICONS[item];
          return (
            <button
              key={item}
              type="button"
              className={`nav-item${active === item ? ' active' : ''}`}
              aria-current={active === item ? 'page' : undefined}
              onClick={() => {
                onNavigate(item);
                onCloseMobileNav();
                if (window.matchMedia('(max-width: 767px)').matches) {
                  document.querySelector<HTMLButtonElement>('.mobile-nav-toggle')?.focus();
                }
              }}
            >
              <Icon className="nav-icon" size={20} strokeWidth={1.9} aria-hidden="true" />
              <span>{navLabel(item)}</span>
            </button>
          );
        })}
      </nav>
      <div className="sidebar-footer">
        <span className="status-line">
          <span className={health ? 'status-dot status-ok' : 'status-dot status-down'} aria-hidden="true" />
          <span
            className="status-text"
            title={health ? tf(t.shell.status.connected, { version: health.version }) : t.shell.status.down}
          >
            {health ? tf(t.shell.status.connected, { version: health.version }) : t.shell.status.down}
          </span>
        </span>
        <div className="mode-pill" role="group" aria-label={t.uiMode.switchAria}>
          <button
            type="button"
            className={`mode-seg${uiMode === 'personal' ? ' active' : ''}`}
            aria-pressed={uiMode === 'personal'}
            onClick={() => onRequestModeSwitch('personal')}
          >
            {t.uiMode.personal}
          </button>
          <button
            type="button"
            className={`mode-seg${uiMode === 'business' ? ' active' : ''}`}
            aria-pressed={uiMode === 'business'}
            onClick={() => onRequestModeSwitch('business')}
          >
            {t.uiMode.business}
          </button>
        </div>
        <button
          type="button"
          className="btn-logout"
          aria-label={theme === 'dark' ? t.shell.theme.toLight : t.shell.theme.toDark}
          title={theme === 'dark' ? t.shell.theme.toLight : t.shell.theme.toDark}
          onClick={onToggleTheme}
        >
          {theme === 'dark' ? <Sun size={14} aria-hidden="true" /> : <Moon size={14} aria-hidden="true" />}
          <span>{theme === 'dark' ? t.shell.theme.light : t.shell.theme.dark}</span>
        </button>
      </div>
    </aside>
  );
}
