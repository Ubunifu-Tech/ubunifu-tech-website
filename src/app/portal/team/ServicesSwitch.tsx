'use client';

import { useActionState } from 'react';
import type { FormState } from '@/components/services/MailboxControls';
import { servicesAccessAction } from '../services/actions';
import styles from '../Portal.module.css';

const IDLE: FormState = { status: 'idle' };

/**
 * The main contact's switch on a colleague's row: whether they may manage
 * the client's email and hosting. Sends at once; the row shows what is saved.
 */
export function ServicesSwitch({ contactId, name, on }: { contactId: string; name: string; on: boolean }) {
  const [state, action, pending] = useActionState(servicesAccessAction, IDLE);
  return (
    <form action={action} className={styles.switchForm}>
      <input type="hidden" name="contactId" value={contactId} />
      <input type="hidden" name="on" value={on ? '0' : '1'} />
      <button
        type="submit"
        role="switch"
        aria-checked={on}
        aria-label={`${name} can manage email`}
        className={styles.switch}
        disabled={pending}
      >
        <span className={styles.switchKnob} aria-hidden="true" />
      </button>
      <span className={styles.switchWord}>{on ? 'Yes' : 'No'}</span>
      {state.status === 'error' && (
        <span className={styles.switchError} role="alert">
          {state.message}
        </span>
      )}
    </form>
  );
}
