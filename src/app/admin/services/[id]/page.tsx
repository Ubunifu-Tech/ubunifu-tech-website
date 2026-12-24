import Link from 'next/link';
import { notFound } from 'next/navigation';
import { can, requireStaff } from '@/lib/console/auth';
import { activityFor } from '@/lib/console/activity';
import { BILLING } from '@/lib/console/fee-labels';
import type { ServiceState } from '@/lib/console/service-rules';
import { formatMoney, formatShortDate, toDateInputValue } from '@/lib/console/money';
import { isStorefront, SERVICE_KIND_LABEL } from '@/lib/console/service-rules';
import { PLATFORM_LABEL, runsOn, serviceDetail } from '@/lib/console/services/managed-services';
import { removalFacts } from '@/lib/console/services/removal';
import { stopFacts } from '@/lib/console/services/service-stop';
import { storefrontUrl } from '@/lib/console/services/storefront';
import { registrarView } from '@/lib/console/services/registrar';
import { ordersAgreed } from '@/lib/console/services/domain-orders';
import { mailboxList } from '@/lib/console/services/registrar-mailboxes';
import { AddMailbox } from '@/components/services/AddMailbox';
import { Mailboxes } from '@/components/services/Mailboxes';
import { addMailboxAction } from '../domains/actions';
import { ORDER_STATUS } from '@/lib/console/domain-order-rules';
import { REGISTRAR_STATUS_LABEL } from '@/lib/console/integrations/godaddy';
import { dnsFullName, formatTtl, type EditableDnsType } from '@/lib/console/dns-rules';
import { ResumeServiceButton } from '@/components/services/ResumeServiceButton';
import { ActivityFeed } from '@/components/console/ActivityFeed';
import { Callout } from '@/components/console/Callout';
import { ServiceStatus } from '@/components/services/ServiceStatus';
import { ServiceMenu, type SuspendOffer } from './ServiceMenu';
import { StorefrontDetails } from './StorefrontDetails';
import { AddDnsRecord, DnsRecordMenu, CopyRegistrarFacts } from './DnsRecords';
import { RegistrarControls } from '../domains/DomainForms';
import styles from '../../Admin.module.css';
import forms from '@/styles/forms.module.css';
import table from '@/styles/table.module.css';
import services from '@/styles/services.module.css';

// Not the service's name: the title is drawn even for someone the page then turns away.
export const metadata = { title: 'Service' };

/** A part of a website, in the words its row in Parts uses. */
const PART_STATE: Record<string, Pick<ServiceState, 'word' | 'tone'>> = {
  provisioning: { word: 'Being set up', tone: 'live' },
  active: { word: 'Running', tone: 'good' },
  stopped: { word: 'Stopped', tone: 'bad' },
  failed: { word: 'Could not be set up', tone: 'bad' },
  removed: { word: 'Removed', tone: 'neutral' },
};
const PART_ROLE: Record<string, string> = { site: 'The site', server: 'Server', database: 'Database' };

/**
 * One service: what it is, who pays for it, and everything done to it. A
 * website shows its parts and can be stopped for an unpaid invoice; a domain
 * in our account at the registrar shows how it stands there and its DNS
 * records. One bought in the storefront has nothing of ours behind it: the
 * page keeps what was bought and when it renews, and opens the storefront in
 * a new tab.
 */
