'use client';

import { ConfirmRemoval, onRecordLine, withdrawnLine } from '@/components/console/ConfirmRemoval';
import type { ClientRemovalCounts } from '@/lib/console/removal';
import { removeClient } from '../actions';

/** Removing a client, with what it takes along said in numbers first. */
export function RemoveClient({
  clientId,
  clientName,
  counts,
  blocked,
  startOpen,
  onCancel,
}: {
  startOpen?: boolean;
  onCancel?: () => void;
  clientId: string;
  clientName: string;
  counts: Omit<ClientRemovalCounts, 'owing'>;
  /** Why it cannot be removed yet, when it cannot. */
  blocked: string | null;
}) {
  const consequences = [
    counts.projects > 0
      ? counts.projects === 1
        ? 'Their project is removed too.'
        : `Their ${counts.projects} projects are removed too.`
      : null,
    counts.people > 0
      ? `${counts.people === 1 ? '1 person loses' : `${counts.people} people lose`} access to the portal.`
      : null,
    withdrawnLine(counts.waiting),
    onRecordLine('Their', counts.invoices, counts.signed),
  ].filter((line): line is string => line !== null);

  return (
    <ConfirmRemoval
      name={clientName}
      noun="client"
      action={removeClient}
      hidden={{ clientId }}
      consequences={consequences}
      blocked={blocked}
      startOpen={startOpen}
      onCancel={onCancel}
    />
  );
}
