import Link from 'next/link';
import { notFound } from 'next/navigation';
import { requireClient } from '@/lib/console/auth';
import { formatDate, formatShortDate } from '@/lib/console/money';
import { clientServiceDetail } from '@/lib/console/services/client-services';
import { clientDomainControls, clientMailboxes, clientShop } from '@/lib/console/services/client-domain-orders';
import { AddMailbox } from '@/components/services/AddMailbox';
import { Mailboxes } from '@/components/services/Mailboxes';
import { SignInAgain } from '../../SignInAgain';
import { addMailboxAction } from '../domains/actions';
import { DomainControls } from '../domains/DomainForms';
import { Callout } from '@/components/console/Callout';
import { ServiceStatus } from '@/components/services/ServiceStatus';
import styles from '../../Portal.module.css';
import forms from '@/styles/forms.module.css';
import table from '@/styles/table.module.css';
import services from '@/styles/services.module.css';

// Not the service's name: the title is drawn even for someone the page then turns away.
export const metadata = { title: 'Service' };

/** A new request, with the service named in it. */
function requestHref(serviceId: string, kind: string, subject: string): string {
  return `/requests/new?${new URLSearchParams({ kind, service: serviceId, subject })}`;
}

/**
 * One of the client's services, from what we keep about it. A website or
 * app shows its state, its address and when it was last updated, and never
 * where it runs. One bought in the hosting shop says it is managed there and
 * opens the shop in a new tab. A domain shows who it is registered to and
 * when it expires. Nothing is changed from here: a change is asked for with
 * a request.
 */
export default async function PortalService({ params }: { params: Promise<{ id: string }> }) {
  const contact = await requireClient();
  const { id } = await params;
  const now = new Date();
  const detail = await clientServiceDetail(contact, id, now);
  if (!detail) notFound();

  const { row, state } = detail;
  const [controls, account, mail] = detail.domain ? await Promise.all([clientDomainControls(contact, row.id), clientShop(contact), clientMailboxes(contact, row.id)]) : [null, null, null];
  const website = detail.website;
  const shop = detail.shop;
  const askHref = requestHref(row.id, row.kind === 'domain' ? 'domain' : website ? 'hosting' : 'email', `About ${row.name}`);

  const facts: { label: string; value: React.ReactNode }[] = [];
  if (website) {
    facts.push(
      { label: 'What it is', value: row.kindWord },
      ...(website.address
        ? [
            {
              label: 'Address',
              value: (
                <a href={website.address} target="_blank" rel="noreferrer noopener" className={forms.link}>
                  {website.address.replace(/^https?:\/\//, '')}
                </a>
              ),
            },
          ]
        : []),
      ...(website.lastUpdated ? [{ label: 'Last updated', value: formatDate(website.lastUpdated) }] : []),
      { label: 'Renews', value: row.renews ? formatDate(row.renews) : 'Not set' },
      { label: 'Looked after by', value: 'Ubunifu' },
    );
  } else if (shop) {
    facts.push(
      { label: 'Domain', value: row.name },
      { label: 'What it is', value: row.kindWord },
      { label: 'Renews', value: row.renews ? formatDate(row.renews) : 'Not set' },
      { label: 'Looked after by', value: row.lookedAfter },
    );
  } else if (detail.domain) {
    facts.push(
      { label: 'Domain name', value: row.name },
      { label: 'Registered to', value: detail.domain.registrant ?? 'Not noted' },
      ...(detail.domain.registrar ? [{ label: 'Registrar', value: detail.domain.registrar }] : []),
      { label: 'Expires', value: detail.domain.expires ? formatDate(detail.domain.expires) : 'Not noted' },
      { label: 'Renews automatically', value: detail.domain.autoRenew ? 'Yes' : 'No' },
    );
  } else {
    facts.push(
      { label: 'What it is', value: row.kindWord },
      { label: 'Renews', value: row.renews ? formatDate(row.renews) : 'Not set' },
      { label: 'Looked after by', value: row.lookedAfter },
    );
  }

  return (
    <main className={styles.page}>
      <div className={styles.pageHead}>
        <Link href="/services" className={styles.backLink}>
          ← Services
        </Link>
        <div className={styles.titleRow}>
          <div>
            <h1 className={styles.heading}>{row.name}</h1>
            <p className={styles.metaLine}>
              <ServiceStatus state={state} />
              <span>{row.kindWord}</span>
              {row.renews && (
                <span>
                  {row.kind === 'domain' ? 'Expires' : 'Renews'} {formatShortDate(row.renews)}
                </span>
              )}
            </p>
          </div>
          {shop?.url && (
            <div className={styles.headActions}>
              <a href={shop.url} target="_blank" rel="noreferrer noopener" className={forms.button}>
                Open the hosting shop
              </a>
            </div>
          )}
        </div>
      </div>

      {shop && !shop.url && <Callout kind="info" title="Managed in the hosting shop.">Ask us for its address.</Callout>}

      {website?.stopped && (
        <Callout kind="bad">
          {website.stopped}{' '}
          {detail.invoice ? (
            <Link href={`/invoices/${detail.invoice.number}`} className={forms.link}>
              See {detail.invoice.number}
            </Link>
          ) : (
            <Link href={askHref} className={forms.link}>
              Ask us why
            </Link>
          )}
        </Callout>
      )}

      <div className={styles.stack}>
        <div className={table.frame}>
          <div className={table.toolbar}>
            <div className={table.toolbarText}>
              <h2 className={table.title}>Details</h2>
            </div>
            <div className={table.toolbarActions}>
              <Link href={askHref} className={`${forms.button} ${forms.quiet}`}>
                Ask for a change
              </Link>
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
          {controls?.maySpend && (
            <div className={styles.frameBody}>
              <DomainControls serviceId={row.id} autoRenew={controls.autoRenew} shop={account?.shopUrl ?? null} />
            </div>
          )}
        </div>

        {mail && (
          <Mailboxes mailboxes={mail.mailboxes} problem={mail.problem}>
            {mail.mayAdd && !mail.problem && <AddMailbox action={addMailboxAction} serviceId={row.id} domain={mail.domain} shop={`/services/shop?domain=${encodeURIComponent(mail.domain)}`} after={<SignInAgain />} />}
          </Mailboxes>
        )}
      </div>
    </main>
  );
}
