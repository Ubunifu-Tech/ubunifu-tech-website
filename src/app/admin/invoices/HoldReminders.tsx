'use client';

import { useActionState } from 'react';
import { holdReminders, type NoticeState } from './notice-actions';
import forms from '@/styles/forms.module.css';

/** Hold the automatic overdue reminders on this invoice, or let them go again. */
export function HoldReminders({ invoiceId, held }: { invoiceId: string; held: boolean }) {
  const [state, action, pending] = useActionState(holdReminders, { status: 'idle' } as NoticeState);
  return (
    <form action={action} className={`${forms.actions} ${forms.actionsBare}`}>
      <input type="hidden" name="invoiceId" value={invoiceId} />
      <input type="hidden" name="held" value={held ? '0' : '1'} />
      <button type="submit" className={`${forms.button} ${forms.quiet}`} disabled={pending}>
        {pending ? 'Saving…' : held ? 'Send reminders again' : 'Hold reminders'}
      </button>
      {state.status === 'error' && state.message && (
        <p className={forms.error} role="status" aria-live="polite">
          {state.message}
        </p>
      )}
    </form>
  );
}
