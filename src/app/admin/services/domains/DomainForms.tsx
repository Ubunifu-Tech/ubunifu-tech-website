'use client';

import { useActionState, useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { CheckField, SelectField, TextField } from '@/components/console/Fields';
import { ORDER_YEARS, yearsWords } from '@/lib/console/domain-order-rules';
import type { FormState } from '../actions';
import { agreeAndBuyAction, checkOrderAction, linkAccountAction, openAccountAction, quoteNewDomainAction, quoteRenewalAction, setAutoRenewAction } from './actions';
import forms from '@/styles/forms.module.css';
import own from '@/styles/domains.module.css';

const IDLE: FormState = { status: 'idle' };

function Said({ state }: { state: FormState }) {
  if (state.status === 'idle' || !state.message) return null;
  return (
    <p className={state.status === 'error' ? forms.error : forms.hint} role="status" aria-live="polite">
      {state.message}
    </p>
  );
}

/** Sends the browser on once an action says where to. */
function useGoTo(state: FormState) {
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

/** The search: a name, and for how long. A plain form, so the address holds what was looked for. */
export function FindForm({ client, query, years }: { client: string; query: string; years: number }) {
  return (
    <form method="get" action="/services/domains" className={own.find}>
      <input type="hidden" name="client" value={client} />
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

/** One row's button: asks the registrar to hold a price. Buys nothing. */
export function QuoteButton({ clientId, domain, years }: { clientId: string; domain: string; years: number }) {
  const [state, action, pending] = useActionState(quoteNewDomainAction, IDLE);
  useGoTo(state);
  return (
    <form action={action} className={forms.actionsBare}>
      <input type="hidden" name="clientId" value={clientId} />
      <input type="hidden" name="domain" value={domain} />
      <input type="hidden" name="years" value={years} />
      <button type="submit" className={`${forms.button} ${forms.quiet}`} disabled={pending || Boolean(state.goTo)}>
        {pending || state.goTo ? 'Asking…' : 'Get a price'}
      </button>
      <Said state={state} />
    </form>
  );
}

/** On a domain's page: asks what renewing it costs. Buys nothing. */
export function RenewDomain({ serviceId }: { serviceId: string }) {
  const [state, action, pending] = useActionState(quoteRenewalAction, IDLE);
  useGoTo(state);
  return (
    <form action={action} className={own.renew}>
      <input type="hidden" name="serviceId" value={serviceId} />
      <SelectField name="years" label="Renew for" defaultValue="1" disabled={pending}>
        {yearOptions}
      </SelectField>
      <button type="submit" className={`${forms.button} ${forms.quiet}`} disabled={pending || Boolean(state.goTo)}>
        {pending || state.goTo ? 'Asking…' : 'Get a price'}
      </button>
      {state.status !== 'idle' && state.message && (
        <div className={own.said}>
          <Said state={state} />
        </div>
      )}
    </form>
  );
}

/** Turns auto-renew on or off at the registrar. */
export function AutoRenewButton({ serviceId, on }: { serviceId: string; on: boolean }) {
  const [state, action, pending] = useActionState(setAutoRenewAction, IDLE);
  return (
    <form action={action}>
      <input type="hidden" name="serviceId" value={serviceId} />
      <input type="hidden" name="on" value={on ? 'no' : 'yes'} />
      <button type="submit" className={`${forms.button} ${forms.quiet}`} disabled={pending}>
        {pending ? 'Changing…' : on ? 'Turn auto-renew off' : 'Turn auto-renew on'}
      </button>
      <Said state={state} />
    </form>
  );
}

/**
 * The one place a purchase is agreed to: the domain typed out, the box
 * ticked, and a button that says what it costs.
 */
export function AgreeAndBuy({
  orderId,
  domain,
  price,
  renewing,
  agreements,
}: {
  orderId: string;
  domain: string;
  price: string;
  renewing: boolean;
  agreements: { title: string; url: string | null }[];
}) {
  const [state, action, pending] = useActionState(agreeAndBuyAction, IDLE);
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
              , and to the payment being taken. It cannot be undone.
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
        <Said state={state} />
      </div>
    </form>
  );
}

/** Looks again at a purchase the registrar has not finished. */
export function CheckOrder({ orderId }: { orderId: string }) {
  const [state, action, pending] = useActionState(checkOrderAction, IDLE);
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

/** Renewing and auto-renew, side by side under a domain's standing. */
export function RegistrarControls({ serviceId, autoRenew }: { serviceId: string; autoRenew: boolean }) {
  return (
    <div className={own.controls}>
      <RenewDomain serviceId={serviceId} />
      <AutoRenewButton serviceId={serviceId} on={autoRenew} />
    </div>
  );
}

/** A client with no account at the registrar yet: make one, or use the one they have. */
export function AccountForms({ clientId, suggested }: { clientId: string; suggested: { firstName: string; lastName: string; email: string } }) {
  const [made, open, opening] = useActionState(openAccountAction, IDLE);
  const [tied, link, linking] = useActionState(linkAccountAction, IDLE);
  const wrong = (state: FormState, field: string) => (state.field === field ? true : undefined);
  return (
    <>
      <form action={open} className={forms.form}>
        <input type="hidden" name="clientId" value={clientId} />
        <div className={forms.grid}>
          <TextField name="firstName" label="First name" defaultValue={suggested.firstName} maxLength={60} invalid={wrong(made, 'firstName')} disabled={opening} required />
          <TextField name="lastName" label="Last name" defaultValue={suggested.lastName} maxLength={60} invalid={wrong(made, 'lastName')} disabled={opening} required />
          <TextField name="email" type="email" label="Email" defaultValue={suggested.email} maxLength={160} invalid={wrong(made, 'email')} disabled={opening} required wide />
        </div>
        <div className={forms.actions}>
          <button type="submit" className={forms.button} disabled={opening}>
            {opening ? 'Making…' : 'Make the account'}
          </button>
          <Said state={made} />
        </div>
      </form>
      <form action={link} className={own.existing}>
        <input type="hidden" name="clientId" value={clientId} />
        <TextField name="shopperId" label="Or an existing customer number" inputMode="numeric" autoComplete="off" maxLength={10} invalid={wrong(tied, 'shopperId')} disabled={linking} required />
        <button type="submit" className={`${forms.button} ${forms.quiet}`} disabled={linking}>
          {linking ? 'Checking…' : 'Use it'}
        </button>
        {tied.status !== 'idle' && tied.message && (
          <div className={own.said}>
            <Said state={tied} />
          </div>
        )}
      </form>
    </>
  );
}
