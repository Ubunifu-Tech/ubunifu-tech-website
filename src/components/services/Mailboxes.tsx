import { mailboxStatus } from '@/lib/console/mailbox-rules';
import { formatShortDate } from '@/lib/console/money';
import { ServiceStatus } from './ServiceStatus';
import table from '@/styles/table.module.css';

/** The mailboxes on a domain, as the registrar holds them. `children` is the form that adds one. */
export function Mailboxes({
  mailboxes,
  problem,
  children,
}: {
  mailboxes: { id: string; address: string; name: string | null; status: string; createdAt: Date | null }[];
  problem: string | null;
  children?: React.ReactNode;
}) {
  return (
    <div className={table.frame}>
      <div className={table.toolbar}>
        <div className={table.toolbarText}>
          <h2 className={table.title}>Mailboxes</h2>
          {!problem && <span className={table.count}>{mailboxes.length}</span>}
        </div>
      </div>
      {problem ? (
        <div className={table.footer}>{problem}</div>
      ) : (
        mailboxes.length > 0 && (
          <div className={table.scroll}>
            <table className={`${table.table} ${table.compact}`}>
              <thead>
                <tr>
                  <th className={table.th} scope="col">Address</th>
                  <th className={table.th} scope="col">Status</th>
                  <th className={table.th} scope="col">Added</th>
                </tr>
              </thead>
              <tbody>
                {mailboxes.map((mailbox) => (
                  <tr key={mailbox.id} className={table.tr}>
                    <td className={`${table.td} ${table.primary}`}>
                      {mailbox.address}
                      {mailbox.name && <span className={table.sub}>{mailbox.name}</span>}
                    </td>
                    <td className={table.td}>
                      <ServiceStatus state={mailboxStatus(mailbox.status)} />
                    </td>
                    <td className={`${table.td} ${table.nowrap}`}>{mailbox.createdAt ? formatShortDate(mailbox.createdAt) : <span className={table.muted}>—</span>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )
      )}
      {children}
    </div>
  );
}
