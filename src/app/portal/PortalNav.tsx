'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import styles from './Portal.module.css';

export type PortalCounts = { documents: number; invoices: number; requests: number; services: number };

type NavLink = { href: string; label: string; count?: keyof PortalCounts; exact?: boolean };

const LINKS: NavLink[] = [
  { href: '/', label: 'Home', exact: true },
  { href: '/projects', label: 'Projects' },
  { href: '/services', label: 'Services', count: 'services' },
  { href: '/invoices', label: 'Invoices', count: 'invoices' },
  { href: '/documents', label: 'Documents', count: 'documents' },
  { href: '/requests', label: 'Requests', count: 'requests' },
];

/**
 * The portal's sections, in one row. A number means something is waiting on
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
