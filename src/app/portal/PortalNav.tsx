'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import {
  Briefcase,
  FileText,
  LayoutDashboard,
  LifeBuoy,
  Server,
  Wallet,
  type LucideIcon,
} from 'lucide-react';
import { TabBar, type Place } from '@/components/console/TabBar';
import styles from './Portal.module.css';

export type PortalCounts = {
  documents: number;
  invoices: number;
  requests: number;
  services: number;
};

type NavLink = {
  href: string;
  label: string;
  icon: LucideIcon;
  count?: keyof PortalCounts;
  exact?: boolean;
};

const LINKS: NavLink[] = [
  { href: '/', label: 'Home', icon: LayoutDashboard, exact: true },
  { href: '/projects', label: 'Projects', icon: Briefcase },
  { href: '/services', label: 'Services', icon: Server, count: 'services' },
  { href: '/invoices', label: 'Invoices', icon: Wallet, count: 'invoices' },
  {
    href: '/documents',
    label: 'Documents',
    icon: FileText,
    count: 'documents',
  },
  { href: '/requests', label: 'Requests', icon: LifeBuoy, count: 'requests' },
];

/** On a phone, the four sections opened most; the others go behind More. */
const IN_BAR = ['/', '/projects', '/invoices', '/requests'];

/**
 * The portal's sections, in one row in the top bar. A number means something is waiting on
 * you. Services is there only for a client who has one; Team lives in the
 * profile menu.
 */
export function PortalNav({ counts, hasServices }: { counts: PortalCounts; hasServices: boolean }) {
  const pathname = usePathname();
  const links = hasServices ? LINKS : LINKS.filter((link) => link.href !== '/services');

  return (
    <nav className={styles.nav} aria-label="Your portal">
      {links.map((link) => {
        const current = link.exact ? pathname === link.href : pathname.startsWith(link.href);
        const count = link.count ? counts[link.count] : 0;
        return (
          <Link
            key={link.href}
            href={link.href}
            className={styles.navLink}
            aria-current={current ? 'page' : undefined}
          >
            {link.label}
            {count > 0 && (
              <span className={styles.navCount}>
                {count}
                <span className="srOnly"> waiting</span>
              </span>
            )}
          </Link>
        );
      })}
    </nav>
  );
}

/**
 * The same sections as a bar along the bottom of a phone. Drawn outside the
 * top bar: that bar blurs what is behind it, and a blurred box holds any
 * fixed child inside itself.
 */
export function PortalTabs({ counts, hasServices }: { counts: PortalCounts; hasServices: boolean }) {
  const pathname = usePathname();
  const links = hasServices ? LINKS : LINKS.filter((link) => link.href !== '/services');

  const place = (link: NavLink): Place => ({
    href: link.href,
    label: link.label,
    icon: <link.icon size={21} strokeWidth={1.7} aria-hidden="true" />,
    count: link.count ? counts[link.count] : 0,
    current: link.exact ? pathname === link.href : pathname.startsWith(link.href),
  });
  // Five fit in the bar; a sixth sends the two opened least behind More.
  const inBar = links.length <= 5 ? links : links.filter((link) => IN_BAR.includes(link.href));

  return (
    <TabBar
      label="Your portal"
      upTo="phone"
      places={inBar.map(place)}
      more={links.filter((link) => !inBar.includes(link)).map(place)}
    />
  );
}
