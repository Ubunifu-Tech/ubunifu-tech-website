import Link from 'next/link';
import { formatShortDate } from '@/lib/console/money';
import type { ClientServiceRow } from '@/lib/console/services/client-services';
import { ServiceStatus } from './ServiceStatus';
import table from '@/styles/table.module.css';
import services from '@/styles/services.module.css';

/**
 * A client's services as the portal lists them, on Services and on Home.
 * On a phone the For and Renews columns go under the name, so the status
 * stays in sight.
 */
export function ServicesTable({ rows, toolbar }: { rows: ClientServiceRow[]; toolbar?: React.ReactNode }) {
  return (
    <div className={table.frame}>
      {toolbar}
      <div className={table.scroll}>
        <table className={`${table.table} ${table.compact} ${services.fits}`}>
          <thead>
            <tr>
              <th className={table.th} scope="col">
                Service
              </th>
              <th className={`${table.th} ${table.deskOnly}`} scope="col">
                For
              </th>
              <th className={table.th} scope="col">
                Status
              </th>
              <th className={`${table.th} ${table.deskOnly}`} scope="col">
                Renews
              </th>
              <th className={`${table.th} ${table.deskOnly}`} scope="col">
                Looked after by
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.id} className={table.tr}>
                <td className={`${table.td} ${table.primary}`}>
                  <Link href={`/services/${row.id}`} className={table.link}>
                    {row.kindWord}
                  </Link>
                  <span className={`${table.sub} ${table.phoneOnly}`}>
                    {row.forWords}
                    {row.renews ? `, renews ${formatShortDate(row.renews)}` : ''}
                  </span>
                </td>
                <td className={`${table.td} ${table.deskOnly}`}>{row.forWords}</td>
                <td className={table.td}>
                  <ServiceStatus state={row.state} />
                </td>
                <td className={`${table.td} ${table.nowrap} ${table.deskOnly}`}>
                  {row.renews ? formatShortDate(row.renews) : <span className={table.muted}>Not set</span>}
                </td>
                <td className={`${table.td} ${table.nowrap} ${table.deskOnly}`}>{row.lookedAfter}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
