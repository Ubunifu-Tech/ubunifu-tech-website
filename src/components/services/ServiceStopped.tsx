import Link from 'next/link';
import { Callout } from '@/components/console/Callout';
import { ResumeServiceButton } from './ResumeServiceButton';
import { stoppedFor } from '@/lib/console/services/service-stop';
import { formatShortDate } from '@/lib/console/money';

/**
 * Said on an invoice or a receipt for each service that invoice counts for
 * and that is stopped now: a suspended account, or a stopped website. Once a
 * payment has been recorded since the stop, it offers Resume: to an owner as
 * a button, to anyone else as where it is done. A person presses it;
 * recording a payment never resumes anything by itself.
 *
 * An account is said only to staff who may see services, as before; a
 * website to anyone who sees the invoice, as a paused site always was.
 */
export async function ServiceStopped({
  invoiceNumber,
  owner,
  seesServices,
  onlyAfterPayment = false,
}: {
  invoiceNumber: string;
  owner: boolean;
  seesServices: boolean;
  /** For pages about a payment: say nothing until one has been recorded since the stop. */
  onlyAfterPayment?: boolean;
}) {
  const stopped = (await stoppedFor(invoiceNumber)).filter(
    (facts) => (seesServices || facts.behind !== 'account') && (!onlyAfterPayment || facts.paidSince),
  );
  if (stopped.length === 0) return null;

  return (
    <>
      {stopped.map((facts) => {
        const { service, paidSince } = facts;
        const on = facts.stoppedAt ? formatShortDate(facts.stoppedAt) : null;
        const account = facts.behind === 'account' ? facts.account : null;
        const open = seesServices ? <Link href={`/services/${service.id}`}>Open the service</Link> : undefined;
        if (account) {
          return (
            <Callout
              key={service.id}
              kind={paidSince ? 'warn' : 'info'}
              title={`The hosting account for ${account.domain} is suspended`}
              action={owner && paidSince ? <ResumeServiceButton serviceId={service.id} label="Resume the account" /> : open}
            >
              {paidSince
                ? `A payment on ${paidSince.invoiceNumber} was recorded on ${formatShortDate(paidSince.receivedAt)}, after the suspension${on ? ` on ${on}` : ''}. The website and its mail stay stopped until someone resumes it.`
                : `It was suspended${on ? ` on ${on}` : ''}: the website and its mail are stopped. No payment has been recorded since.`}
              {!owner && ' An owner can resume it from the service’s page.'}
            </Callout>
          );
        }
        return (
          <Callout
            key={service.id}
            kind={paidSince ? 'warn' : 'info'}
            title={`The website ${service.label} is stopped`}
            action={owner && paidSince ? <ResumeServiceButton serviceId={service.id} label="Resume the website" /> : open}
          >
            {paidSince
              ? `A payment on ${paidSince.invoiceNumber} was recorded on ${formatShortDate(paidSince.receivedAt)}, after it was stopped${on ? ` on ${on}` : ''}. The site stays offline until someone resumes it.`
              : `It was stopped${on ? ` on ${on}` : ''}. No payment has been recorded since.`}
            {!owner && ' An owner can resume it from the service’s page.'}
          </Callout>
        );
      })}
    </>
  );
}
