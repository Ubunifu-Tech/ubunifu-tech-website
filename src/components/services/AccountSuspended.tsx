import Link from 'next/link';
import { Callout } from '@/components/console/Callout';
import { ResumeAccountButton } from './ResumeAccountButton';
import { suspendedServiceFor } from '@/lib/console/services/hosting-suspension';
import { formatShortDate } from '@/lib/console/money';

/**
 * Said on an invoice or a receipt while the hosting account that invoice
 * bills is suspended, as HostingPaused is for a project's site. Once a
 * payment has been recorded since the suspension, it offers Resume: to an
 * owner as a button, to anyone else as where it is done. A person presses
 * it; recording a payment never resumes anything by itself.
 *
 * Shown only to staff who may see services.
 */
export async function AccountSuspended({
  invoiceNumber,
  owner,
  onlyAfterPayment = false,
}: {
  invoiceNumber: string;
  owner: boolean;
  /** For pages about a payment: say nothing until one has been recorded since the suspension. */
  onlyAfterPayment?: boolean;
}) {
  const facts = await suspendedServiceFor(invoiceNumber);
  if (!facts?.account?.suspendedAt) return null;
  const { account, paidSince, service } = facts;
  if (onlyAfterPayment && !paidSince) return null;

  return (
    <Callout
      kind={paidSince ? 'warn' : 'info'}
      title={`The hosting account for ${account.domain} is suspended`}
      action={
        owner && paidSince ? (
          <ResumeAccountButton serviceId={service.id} />
        ) : (
          <Link href={`/services/${service.id}`}>Open the service</Link>
        )
      }
    >
      {paidSince
        ? `A payment on ${paidSince.invoiceNumber} was recorded on ${formatShortDate(paidSince.receivedAt)}, after the suspension on ${formatShortDate(account.suspendedAt)}. The website and its mail stay stopped until someone resumes it.`
        : `It was suspended on ${formatShortDate(account.suspendedAt)}: the website and its mail are stopped. No payment has been recorded since.`}
      {!owner && ' An owner can resume it from the service’s page.'}
    </Callout>
  );
}
