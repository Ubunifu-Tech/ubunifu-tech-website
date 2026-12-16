'use client';

import { useActionState } from 'react';
import { CheckField, NumberField, TextField } from '@/components/console/Fields';
import { saveNotice, saveStorefront, type LimitsState } from './actions';
import forms from '@/styles/forms.module.css';

/** Where clients buy and manage hosting and email: the storefront's address, or empty for none. */
export function StorefrontForm({ url }: { url: string }) {
  const [state, action, pending] = useActionState(saveStorefront, { status: 'idle' } as LimitsState);
  return (
    <form action={action} className={forms.form}>
      <div className={forms.grid}>
        <TextField
          name="url"
          label="Address"
          optional
          type="url"
          inputMode="url"
          defaultValue={url}
          placeholder="https://shop.ubunifutech.com"
          hint="In full, as a client would open it. Empty means the portal sends nobody anywhere."
          autoComplete="off"
          spellCheck={false}
          maxLength={300}
          invalid={state.status === 'error' ? true : undefined}
          disabled={pending}
          wide
        />
      </div>
      <div className={forms.actions}>
        <button type="submit" className={forms.button} disabled={pending}>
          {pending ? 'Saving…' : 'Save'}
        </button>
        {state.message && (
          <p className={state.status === 'error' ? forms.error : forms.hint} role="status" aria-live="polite">
            {state.message}
          </p>
        )}
      </div>
    </form>
  );
}

/** How long a client has, and how many times they are told, before their website may be stopped. */
export function NoticeForm({
  days,
  notices,
  reminders,
  bounds,
}: {
  days: number;
  notices: number;
  reminders: boolean;
  bounds: { days: { min: number; max: number }; notices: { min: number; max: number } };
}) {
  const [state, action, pending] = useActionState(saveNotice, { status: 'idle' } as LimitsState);
  return (
    <form action={action} className={forms.form}>
      <div className={forms.grid}>
        <NumberField
          name="days"
          label="Notice period"
          hint="Counted from the first notice given after the invoice fell due."
          defaultValue={String(days)}
          min={bounds.days.min}
          max={bounds.days.max}
          step={1}
          required
          disabled={pending}
          suffix="days"
        />
        <NumberField
          name="notices"
          label="Notices to give"
          hint="Each on a different day, recorded on the invoice."
          defaultValue={String(notices)}
          min={bounds.notices.min}
          max={bounds.notices.max}
          step={1}
          required
          disabled={pending}
          suffix="notices"
        />
        <CheckField
          name="reminders"
          label="Email the notices automatically"
          hint="Each morning the client’s main contact is emailed about an overdue invoice their website would be stopped for, spread across the notice period, and each email is recorded on the invoice. Stopping the website stays with an owner."
          defaultChecked={reminders}
          disabled={pending}
          wide
        />
      </div>
      <div className={forms.actions}>
        <button type="submit" className={forms.button} disabled={pending}>
          {pending ? 'Saving…' : 'Save'}
        </button>
        {state.message && (
          <p className={state.status === 'error' ? forms.error : forms.hint} role="status" aria-live="polite">
            {state.message}
          </p>
        )}
      </div>
    </form>
  );
}
