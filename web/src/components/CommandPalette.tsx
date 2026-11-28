import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Cloud, CloudUpload, Download, File as FileIcon, Folder, House, Layers, Link, Moon, Search, Settings, Sun, UsersRound,
} from 'lucide-react';
import { api } from '../api.js';
import { formatBytes } from '../i18n.js';
import type { NavItem, SettingsRouteSection } from '../router.js';

interface CommandEntry {
  id: string;
  group: 'Navigation' | 'Actions' | 'Files';
  label: string;
  hint?: string;
  icon: typeof House;
  run: () => void;
}

export function CommandPalette({
  open,
  onClose,
  isAdmin,
  tier,
  theme,
  onNavigate,
  onToggleTheme,
  onSwitchMode,
  onOpenFile,
}: {
  open: boolean;
  onClose: () => void;
  isAdmin: boolean;
  tier: 'personal' | 'business';
  theme: 'light' | 'dark';
  onNavigate: (nav: NavItem, section?: SettingsRouteSection) => void;
  onToggleTheme: () => void;
  onSwitchMode: (target: 'personal' | 'business') => void;
  onOpenFile: (name: string) => void;
}) {
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const [fileHits, setFileHits] = useState<Array<{ id: string; originalName: string; sizeBytes: number }>>([]);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) {
      setQuery('');
      setFileHits([]);
      setActiveIndex(0);
      return;
    }
    const timer = window.setTimeout(() => inputRef.current?.focus(), 20);
    return () => window.clearTimeout(timer);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const text = query.trim();
    if (text.length < 2) {
      setFileHits([]);
      return;
    }
    let cancelled = false;
    const timer = window.setTimeout(() => {
      api.listFiles(6, 0, text, undefined, tier)
        .then((res) => {
          if (cancelled || res.status !== 200) return;
          setFileHits((res.data as { files?: Array<{ id: string; originalName: string; sizeBytes: number }> }).files ?? []);
        })
        .catch(() => undefined);
    }, 150);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [open, query, tier]);

  const entries = useMemo<CommandEntry[]>(() => {
    const base: CommandEntry[] = [
      { id: 'nav-dashboard', group: 'Navigation', label: 'Go to Dashboard', hint: '/dashboard', icon: House, run: () => onNavigate('Dashboard') },
      { id: 'nav-files', group: 'Navigation', label: 'Go to Files & Trash', hint: '/files', icon: Folder, run: () => onNavigate('Files') },
      { id: 'nav-uploads', group: 'Navigation', label: 'Go to Uploads', hint: '/uploads', icon: CloudUpload, run: () => onNavigate('Uploads') },
      { id: 'nav-downloads', group: 'Navigation', label: 'Go to Downloads', hint: '/downloads', icon: Download, run: () => onNavigate('Downloads') },
      { id: 'nav-shares', group: 'Navigation', label: 'Go to Shared Links', hint: '/shared-links', icon: Link, run: () => onNavigate('Shared Links') },
    ];
    if (isAdmin) {
      base.push(
        { id: 'nav-accounts', group: 'Navigation', label: 'Go to Cloud Accounts', hint: '/cloud-accounts', icon: Cloud, run: () => onNavigate('Cloud Accounts') },
        { id: 'nav-settings', group: 'Navigation', label: 'Go to Settings', hint: '/settings', icon: Settings, run: () => onNavigate('Settings', 'general') },
        { id: 'nav-users', group: 'Navigation', label: 'Manage Users & Roles', hint: '/settings/users', icon: UsersRound, run: () => onNavigate('Settings', 'users') },
      );
    }
    base.push(
      {
        id: 'act-theme',
        group: 'Actions',
        label: theme === 'dark' ? 'Switch to Light Theme' : 'Switch to Dark Theme',
        icon: theme === 'dark' ? Sun : Moon,
        run: onToggleTheme,
      },
      {
        id: 'act-mode',
        group: 'Actions',
        label: tier === 'personal' ? 'Switch to Business (S3) Mode' : 'Switch to Personal Mode',
        icon: Layers,
        run: () => onSwitchMode(tier === 'personal' ? 'business' : 'personal'),
      },
    );

    const q = query.trim().toLowerCase();
    const filtered = q
      ? base.filter((e) => e.label.toLowerCase().includes(q) || (e.hint?.toLowerCase().includes(q) ?? false))
      : base;

    const files: CommandEntry[] = fileHits.map((f) => ({
      id: `file-${f.id}`,
      group: 'Files',
      label: f.originalName,
      hint: formatBytes(f.sizeBytes),
      icon: FileIcon,
      run: () => onOpenFile(f.originalName),
    }));

    return [...files, ...filtered];
  }, [isAdmin, theme, tier, query, fileHits, onNavigate, onToggleTheme, onSwitchMode, onOpenFile]);

  useEffect(() => {
    setActiveIndex(0);
  }, [query, fileHits.length]);

  if (!open) return null;

  function runEntry(entry: CommandEntry) {
    onClose();
    entry.run();
  }

  return (
    <div className="cmdk-backdrop" onClick={onClose}>
      <div
        className="cmdk-dialog"
        role="dialog"
        aria-modal="true"
        aria-label="Command palette"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="cmdk-input-row">
          <Search size={16} className="muted" aria-hidden="true" />
          <input
            ref={inputRef}
            className="cmdk-input"
            type="text"
            placeholder="Jump to a page, file, or action…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                e.preventDefault();
                onClose();
              } else if (e.key === 'ArrowDown') {
                e.preventDefault();
                setActiveIndex((i) => (entries.length ? (i + 1) % entries.length : 0));
              } else if (e.key === 'ArrowUp') {
                e.preventDefault();
                setActiveIndex((i) => (entries.length ? (i - 1 + entries.length) % entries.length : 0));
              } else if (e.key === 'Enter' && entries[activeIndex]) {
                e.preventDefault();
                runEntry(entries[activeIndex]!);
              }
            }}
          />
          <kbd className="cmdk-kbd">Esc</kbd>
        </div>

        <div className="cmdk-list" role="listbox">
          {entries.length === 0 ? (
            <p className="muted small" style={{ padding: '14px 16px', margin: 0 }}>
              No matching commands or files.
            </p>
          ) : (
            entries.map((entry, idx) => {
              const Icon = entry.icon;
              return (
                <button
                  key={entry.id}
                  type="button"
                  role="option"
                  aria-selected={idx === activeIndex}
                  className={`cmdk-item${idx === activeIndex ? ' active' : ''}`}
                  onMouseEnter={() => setActiveIndex(idx)}
                  onClick={() => runEntry(entry)}
                >
                  <Icon size={15} aria-hidden="true" />
                  <span className="cmdk-item-label ellipsis">{entry.label}</span>
                  {entry.hint && <span className="muted small">{entry.hint}</span>}
                </button>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
}
