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
