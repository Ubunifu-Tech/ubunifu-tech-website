'use client';

import { useRef, useState, type ReactNode } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { Ellipsis } from 'lucide-react';
import { Modal } from './Modal';
import styles from './TabBar.module.css';

export type Place = {
  href: string;
  label: string;
  /** Drawn at the bar's size by whoever passes it. */
  icon: ReactNode;
  /** How many things are waiting there. */
  count: number;
  current: boolean;
};

/**
 * Navigation on a phone: a bar along the bottom of the screen, under the
 * thumb. It holds a few places and More, which lifts the rest up as a sheet.
 * The console and the client portal both use it, so the two feel like one
 * product in the hand.
 */
export function TabBar({
  label,
  places,
  more,
  upTo,
}: {
  /** What this navigation is, read aloud: "Console", "Your portal". */
  label: string;
  /** In the bar itself. Five at most, counting More. */
  places: Place[];
  /** Behind More. Empty means no More. */
  more: Place[];
  /** The widest screen that shows the bar: a tablet (60rem) or a phone (48rem). */
  upTo: 'tablet' | 'phone';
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

  return (
    <>
      <nav className={styles.bar} aria-label={label} data-up-to={upTo}>
        {places.map((place) => (
          <Link
            key={place.href}
            href={place.href}
            className={styles.item}
            aria-current={place.current ? 'page' : undefined}
          >
            <span className={styles.icon}>
              {place.icon}
              {place.count > 0 && <span className={styles.dot} aria-hidden="true" />}
            </span>
            <span className={styles.text}>{place.label}</span>
            {place.count > 0 && <span className={styles.srOnly}>, {place.count} waiting</span>}
          </Link>
        ))}
        {more.length > 0 && (
          <button
            ref={moreButton}
            type="button"
            className={styles.item}
            onClick={() => setOpen(true)}
            aria-expanded={open}
            aria-controls={open ? 'more-places' : undefined}
            data-current={more.some((place) => place.current) ? '' : undefined}
          >
            <span className={styles.icon}>
              <Ellipsis size={21} strokeWidth={1.7} aria-hidden="true" />
              {more.some((place) => place.count > 0) && <span className={styles.dot} aria-hidden="true" />}
            </span>
            <span className={styles.text}>More</span>
          </button>
        )}
      </nav>

      {open && (
        <Modal
          id="more-places"
          label="More"
          placement="end"
          className={styles.sheet}
          onClose={() => setOpen(false)}
          returnFocus={() => moreButton.current}
        >
          <button
            type="button"
            className={styles.grip}
            onClick={() => setOpen(false)}
            aria-label="Close"
            data-autofocus
          />
          <div className={styles.list}>
            {more.map((place) => (
              <Link
                key={place.href}
                href={place.href}
                className={styles.row}
                aria-current={place.current ? 'page' : undefined}
              >
                <span className={styles.rowIcon}>{place.icon}</span>
                <span className={styles.rowText}>{place.label}</span>
                {place.count > 0 && (
                  <span className={styles.rowCount}>{place.count > 99 ? '99+' : place.count}</span>
                )}
              </Link>
            ))}
          </div>
        </Modal>
      )}
    </>
  );
}
