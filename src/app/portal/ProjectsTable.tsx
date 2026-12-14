import Link from 'next/link';
import { formatShortDate } from '@/lib/console/money';
import type { PortalProjectRow } from '@/lib/console/portal-projects';
import forms from '@/styles/forms.module.css';
import table from '@/styles/table.module.css';
import services from '@/styles/services.module.css';

const TONE_CLASS: Record<string, string> = {
  neutral: '',
  live: forms.badgeLive,
  good: forms.badgeGood,
  warn: forms.badgeWarn,
  bad: forms.badgeBad,
};

/**
 * A client's projects, one row each, on Home and on Projects. On a phone the
 * progress and dates go under the name so the stage stays in sight.
 */
export function ProjectsTable({
  rows,
  toolbar,
  empty,
}: {
  rows: PortalProjectRow[];
  toolbar?: React.ReactNode;
  empty?: string;
}) {
  return (
    <div className={table.frame}>
      {toolbar}
      <div className={table.scroll}>
        <table className={`${table.table} ${table.compact} ${services.fits}`}>
          <thead>
            <tr>
              <th className={table.th} scope="col">
                Project
              </th>
              <th className={table.th} scope="col">
                Stage
              </th>
              <th className={`${table.th} ${table.deskOnly}`} scope="col">
                Progress
              </th>
              <th className={`${table.th} ${table.deskOnly}`} scope="col">
                Waiting on you
              </th>
              <th className={`${table.th} ${table.deskOnly}`} scope="col">
                Aiming for
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.length === 0 && (
              <tr>
                <td className={table.emptyCell} colSpan={5}>
                  <p className={table.emptyTitle}>{empty ?? 'No projects here.'}</p>
                </td>
              </tr>
            )}
            {rows.map((row) => {
              const percent = row.total > 0 ? Math.round((row.done / row.total) * 100) : 0;
              const progress = row.total === 0 ? 'Plan coming soon' : `${row.done} of ${row.total} done`;
              const waiting = row.waiting > 0 ? `${row.waiting} ${row.waiting === 1 ? 'item' : 'items'}` : null;
              return (
                <tr key={row.id} className={table.tr}>
                  <td className={`${table.td} ${table.primary}`}>
                    <Link href={`/projects/${row.slug}`} className={table.link}>
                      {row.name}
                    </Link>
                    <span className={`${table.sub} ${table.phoneOnly}`}>
                      {[progress, waiting ? `${waiting} waiting on you` : null].filter(Boolean).join(', ')}
                    </span>
                  </td>
                  <td className={`${table.td} ${table.nowrap}`}>
                    <span className={`${forms.badge} ${TONE_CLASS[row.stage.tone] ?? ''}`}>{row.stage.label}</span>
                  </td>
                  <td className={`${table.td} ${table.deskOnly}`}>
                    {row.total === 0 ? (
                      <span className={table.muted}>{progress}</span>
                    ) : (
                      <span className={table.progress}>
                        <span className={table.progressTrack} aria-hidden="true">
                          <span className={table.progressFill} style={{ width: `${percent}%` }} />
                        </span>
                        {progress}
                      </span>
                    )}
                  </td>
                  <td className={`${table.td} ${table.nowrap} ${table.deskOnly}`}>
                    {waiting ?? <span className={table.muted}>Nothing</span>}
                  </td>
                  <td className={`${table.td} ${table.nowrap} ${table.deskOnly}`}>
                    {row.finished ? (
                      <span className={table.muted}>Finished</span>
                    ) : row.target ? (
                      formatShortDate(row.target)
                    ) : (
                      <span className={table.muted}>Not set</span>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}
