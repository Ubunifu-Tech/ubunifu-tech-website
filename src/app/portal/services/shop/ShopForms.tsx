'use client';

import { useActionState, useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { CheckField, SelectField } from '@/components/console/Fields';
import { SignInAgain } from '../../SignInAgain';
import type { DomainState } from '../domains/actions';
import { agreeShopOrderAction, checkShopOrderAction, startShopOrderAction } from './actions';
import forms from '@/styles/forms.module.css';
import own from '@/styles/domains.module.css';

const IDLE: DomainState = { status: 'idle' };

function Said({ state, shop }: { state: DomainState; shop?: string | null }) {
  if (state.status === 'idle' || !state.message) return null;
  return (
    <p className={state.status === 'error' ? forms.error : forms.hint} role="status" aria-live="polite">
      {state.message}
      {state.signedOut && <SignInAgain />}
      {state.needsCard && shop && (
        <>
          {' '}
          <a href={shop} target="_blank" rel="noreferrer noopener" className={forms.link}>
            Add a card
          </a>
        </>
      )}
    </p>
  );
}

/** Which of their domains a purchase is for. A plain form, so the address holds the choice. */
export function DomainChoice({ domains, chosen }: { domains: string[]; chosen: string }) {
  return (
    <form method="get" action="/services/shop" className={own.renew}>
      <SelectField name="domain" label="For" defaultValue={chosen}>
        {domains.map((domain) => (
          <option key={domain} value={domain}>
            {domain}
          </option>
        ))}
      </SelectField>
      <button type="submit" className={`${forms.button} ${forms.quiet}`}>
        Change
      </button>
    </form>
  );
}

/** One row's button: holds a price and opens the order. Buys nothing. */
export function ChooseButton({ variantId, domain, shop }: { variantId: string; domain: string; shop: string | null }) {
  const [state, action, pending] = useActionState(startShopOrderAction, IDLE);
  const router = useRouter();
  useEffect(() => {
    if (state.goTo) router.push(state.goTo);
  }, [state, router]);
  return (
    <form action={action} className={forms.actionsBare}>
      <input type="hidden" name="variantId" value={variantId} />
      <input type="hidden" name="domain" value={domain} />
      <button type="submit" className={`${forms.button} ${forms.quiet}`} disabled={pending || Boolean(state.goTo)}>
        {pending || state.goTo ? 'Opening…' : 'Choose'}
      </button>
      <Said state={state} shop={shop} />
    </form>
  );
}

/** The one place a purchase is agreed to: the box ticked, and a button that says what it costs. */
export function AgreeAndPay({ orderId, price, agreements, shop }: { orderId: string; price: string; agreements: { title: string; url: string | null }[]; shop: string | null }) {
  const [state, action, pending] = useActionState(agreeShopOrderAction, IDLE);
  return (
    <form action={action} className={forms.form}>
      <input type="hidden" name="orderId" value={orderId} />
      <div className={forms.grid}>
        <CheckField
          name="agreed"
          label={
            <>
              I agree to the{' '}
              {agreements.length === 0
                ? 'terms'
                : agreements.map((agreement, index) => (
                    <span key={agreement.title}>
                      {index > 0 && ' and '}
                      {agreement.url ? (
                        <a href={agreement.url} target="_blank" rel="noreferrer noopener" className={forms.link}>
                          {agreement.title}
                        </a>
                      ) : (
                        agreement.title
                      )}
                    </span>
                  ))}
              , and to the card on my account being charged now and at each renewal. It cannot be undone.
            </>
          }
          disabled={pending}
          wide
        />
      </div>
      <div className={forms.actions}>
        <button type="submit" className={`${forms.button} ${forms.danger}`} disabled={pending}>
          {pending ? 'Buying…' : `Buy and pay ${price}`}
        </button>
        <Said state={state} shop={shop} />
      </div>
    </form>
  );
}

/** Looks again at a purchase that has not finished. */
export function CheckShopOrder({ orderId }: { orderId: string }) {
  const [state, action, pending] = useActionState(checkShopOrderAction, IDLE);
  return (
    <form action={action} className={forms.actionsBare}>
      <input type="hidden" name="orderId" value={orderId} />
      <button type="submit" className={`${forms.button} ${forms.quiet}`} disabled={pending}>
        {pending ? 'Checking…' : 'Check again'}
      </button>
      <Said state={state} />
    </form>
  );
}
