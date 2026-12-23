'use client';

import { useActionState, useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { CheckField, SelectField, TextField } from '@/components/console/Fields';
import { ORDER_YEARS, yearsWords } from '@/lib/console/domain-order-rules';
import { SignInAgain } from '../../SignInAgain';
import { agreeAction, autoRenewAction, checkAction, openAccountAction, quoteNewAction, quoteRenewalAction, type DomainState } from './actions';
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
            Open the hosting shop
          </a>
        </>
      )}
    </p>
  );
}

function useGoTo(state: DomainState) {
  const router = useRouter();
  useEffect(() => {
    if (state.goTo) router.push(state.goTo);
  }, [state, router]);
}

const yearOptions = ORDER_YEARS.map((years) => (
  <option key={years} value={String(years)}>
    {yearsWords(years)}
  </option>
));

/** The search. A plain form, so the address holds what was looked for. */
export function FindForm({ query, years }: { query: string; years: number }) {
  return (
    <form method="get" action="/services/domains" className={own.find}>
      <TextField name="q" label="Name" defaultValue={query} placeholder="example.com" autoComplete="off" spellCheck={false} maxLength={100} autoFocus required />
      <SelectField name="years" label="For" defaultValue={String(years)}>
        {yearOptions}
      </SelectField>
      <button type="submit" className={forms.button}>
        Search
      </button>
    </form>
  );
}

/** Makes their account, in their own name. */
export function OpenAccount() {
  const [state, action, pending] = useActionState(openAccountAction, IDLE);
  return (
    <form action={action} className={forms.actionsBare}>
      <button type="submit" className={forms.button} disabled={pending}>
        {pending ? 'Setting up…' : 'Set up my account'}
      </button>
      <Said state={state} />
    </form>
  );
}

/** One row's button: holds a price. Buys nothing. */
export function QuoteButton({ domain, years, shop }: { domain: string; years: number; shop: string | null }) {
  const [state, action, pending] = useActionState(quoteNewAction, IDLE);
  useGoTo(state);
  return (
    <form action={action} className={forms.actionsBare}>
      <input type="hidden" name="domain" value={domain} />
      <input type="hidden" name="years" value={years} />
      <button type="submit" className={`${forms.button} ${forms.quiet}`} disabled={pending || Boolean(state.goTo)}>
        {pending || state.goTo ? 'Asking…' : 'Get a price'}
      </button>
      <Said state={state} shop={shop} />
    </form>
  );
}

/** On one of their domains: renew, and whether it renews by itself. */
export function DomainControls({ serviceId, autoRenew, shop }: { serviceId: string; autoRenew: boolean; shop: string | null }) {
  const [quoted, quote, quoting] = useActionState(quoteRenewalAction, IDLE);
  const [changed, change, changing] = useActionState(autoRenewAction, IDLE);
  useGoTo(quoted);
  return (
    <div className={own.controls}>
      <form action={quote} className={own.renew}>
        <input type="hidden" name="serviceId" value={serviceId} />
        <SelectField name="years" label="Renew for" defaultValue="1" disabled={quoting}>
          {yearOptions}
        </SelectField>
        <button type="submit" className={`${forms.button} ${forms.quiet}`} disabled={quoting || Boolean(quoted.goTo)}>
          {quoting || quoted.goTo ? 'Asking…' : 'Get a price'}
        </button>
        {quoted.status !== 'idle' && quoted.message && (
          <div className={own.said}>
            <Said state={quoted} shop={shop} />
          </div>
        )}
      </form>
      <form action={change}>
        <input type="hidden" name="serviceId" value={serviceId} />
        <input type="hidden" name="on" value={autoRenew ? 'no' : 'yes'} />
        <button type="submit" className={`${forms.button} ${forms.quiet}`} disabled={changing}>
          {changing ? 'Changing…' : autoRenew ? 'Turn auto-renew off' : 'Turn auto-renew on'}
        </button>
        <Said state={changed} />
      </form>
    </div>
  );
}

/** The one place a purchase is agreed to: the domain typed out, the box ticked, and a button that says what it costs. */
export function AgreeAndBuy({
  orderId,
  domain,
  price,
  renewing,
  agreements,
  shop,
}: {
  orderId: string;
  domain: string;
  price: string;
  renewing: boolean;
  agreements: { title: string; url: string | null }[];
  shop: string | null;
}) {
  const [state, action, pending] = useActionState(agreeAction, IDLE);
  return (
    <form action={action} className={forms.form}>
      <input type="hidden" name="orderId" value={orderId} />
      <div className={forms.grid}>
        <TextField
          name="typed"
          label={`Type ${domain} to confirm`}
          autoComplete="off"
          spellCheck={false}
          maxLength={253}
          invalid={state.field === 'typed' ? true : undefined}
          disabled={pending}
          required
          wide
        />
        <CheckField
          name="agreed"
          label={
            <>
              I agree to the{' '}
              {agreements.length === 0
                ? 'registrar’s terms'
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
              , and to the card on my account being charged. It cannot be undone.
            </>
          }
          disabled={pending}
          wide
        />
      </div>
      <div className={forms.actions}>
        <button type="submit" className={`${forms.button} ${forms.danger}`} disabled={pending}>
          {pending ? 'Buying…' : `${renewing ? 'Renew' : 'Register'} and pay ${price}`}
        </button>
        <Said state={state} shop={shop} />
      </div>
    </form>
  );
}

/** Looks again at a purchase that has not finished. */
export function CheckOrder({ orderId }: { orderId: string }) {
  const [state, action, pending] = useActionState(checkAction, IDLE);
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
