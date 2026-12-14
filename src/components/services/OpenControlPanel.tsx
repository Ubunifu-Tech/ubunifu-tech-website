'use client';

import { useId, useState } from 'react';
import { Modal } from '@/components/console/Modal';
import { PasswordField, usePasswordNeeded } from './MailboxControls';
import forms from '@/styles/forms.module.css';
import services from '@/styles/services.module.css';

/**
 * Open cPanel in the portal: a form POST to the service's cPanel route, in a
 * new tab, never a link. When the portal password has not been given in the
 * last 15 minutes, the button opens a dialog that asks for it, and the same
 * form carries it, so one press both proves it and opens cPanel. A wrong one
 * brings the new tab back to the service's page, which says so.
 */
export function OpenControlPanel({ action, disabled }: { action: string; disabled?: string | null }) {
  const { needed, set } = usePasswordNeeded();
  const [asking, setAsking] = useState(false);
  const titleId = useId();

  if (disabled) {
    return (
      <button type="button" className={`${forms.button} ${forms.quiet}`} disabled title={disabled}>
        Open cPanel
      </button>
    );
  }
  if (!needed) {
    return (
      <form action={action} method="post" target="_blank">
        <button type="submit" className={`${forms.button} ${forms.quiet}`}>
          Open cPanel
        </button>
      </form>
    );
  }
  return (
    <>
      <button type="button" className={`${forms.button} ${forms.quiet}`} onClick={() => setAsking(true)}>
        Open cPanel
      </button>
      {asking && (
        <Modal labelledBy={titleId} onClose={() => setAsking(false)} className={services.dialog}>
          <h2 id={titleId} className={services.dialogTitle}>
            Open cPanel
          </h2>
          <form
            action={action}
            method="post"
            target="_blank"
            className={forms.form}
            onSubmit={() => {
              // The new tab says so if the password was wrong; here it counts as given.
              setTimeout(() => {
                set(false);
                setAsking(false);
              }, 0);
            }}
          >
            <PasswordField />
            <p className={forms.hint}>cPanel opens in a new tab, signed in to your account.</p>
            <div className={forms.actions}>
              <button type="submit" className={forms.button}>
                Open cPanel
              </button>
              <button type="button" className={`${forms.button} ${forms.quiet}`} onClick={() => setAsking(false)}>
                Cancel
              </button>
            </div>
          </form>
        </Modal>
      )}
    </>
  );
}
