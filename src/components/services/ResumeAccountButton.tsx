'use client';

import { useActionState } from 'react';
import { resumeAccount, type FormState } from '@/app/admin/services/actions';
import forms from '@/styles/forms.module.css';

const IDLE: FormState = { status: 'idle' };

/**
 * Resume a suspended hosting account, as one press, wherever it is offered.
 * Owners only; checked again on the server. Inactive, with the reason, while
 * the page knows the server is not answering.
 */
export function ResumeAccountButton({ serviceId, waiting = null }: { serviceId: string; waiting?: string | null }) {
  const [state, action, pending] = useActionState(resumeAccount, IDLE);
  return (
    <form action={action}>
      <input type="hidden" name="serviceId" value={serviceId} />
      <button type="submit" className={forms.button} disabled={pending || waiting !== null} title={waiting ?? undefined}>
        {pending ? 'Resuming…' : 'Resume the account'}
      </button>
      {waiting && <p className={forms.hint}>{waiting}</p>}
      {state.message && (
        <p className={state.status === 'error' ? forms.error : forms.hint} role="status" aria-live="polite">
          {state.message}
        </p>
      )}
    </form>
  );
}
