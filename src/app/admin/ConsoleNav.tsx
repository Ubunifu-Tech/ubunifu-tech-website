'use client';

import React, { useState } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import {
  Activity,
  Briefcase,
  Building2,
  Inbox,
  LayoutDashboard,
  FileText,
  LifeBuoy,
  MessageSquareText,
  Newspaper,
  PanelLeftClose,
  PanelLeftOpen,
  Server,
  Settings,
  Wallet,
} from 'lucide-react';
import type { Permission } from '@/lib/console/permissions';
import { NAV_COOKIE } from './nav-cookie';
import styles from './Admin.module.css';

/**
 * Console navigation.
 *
 * Hrefs carry no /admin prefix. The browser is on admin.ubunifutech.com/clients
 * — proxy.ts adds the prefix on the way in, so a link written with it would
 * 404. usePathname reports the same un-prefixed path, which is what makes the
 * comparison below work.
 */
export type NavCounts = {
  enquiries: number;
  /** Invoices past their due date, and renewal periods due to be invoiced. */
  money: number;
  documents: number;
  requests: number;
  /** Services that could not be set up, are suspended, past renewal or out of storage. */
  services: number;
};

export const ICONS = {
  home: LayoutDashboard,
  enquiries: Inbox,
  clients: Building2,
  projects: Briefcase,
  services: Server,
  money: Wallet,
  documents: FileText,
  requests: LifeBuoy,
  posts: Newspaper,
  copilot: MessageSquareText,
  activity: Activity,
  settings: Settings,
} as const;

export type Item = {
  href: string;
  label: string;
  icon: keyof typeof ICONS;
  /** Which count to show, when it is greater than zero. */
  count?: keyof NavCounts;
  /** Shown only to roles that have one of these. */
  need?: Permission[];
  /** Open to everyone, but the badge only for those whose job it is. */
  countNeed?: Permission;
  /** Other addresses that belong to this item, such as one receipt under Money. */
  also?: string[];
};

const MONEY_PAGES = ['/invoices', '/payments', '/receipts', '/refunds', '/renewals', '/finance'];

export function items(permissions: readonly Permission[]): { main: Item[]; record: Item[] } {
  // Money opens on invoices, or on the reports for a role that sees the books
  // but not the invoices.
  const moneyHref = permissions.includes('invoices') ? '/invoices' : '/finance';
  return {
    main: [
      { href: '/', label: 'Home', icon: 'home' },
      { href: '/enquiries', label: 'Enquiries', icon: 'enquiries', count: 'enquiries', need: ['enquiries'] },
      { href: '/clients', label: 'Clients', icon: 'clients' },
      { href: '/projects', label: 'Projects', icon: 'projects' },
      { href: '/services', label: 'Services', icon: 'services', count: 'services', need: ['services'] },
      {
        href: moneyHref,
        label: 'Money',
        icon: 'money',
        count: 'money',
        countNeed: 'invoices',
        need: ['invoices', 'finance'],
        also: MONEY_PAGES,
      },
      { href: '/documents', label: 'Documents', icon: 'documents', count: 'documents', need: ['documents'] },
      { href: '/requests', label: 'Requests', icon: 'requests', count: 'requests', countNeed: 'requests' },
      { href: '/posts', label: 'Journal', icon: 'posts', need: ['journal'] },
    ],
    record: [
      { href: '/copilot', label: 'Copilot', icon: 'copilot' },
      { href: '/activity', label: 'Activity', icon: 'activity' },
      { href: '/settings/team', label: 'Settings', icon: 'settings', also: ['/settings'] },
    ],
  };
}

/** What this person may open, in the menu's two groups. */
export function allowedItems(permissions: readonly Permission[]): { main: Item[]; record: Item[] } {
  const allowed = (item: Item) => !item.need || item.need.some((need) => permissions.includes(need));
  const { main, record } = items(permissions);
  return { main: main.filter(allowed), record: record.filter(allowed) };
}

/** The item the page at this address belongs to. */
export function currentItem(all: Item[], pathname: string): Item | undefined {
  const under = (href: string) => pathname === href || pathname.startsWith(`${href}/`);
  return all
    .filter((item) =>
      item.href === '/' ? pathname === '/' : under(item.href) || (item.also ?? []).some(under),
    )
    .sort((a, b) => b.href.length - a.href.length)[0];
}

/** The count on an item, for those whose job it is. */
export function itemCount(item: Item, counts: NavCounts, permissions: readonly Permission[]): number {
  return item.count && (!item.countNeed || permissions.includes(item.countNeed)) ? counts[item.count] : 0;
}

/**
 * Where an item leads from this page. Copilot, opened from a record's own
 * page, carries that record along so the conversation starts about it.
 */
export function itemHref(item: Item, pathname: string): string {
  if (item.href !== '/copilot') return item.href;
  const onRecord = /^\/(projects|clients|documents|invoices)\/(?!new$)[A-Za-z0-9_-]+$/.test(pathname);
  return onRecord ? `/copilot?about=${encodeURIComponent(pathname)}` : '/copilot';
}

export function ConsoleNav({
  counts,
  permissions,
  rail,
}: {
  counts: NavCounts;
  permissions: readonly Permission[];
  /**
   * Set in the sidebar, where the navigation can be narrowed to its icons:
   * whether it starts that way.
   */
  rail?: boolean;
}) {
  const pathname = usePathname();
  const [narrow, setNarrow] = useState(rail === true);
  const toggle = () => {
    const next = !narrow;
    setNarrow(next);
    // The shell is drawn by the layout on the server, from the same cookie,
    // so the next full load matches what is on screen now.
    const shell = document.getElementById('console-shell');
    if (shell) {
      if (next) shell.dataset.nav = 'rail';
      else delete shell.dataset.nav;
    }
    document.cookie = `${NAV_COOKIE}=${next ? 'rail' : 'wide'}; path=/; max-age=31536000; samesite=lax`;
  };
  const { main, record } = allowedItems(permissions);
  const groups = [main, record];
  const matching = currentItem([...main, ...record], pathname);

  return (
    <nav className={styles.nav} aria-label="Console">
      {groups.map((group, index) => (
        <div key={index} className={index > 0 ? styles.navRecord : styles.navMain}>
          {group.map((item) => {
            const Icon = ICONS[item.icon];
            const current = matching?.href === item.href;
            const count = itemCount(item, counts, permissions);

            return (
              <Link
                key={item.href}
                href={itemHref(item, pathname)}
                className={styles.navLink}
                aria-current={current ? 'page' : undefined}
                // Icons alone need their name on hover; the label still reads aloud.
                title={narrow ? item.label : undefined}
              >
                <Icon size={17} strokeWidth={1.8} className={styles.navIcon} aria-hidden="true" />
                <span className={styles.navText}>{item.label}</span>
                {count > 0 && <span className={styles.navCount}>{count > 99 ? '99+' : count}</span>}
              </Link>
            );
          })}
        </div>
      ))}
      {rail !== undefined && (
        <button
          type="button"
          className={`${styles.navLink} ${styles.navToggle}`}
          onClick={toggle}
          aria-expanded={!narrow}
          title={narrow ? 'Show the menu names' : undefined}
        >
          {narrow ? (
            <PanelLeftOpen size={17} strokeWidth={1.8} className={styles.navIcon} aria-hidden="true" />
          ) : (
            <PanelLeftClose size={17} strokeWidth={1.8} className={styles.navIcon} aria-hidden="true" />
          )}
          <span className={styles.navText}>{narrow ? 'Show the menu names' : 'Collapse the menu'}</span>
        </button>
      )}
    </nav>
  );
}
