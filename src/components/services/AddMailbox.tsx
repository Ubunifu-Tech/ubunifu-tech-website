'use client';

import { useActionState } from 'react';
import { CheckField, TextField } from '@/components/console/Fields';
import forms from '@/styles/forms.module.css';
import own from '@/styles/domains.module.css';

export type MailboxState = {
  status: 'idle' | 'done' | 'error';
  message?: string;
  field?: string;
  /** What has to be agreed to before the mailbox is made. Shown with a box to tick. */
  consent?: string[];
  signedOut?: boolean;
  /** The domain has no plan with room: the form offers the shop. */
  needsPlan?: boolean;
};

type Kept = MailboxState & { typed?: { local: string; firstName: string; lastName: string } };
const IDLE: Kept = { status: 'idle' };
const said = (formData: FormData, name: string) => String(formData.get(name) ?? '');

/**
 * Adds a mailbox on a domain. When the plan it would use wants something
 * agreed to, the first press comes back with the words and a box to tick,
 * and nothing is made until it is ticked.
 */
export function AddMailbox({
  action,
  serviceId,
  domain,
  shop,
  after,
}: {
  action: (previous: MailboxState, formData: FormData) => Promise<MailboxState>;
  serviceId: string;
  domain: string;
  /** Where a plan is bought, when the domain has none with room. */
  shop?: string | null;
  /** Shown after the message when they are signed out. */
  after?: React.ReactNode;
}) {
  // A form is emptied when its action answers. What was typed is put back unless the mailbox was made.
  const [state, submit, pending] = useActionState(async (previous: Kept, formData: FormData): Promise<Kept> => {
    const next = await action(previous, formData);
    return next.status === 'done' ? next : { ...next, typed: { local: said(formData, 'local'), firstName: said(formData, 'firstName'), lastName: said(formData, 'lastName') } };
  }, IDLE);
  return (
    <form action={submit} className={own.mailbox}>
      <input type="hidden" name="serviceId" value={serviceId} />
      <TextField name="local" label={`Address @${domain}`} defaultValue={state.typed?.local} autoComplete="off" spellCheck={false} maxLength={64} invalid={state.field === 'local' ? true : undefined} disabled={pending} required />
      <TextField name="firstName" label="First name" defaultValue={state.typed?.firstName} autoComplete="off" maxLength={60} invalid={state.field === 'firstName' ? true : undefined} disabled={pending} required />
      <TextField name="lastName" label="Last name" defaultValue={state.typed?.lastName} autoComplete="off" maxLength={60} invalid={state.field === 'lastName' ? true : undefined} disabled={pending} required />
      <button type="submit" className={`${forms.button} ${forms.quiet}`} disabled={pending}>
        {pending ? 'Adding…' : 'Add mailbox'}
      </button>
      {state.consent && state.consent.length > 0 && (
        <div className={own.said}>
          <CheckField name="agreed" label={`I agree. ${state.consent.join(' ')}`} disabled={pending} />
        </div>
      )}
      {state.status !== 'idle' && state.message && (
        <p className={`${own.said} ${state.status === 'error' ? forms.error : forms.hint}`} role="status" aria-live="polite">
          {state.message}
          {state.signedOut && after}
          {state.needsPlan && shop && (
            <>
              {' '}
              <a href={shop} target="_blank" rel="noreferrer noopener" className={forms.link}>
                Open the hosting shop
              </a>
            </>
          )}
        </p>
      )}
    </form>
  );
}