export default async function ServicePage({ params }: { params: Promise<{ id: string }> }) {
  const staff = await requireStaff();
  if (!can(staff, 'services')) notFound();
  const { id } = await params;
  const now = new Date();
  const detail = await serviceDetail(staff, id, now);
  if (!detail) notFound();
  const { row, state } = detail;
  const owner = staff.role === 'owner';
  const isApp = row.kind === 'website' || row.kind === 'app';
  const inShop = isStorefront(row);
  const [shop, registrar, purchases, mail, activity, removal, suspension] = await Promise.all([
    inShop ? storefrontUrl() : null,
    registrarView(staff, row),
    row.kind === 'domain' ? ordersAgreed(staff, { serviceId: row.id }, 5) : [],
    row.kind === 'domain' && row.isActive ? mailboxList(staff, row.id) : null,
    activityFor(staff, [row.id], 60),
    owner && row.isActive ? removalFacts(staff, row.id) : null,
    isApp && row.isActive ? stopFacts(row.id, now) : null,
  ]);
  const parts = row.hostedApps;
  const seesFees = can(staff, 'fees') || can(staff, 'invoices');
  const fee = row.lineItem;
  const name = row.identifier ?? row.label;
  const facts: { label: string; value: React.ReactNode }[] = [
  ];
  if (isApp) {
    facts.push(
      {
        label: 'Project',
        value:
          row.project && !row.project.deletedAt ? (
            <Link href={`/projects/${row.project.slug}`} className={styles.inlineLink}>
              {row.project.name}
            </Link>
          ) : (
            'None'
          ),
      },
      { label: 'Runs on', value: runsOn(row) ?? 'Nothing linked' },
    );
  }
  if (inShop) {
    facts.push(
      { label: 'Domain', value: row.identifier ?? row.label },
      { label: 'Plan', value: row.notes ?? 'Not noted' },
      { label: 'Renews automatically', value: row.autoRenew ? 'Yes, at the storefront' : 'No' },
    );
  } else if (row.kind === 'domain') {
    facts.push(
      { label: 'Registrar', value: row.provider ?? 'Not noted' },
      { label: 'Registered to', value: row.registrant ?? 'Not noted' },
      { label: 'Expires', value: row.renewsAt ? formatShortDate(row.renewsAt) : 'Not noted' },
      { label: 'Renews automatically', value: row.autoRenew ? 'Yes, at the registrar' : 'No, we renew it' },
    );
  }
  facts.push({ label: 'Renews', value: row.renews ? formatShortDate(row.renews) : 'Not set' });
  if (seesFees) {
    facts.push({
      label: 'Fee',
      value:
        row.isBilled && fee ? (
          <>
            {`${formatMoney(fee.amountMinor * fee.quantity, fee.currency)}${BILLING[fee.billingKind].per}, `}
            <Link href={`/projects/${fee.project.slug}?tab=fees`} className={styles.inlineLink}>
              {fee.label}
            </Link>
          </>
        ) : (
          <span className={services.warnText}>Not billed</span>
        ),
    });
  }
  if (inShop) {
    facts.push({ label: 'Looked after by', value: `${row.client.name}, in the storefront` });
  }

  // Stop, for an owner while a website runs: the rule's answer, and what stopping does.
  const stopOffer: SuspendOffer | null =
    owner && isApp && row.isActive && suspension && !suspension.stopped && parts.length > 0
      ? suspension.standing.allowed
        ? {
            allowed: true,
            why: `${suspension.standing.invoice.number} has been overdue since ${formatShortDate(suspension.standing.invoice.dueAt)}, and the client was given notice on ${formatShortDate(suspension.standing.notice.givenAt)}.`,
            consequences: [
              `${row.label} stops on ${runsOn(row) ?? 'its platform'}: visitors see that it is unavailable until it is resumed.`,
              'Nothing is deleted. Resume brings it back as it was.',
              `The client’s main contact is emailed that it is stopped, with ${suspension.standing.invoice.number} to pay.`,
              'It is recorded in Activity under your name.',
            ],
          }
        : { allowed: false, why: suspension.standing.reason }
      : null;
  const websiteStopped = isApp && suspension?.stopped ? suspension : null;
  return (
    <main className={styles.page}>
      <div className={styles.projectTop}>
        <Link href="/services" className={styles.backLink}>
          ← Services
        </Link>
        <div className={styles.projectTitleRow}>
          <div className={styles.headText}>
            <h1 className={styles.heading}>{row.label}</h1>
            <p className={styles.projectMeta}>
              <ServiceStatus state={state} />
              <Link href={`/clients/${row.client.slug}`} className={styles.inlineLink}>
                {row.client.name}
              </Link>
              <span>{SERVICE_KIND_LABEL[row.kind] ?? row.kind}</span>
            </p>
          </div>
          {row.isActive && (
            <div className={styles.headActions}>
              {inShop && shop && (
                <a href={shop} target="_blank" rel="noreferrer noopener" className={forms.button}>
                  Open the storefront
                </a>
              )}
              <ServiceMenu
                serviceId={row.id}
                name={name}
                stop={stopOffer}
                resumable={owner && Boolean(websiteStopped)}
                unlink={
                  isApp
                    ? {
                        platform: runsOn(row) ?? 'the platform',
                        blocked: websiteStopped
                          ? 'It is stopped. Resume it before unlinking it.'
                          : row.isBilled && fee
                            ? `${fee.label} still bills this service. Pause or cancel that fee on its project’s Fees tab first.`
                            : null,
                      }
                    : null
                }
                removal={
                  removal
                    ? {
                        blocked: removal.blocked,
                        consequences: inShop
                            ? [
                                `${name} is no longer recorded here. Nothing changes at the storefront: cancel it there too if it should end.`,
                                'Its history stays on record here.',
                              ]
                            : [`${name} is no longer tracked here. Nothing changes at the registrar.`, 'Its history stays on record here.'],
                      }
                    : null
                }
              />
            </div>
          )}
        </div>
      </div>

      {!row.isActive && (
        <Callout kind="info" title={isApp ? 'This website was unlinked.' : 'This service was removed.'}>
          It is kept here for its history.
        </Callout>
      )}

      {websiteStopped && (
        <Callout
          kind="bad"
          title={websiteStopped.stoppedAt ? `Stopped since ${formatShortDate(websiteStopped.stoppedAt)}.` : 'Stopped.'}
          action={owner ? <ResumeServiceButton serviceId={row.id} label="Resume the website" /> : undefined}
        >
          {websiteStopped.stoppedReason ? `${websiteStopped.stoppedReason}. ` : ''}
          Visitors see that it is unavailable. Nothing is deleted.
          {websiteStopped.paidSince
            ? ` A payment on ${websiteStopped.paidSince.invoiceNumber} was recorded on ${formatShortDate(websiteStopped.paidSince.receivedAt)}, after it was stopped.`
            : ' No payment has been recorded since.'}
          {!owner && ' Only an owner can resume it.'}
        </Callout>
      )}

      <div className={styles.stack}>
        {isApp && (
          <div className={table.frame}>
            <div className={table.toolbar}>
              <div className={table.toolbarText}>
                <h2 className={table.title}>Parts</h2>
                <span className={table.count}>
                  {parts.length} {parts.length === 1 ? 'part' : 'parts'}
                </span>
              </div>
            </div>
            {parts.length === 0 ? (
              <div className={styles.frameForm}>
                <p className={styles.note}>Nothing on a platform is linked to it now.</p>
              </div>
            ) : (
              <div className={table.scroll}>
                <table className={table.table}>
                  <thead>
                    <tr>
                      <th className={table.th} scope="col">Part</th>
                      <th className={`${table.th} ${table.deskOnly}`} scope="col">Runs on</th>
                      <th className={table.th} scope="col">State</th>
                      <th className={`${table.th} ${table.deskOnly}`} scope="col">Address</th>
                      <th className={`${table.th} ${table.deskOnly}`} scope="col">Last update</th>
                    </tr>
                  </thead>
                  <tbody>
                    {parts.map((part) => (
                      <tr key={part.id} className={table.tr}>
                        <td className={`${table.td} ${table.primary}`}>
                          {part.name}
                          <span className={table.sub}>
                            {PART_ROLE[part.role] ?? part.role}, {part.externalId}
                          </span>
                          <span className={`${table.sub} ${table.phoneOnly}`}>{PLATFORM_LABEL[part.platform] ?? part.platform}</span>
                        </td>
                        <td className={`${table.td} ${table.nowrap} ${table.deskOnly}`}>{PLATFORM_LABEL[part.platform] ?? part.platform}</td>
                        <td className={table.td}>
                          <ServiceStatus state={PART_STATE[part.status] ?? { word: part.status, tone: 'neutral' }} />
                        </td>
                        <td className={`${table.td} ${table.deskOnly}`}>
                          {part.address ?? <span className={table.muted}>Not read yet</span>}
                        </td>
                        <td className={`${table.td} ${table.nowrap} ${table.deskOnly}`}>
                          {part.lastDeployAt ? formatShortDate(part.lastDeployAt) : <span className={table.muted}>Not read yet</span>}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}

        <div className={table.frame}>
          <div className={table.toolbar}>
            <div className={table.toolbarText}>
              <h2 className={table.title}>Details</h2>
            </div>
          </div>
          <dl className={services.facts}>
            {facts.map((fact) => (
              <div key={fact.label} className={services.fact}>
                <dt className={services.factLabel}>{fact.label}</dt>
                <dd className={services.factValue}>{fact.value}</dd>
              </div>
            ))}
          </dl>
          {inShop && !shop && (
            <div className={styles.frameForm}>
              <p className={styles.note}>The storefront’s address is not set. Settings, Hosting.</p>
            </div>
          )}
        </div>

        {registrar.kind === 'protected' && (
          <section className={forms.card}>
            <div className={forms.cardHeader}>
              <h2 className={forms.cardTitle}>At the registrar</h2>
            </div>
            <p className={styles.note}>Ours. Changed at the registrar only.</p>
          </section>
        )}

        {registrar.kind === 'elsewhere' && (
          <section className={forms.card}>
            <div className={forms.cardHeader}>
              <h2 className={forms.cardTitle}>At the registrar</h2>
            </div>
            <p className={styles.note}>
              {registrar.domain} is not in our account at the registrar.
            </p>
          </section>
        )}

        {registrar.kind === 'problem' && (
          <section className={forms.card}>
            <div className={forms.cardHeader}>
              <h2 className={forms.cardTitle}>At the registrar</h2>
            </div>
            <p className={forms.error} role="status">
              {registrar.message}
            </p>
          </section>
        )}

        {registrar.kind === 'held' && (
          <>
            <section className={forms.card}>
              <div className={forms.cardHeader}>
                <h2 className={forms.cardTitle}>At the registrar</h2>
                <span className={forms.cardMeta}>Read just now</span>
              </div>
              <dl className={services.facts}>
                <div className={services.fact}>
                  <dt>Status</dt>
                  <dd>{REGISTRAR_STATUS_LABEL[registrar.domain.status] ?? registrar.domain.status}</dd>
                </div>
                <div className={services.fact}>
                  <dt>Account</dt>
                  <dd>{row.registrarShopperId ? `Client’s own, ${row.registrarShopperId}` : 'Ours'}</dd>
                </div>
                <div className={services.fact}>
                  <dt>Expires</dt>
                  <dd>{registrar.domain.expiresAt ? formatShortDate(registrar.domain.expiresAt) : 'Not given'}</dd>
                </div>
                <div className={services.fact}>
                  <dt>Renews by itself</dt>
                  <dd>{registrar.domain.autoRenew ? (row.registrarShopperId ? 'Yes' : 'Yes, charged to our card there') : 'No'}</dd>
                </div>
                <div className={services.fact}>
                  <dt>Owner’s details hidden</dt>
                  <dd>{registrar.domain.privacy ? 'Yes' : 'No'}</dd>
                </div>
                <div className={services.fact}>
                  <dt>Name servers</dt>
                  <dd>{registrar.domain.nameServers.length > 0 ? registrar.domain.nameServers.join(', ') : 'None given'}</dd>
                </div>
              </dl>
              {(registrar.differs.expires || registrar.differs.autoRenew) && (
                <div className={forms.form}>
                  <p className={styles.note}>
                    Our record differs
                    {registrar.differs.expires
                      ? `: it ${row.renewsAt ? `expires ${formatShortDate(row.renewsAt)}` : 'has no expiry date'}`
                      : ': whether it renews by itself'}
                    .
                  </p>
                  <CopyRegistrarFacts serviceId={row.id} />
                </div>
              )}
              {owner && row.isActive && (
                <RegistrarControls serviceId={row.id} autoRenew={registrar.domain.autoRenew} />
              )}
            </section>

            {purchases.length > 0 && (
              <div className={table.frame}>
                <div className={table.toolbar}>
                  <div className={table.toolbarText}>
                    <h2 className={table.title}>Purchases</h2>
                  </div>
                </div>
                <div className={table.scroll}>
                  <table className={`${table.table} ${table.compact}`}>
                    <thead>
                      <tr>
                        <th className={table.th} scope="col">Purchase</th>
                        <th className={table.th} scope="col">Status</th>
                        <th className={table.th} scope="col">Agreed</th>
                        <th className={`${table.th} ${table.numericHead}`} scope="col">Price</th>
                      </tr>
                    </thead>
                    <tbody>
                      {purchases.map((order) => (
                        <tr key={order.id} className={table.tr}>
                          <td className={`${table.td} ${table.primary}`}>
                            <Link href={`/services/domains/orders/${order.id}`} className={table.link}>
                              {order.kind === 'register' ? 'Registration' : 'Renewal'}
                            </Link>
                          </td>
                          <td className={table.td}>
                            <ServiceStatus state={ORDER_STATUS[order.status]} />
                          </td>
                          <td className={`${table.td} ${table.nowrap}`}>{order.agreedAt ? formatShortDate(order.agreedAt) : <span className={table.muted}>—</span>}</td>
                          <td className={`${table.td} ${table.numeric}`}>{order.price}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}

            {mail && (
              <Mailboxes mailboxes={mail.mailboxes} problem={mail.problem}>
                {owner && !mail.problem && <AddMailbox action={addMailboxAction} serviceId={row.id} domain={mail.domain} />}
              </Mailboxes>
            )}

            <div className={table.frame}>
              <div className={table.toolbar}>
                <div className={table.toolbarText}>
                  <h2 className={table.title}>DNS records</h2>
                  {registrar.records && (
                    <span className={table.count}>
                      {registrar.records.length} {registrar.records.length === 1 ? 'record' : 'records'}
                    </span>
                  )}
                </div>
              </div>
              {!registrar.ownDns && (
                <div className={styles.frameForm}>
                  <p className={styles.note}>
                    The name servers are elsewhere, so these records are not in use.
                  </p>
                </div>
              )}
              {registrar.records === null ? (
                <div className={styles.frameForm}>
                  <p className={forms.error} role="status">
                    {registrar.recordsProblem}
                  </p>
                </div>
              ) : (
                <div className={table.scroll}>
                  <table className={`${table.table} ${table.compact} ${services.fits}`}>
                    <thead>
                      <tr>
                        <th className={table.th} scope="col">Name</th>
                        <th className={`${table.th} ${table.deskOnly}`} scope="col">Kind</th>
                        <th className={`${table.th} ${table.deskOnly}`} scope="col">Value</th>
                        <th className={`${table.th} ${table.deskOnly}`} scope="col">Remembered for</th>
                        <th className={`${table.th} ${table.actionsHead}`} scope="col">
                          <span className={table.muted}>Actions</span>
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {registrar.records.map((record, index) => {
                        const value = `${record.data}${record.type === 'MX' && record.priority !== null ? `, priority ${record.priority}` : ''}`;
                        return (
                          <tr key={record.id ?? `${record.type}-${record.name}-${index}`} className={table.tr}>
                            <td className={`${table.td} ${table.primary}`}>
                              {dnsFullName(record.name, registrar.domain.domain)}
                              <span className={`${table.sub} ${table.phoneOnly} ${services.breakAnywhere}`}>
                                {record.type}, {value}
                              </span>
                            </td>
                            <td className={`${table.td} ${table.deskOnly}`}>{record.type}</td>
                            <td className={`${table.td} ${table.deskOnly} ${services.breakAnywhere}`}>{value}</td>
                            <td className={`${table.td} ${table.deskOnly}`}>{record.ttl ? formatTtl(record.ttl) : ''}</td>
                            <td className={`${table.td} ${table.actions}`}>
                              {record.editable && record.id ? (
                                <DnsRecordMenu
                                  serviceId={row.id}
                                  zone={registrar.domain.domain}
                                  record={{
                                    id: record.id,
                                    name: record.name,
                                    type: record.type as EditableDnsType,
                                    data: record.data,
                                    ttl: record.ttl,
                                    priority: record.priority,
                                  }}
                                />
                              ) : (
                                <span className={table.muted}>At the registrar</span>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
              {registrar.records !== null && (
                <div className={styles.frameForm}>
                  <h3 className={forms.sectionTitle}>Add a record</h3>
                  <AddDnsRecord serviceId={row.id} zone={registrar.domain.domain} />
                </div>
              )}
            </div>
          </>
        )}

        {inShop && row.isActive && (
          <section className={forms.card}>
            <div className={forms.cardHeader}>
              <h2 className={forms.cardTitle}>Storefront record</h2>
            </div>
            <StorefrontDetails
              serviceId={row.id}
              product={row.notes ?? ''}
              renews={toDateInputValue(row.renewsAt)}
              autoRenew={row.autoRenew}
              feeSetsDate={row.isBilled}
            />
          </section>
        )}

        <section className={forms.card}>
          <div className={forms.cardHeader}>
            <h2 className={forms.cardTitle}>Activity</h2>
          </div>
          {activity.length === 0 ? (
            <p className={styles.note}>No activity yet.</p>
          ) : (
            <ActivityFeed items={activity} now={now} first={10} />
          )}
        </section>
      </div>
    </main>
  );
}
