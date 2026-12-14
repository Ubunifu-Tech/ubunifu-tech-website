import type { ReactNode } from 'react';
import type { Mailbox } from '@/lib/console/integrations/types';
import { formatMegabytes, mailboxState, storageShare, storageWords } from '@/lib/console/service-rules';
import { ServiceStatus } from './ServiceStatus';
import table from '@/styles/table.module.css';
import services from '@/styles/services.module.css';

const toMb = (bytes: number | null) => (bytes === null ? null : bytes / 1024 / 1024);

/**
 * A hosting account's mailboxes, as a table: the address, how much of its
 * storage it uses, its state, and what can be done to it. One table for the
 * console and the portal; what differs is the menu each side gives a row,
 * and a side that may only read gives none.
 *
 * On a phone the storage and status columns are put away and their words go
 * under the address, so the menu stays on screen.
 */
export function MailboxTable({
  mailboxes,
  menuFor,
}: {
  mailboxes: Mailbox[];
  /** The row's menu, or nothing when this person may only read. */
  menuFor?: (mailbox: Mailbox) => ReactNode;
}) {
  return (
    <div className={table.scroll}>
      <table className={`${table.table} ${table.compact} ${services.fits}`}>
        <thead>
          <tr>
            <th className={table.th} scope="col">
              Address
            </th>
            <th className={`${table.th} ${table.deskOnly}`} scope="col">
              Storage
            </th>
            <th className={`${table.th} ${table.deskOnly}`} scope="col">
              Status
            </th>
            {menuFor && (
              <th className={`${table.th} ${table.actionsHead}`} scope="col">
                <span className={table.muted}>Actions</span>
              </th>
            )}
          </tr>
        </thead>
        <tbody>
          {mailboxes.map((box) => {
            const used = toMb(box.usedBytes);
            const limit = toMb(box.quotaBytes);
            const share = storageShare(used, limit);
            const words = storageWords(used, limit) ?? 'Not known';
            const state = mailboxState(box);
            return (
              <tr key={box.address} className={table.tr}>
                <td className={`${table.td} ${table.primary}`}>
                  {box.address}
                  <span className={`${table.sub} ${table.phoneOnly}`}>
                    {limit === null && used !== null ? `${formatMegabytes(used)}, no limit` : words}
                    {state.tone === 'good' ? '' : `, ${state.word.toLowerCase()}`}
                  </span>
                </td>
                <td className={`${table.td} ${table.nowrap} ${table.deskOnly}`}>
                  <span className={services.storage}>
                    {share !== null && (
                      <span className={table.progressTrack} aria-hidden="true">
                        <span
                          className={`${table.progressFill} ${state.tone === 'warn' ? services.fillWarn : services.fill}`}
                          style={{ width: `${Math.max(2, Math.round(share * 100))}%` }}
                        />
                      </span>
                    )}
                    {limit === null && used !== null ? `${formatMegabytes(used)}, no limit` : words}
                  </span>
                </td>
                <td className={`${table.td} ${table.deskOnly}`}>
                  <ServiceStatus state={state} />
                </td>
                {menuFor && <td className={`${table.td} ${table.actions}`}>{menuFor(box)}</td>}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
