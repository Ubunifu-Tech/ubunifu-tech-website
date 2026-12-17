'use client';

import { useRef, useState } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { Ellipsis } from 'lucide-react';
import { Modal } from '@/components/console/Modal';
import {
  ICONS,
  allowedItems,
  currentItem,
  itemCount,
  itemHref,
  type NavCounts,
} from './ConsoleNav';
import type { Permission } from '@/lib/console/permissions';
import styles from './Admin.module.css';

/** How many places the bar holds beside More. */
const PLACES = 4;

/** The places most opened from a phone, first. The rest follow in the sidebar's order. */
const FIRST = ['/', '/clients', '/projects', '/invoices', '/finance'];

/**
 * The navigation, on a phone: a bar along the bottom of the screen, under the
 * thumb. It holds four places this person may open and More, which lifts the
 * rest up as a sheet.
 */
export function PhoneNav({
  counts,
  permissions,
}: {
  counts: NavCounts;
  permissions: readonly Permission[];
}) {
  const [open, setOpen] = useState(false);
  const moreButton = useRef<HTMLButtonElement>(null);
  const pathname = usePathname();
  const [shownFor, setShownFor] = useState(pathname);

  // A new page closes the sheet. Done while rendering rather than in an
  // effect, so the sheet never paints over the page it just opened.
  if (shownFor !== pathname) {
    setShownFor(pathname);
    if (open) setOpen(false);
  }

  const { main, record } = allowedItems(permissions);
  const all = [...main, ...record];
  // With one place left over, it takes More's spot rather than hiding behind it.
  const byUse = [
    ...FIRST.flatMap((href) => main.filter((item) => item.href === href)),
    ...main.filter((item) => !FIRST.includes(item.href)),
  ];
  const inBar = all.length <= PLACES + 1 ? all : byUse.slice(0, PLACES);
  const inSheet = all.filter((item) => !inBar.includes(item));
  const current = currentItem(all, pathname);
  const waiting = inSheet.some((item) => itemCount(item, counts, permissions) > 0);

  return (
    <>
      <nav className={styles.tabBar} aria-label="Console">
        {inBar.map((item) => {
          const Icon = ICONS[item.icon];
          const count = itemCount(item, counts, permissions);
          return (
            <Link
              key={item.href}
              href={itemHref(item, pathname)}
              className={styles.tabItem}
              aria-current={current?.href === item.href ? 'page' : undefined}
            >
              <span className={styles.tabIcon}>
                <Icon size={21} strokeWidth={1.7} aria-hidden="true" />
                {count > 0 && <span className={styles.tabDot} aria-hidden="true" />}
              </span>
              <span className={styles.tabText}>{item.label}</span>
              {count > 0 && <span className={styles.srOnly}>, {count} waiting</span>}
            </Link>
          );
        })}
        {inSheet.length > 0 && (
          <button
            ref={moreButton}
            type="button"
            className={styles.tabItem}
            onClick={() => setOpen(true)}
            aria-expanded={open}
            aria-controls={open ? 'console-more' : undefined}
            data-current={current && inSheet.includes(current) ? '' : undefined}
          >
            <span className={styles.tabIcon}>
              <Ellipsis size={21} strokeWidth={1.7} aria-hidden="true" />
              {waiting && <span className={styles.tabDot} aria-hidden="true" />}
            </span>
            <span className={styles.tabText}>More</span>
          </button>
        )}
      </nav>

      {open && (
        <Modal
          id="console-more"
          label="More"
          placement="end"
          className={styles.sheet}
          onClose={() => setOpen(false)}
          returnFocus={() => moreButton.current}
        >
          <button
            type="button"
            className={styles.sheetGrip}
            onClick={() => setOpen(false)}
            aria-label="Close"
            data-autofocus
          />
          <div className={styles.sheetList}>
            {inSheet.map((item) => {
              const Icon = ICONS[item.icon];
              const count = itemCount(item, counts, permissions);
              return (
                <Link
                  key={item.href}
                  href={itemHref(item, pathname)}
                  className={styles.navLink}
                  aria-current={current?.href === item.href ? 'page' : undefined}
                >
                  <Icon size={19} strokeWidth={1.7} className={styles.navIcon} aria-hidden="true" />
                  <span className={styles.navText}>{item.label}</span>
                  {count > 0 && <span className={styles.navCount}>{count > 99 ? '99+' : count}</span>}
                </Link>
              );
            })}
          </div>
        </Modal>
      )}
    </>
  );
}
