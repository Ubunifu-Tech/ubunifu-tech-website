'use client';

import { usePathname } from 'next/navigation';
import { TabBar, type Place } from '@/components/console/TabBar';
import {
  ICONS,
  allowedItems,
  currentItem,
  itemCount,
  itemHref,
  type Item,
  type NavCounts,
} from './ConsoleNav';
import type { Permission } from '@/lib/console/permissions';

/** How many places the bar holds beside More. */
const PLACES = 4;

/** The places most opened from a phone, first. The rest follow in the sidebar's order. */
const FIRST = ['/', '/clients', '/projects', '/invoices', '/finance'];

/**
 * The console's navigation on a phone or tablet: four places this person may
 * open in the bar along the bottom, and the rest of the sidebar behind More.
 */
export function PhoneNav({
  counts,
  permissions,
}: {
  counts: NavCounts;
  permissions: readonly Permission[];
}) {
  const pathname = usePathname();
  const { main, record } = allowedItems(permissions);
  const all = [...main, ...record];
  const byUse = [
    ...FIRST.flatMap((href) => main.filter((item) => item.href === href)),
    ...main.filter((item) => !FIRST.includes(item.href)),
  ];
  // With one place left over, it takes More's spot rather than hiding behind it.
  const inBar = all.length <= PLACES + 1 ? all : byUse.slice(0, PLACES);
  const current = currentItem(all, pathname);

  const place = (item: Item): Place => {
    const Icon = ICONS[item.icon];
    return {
      href: itemHref(item, pathname),
      label: item.label,
      icon: <Icon size={21} strokeWidth={1.7} aria-hidden="true" />,
      count: itemCount(item, counts, permissions),
      current: current?.href === item.href,
    };
  };

  return (
    <TabBar
      label="Console"
      upTo="tablet"
      places={inBar.map(place)}
      more={all.filter((item) => !inBar.includes(item)).map(place)}
    />
  );
}
