'use client';

import { useActionState, useState } from 'react';
import { CheckField, DateField, TextField } from '@/components/console/Fields';
import { saveStorefrontService, type FormState } from '../actions';
import forms from '@/styles/forms.module.css';

const IDLE: FormState = { status: 'idle' };

/**
 * What the client bought in the storefront and when it renews, kept by hand:
 * the storefront does not tell the console. Saving changes nothing there.
 */
export function StorefrontDetails({
  serviceId,
  product: initialProduct,
  renews,
  autoRenew: initialAutoRenew,
  feeSetsDate,
}: {
  serviceId: string;
  product: string;
  /** The stored renewal date, as a date field reads it, or empty. */
  renews: string;
  autoRenew: boolean;
  /** Whether a fee bills it, and so its next date is what the lists show. */
  feeSetsDate: boolean;
}) {
  const [state, action, pending] = useActionState(saveStorefrontService, IDLE);
  const [product, setProduct] = useState(initialProduct);
  const [autoRenew, setAutoRenew] = useState(initialAutoRenew);

  return (
    <form action={action} className={forms.form}>
      <input type="hidden" name="serviceId" value={serviceId} />
      <div className={forms.grid}>
        <TextField
          name="product"
          label="Plan"
          optional
          value={product}
          onChange={(event) => setProduct(event.target.value)}
          hint="As the storefront names it."
          maxLength={80}
          disabled={pending}
        />
        <DateField
          name="renews"
          label="Renews at the storefront"
          optional
          defaultValue={renews}
          hint={feeSetsDate ? 'Kept for the record. The fee’s next date is the one the lists show.' : 'As the storefront shows it.'}
          invalid={state.field === 'renews' ? true : undefined}
          disabled={pending}
        />
        <CheckField
          name="autoRenew"
          label="The storefront renews it by itself"
          checked={autoRenew}
          onChange={(event) => setAutoRenew(event.target.checked)}
          disabled={pending}
          wide
        />
      </div>
      <div className={forms.actions}>
        <button type="submit" className={`${forms.button} ${forms.quiet}`} disabled={pending}>
          {pending ? 'Saving…' : 'Save'}
        </button>
        {state.status !== 'idle' && state.message && (
          <p className={state.status === 'error' ? forms.error : forms.hint} role="status" aria-live="polite">
            {state.message}
          </p>
        )}
      </div>
    </form>
  );
}
