'use client';

import { useActionState, useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { addService, type FormState } from '../actions';
import { CheckField, DateField, SelectField, TextField } from '@/components/console/Fields';
import { Callout } from '@/components/console/Callout';
import { normaliseDomain } from '@/lib/console/service-rules';
import forms from '@/styles/forms.module.css';

const INITIAL: FormState = { status: 'idle' };

type Loaded<T> = ({ ok: true } & T) | { ok: false; message: string };

type FormKind = 'domain' | 'website' | 'shop_hosting' | 'shop_email';

const KINDS: { value: FormKind; label: string; hint: string }[] = [
  { value: 'shop_hosting', label: 'Hosting and email, from the storefront', hint: 'They bought it in the storefront and manage it there. We keep the record and the renewal date.' },
  { value: 'shop_email', label: 'Email only, from the storefront', hint: 'Mailboxes they bought in the storefront and manage there.' },
  { value: 'website', label: 'Website on Vercel', hint: 'A Vercel project we already run, linked to them. Nothing changes on Vercel.' },
  { value: 'domain', label: 'Domain name', hint: 'A domain we renew for them. Nothing is made on a server.' },
];

/**
 * One form for every kind of service. Hosting and email-only are a record of
 * what the client bought in the storefront. A website is a Vercel project we already run, linked; a
 * domain is a record we keep and renew by hand. Every value is held here, so
 * a refusal does not clear what was typed.
 */
export function NewServiceForm({
  clientId,
  clientName,
  fees,
  projects,
  sites,
}: {
  clientId: string;
  clientName: string;
  fees: { id: string; label: string; detail: string }[];
  /** This client's projects, for the one a website belongs to. */
  projects: { id: string; name: string }[];
  /** The Vercel projects no service points at; null when Vercel is not connected, and an id is typed instead. */
  sites: Loaded<{ projects: { id: string; name: string; stopped: boolean }[] }> | null;
}) {
  const [state, action, pending] = useActionState(addService, INITIAL);
  const router = useRouter();
  useEffect(() => {
    if (state.goTo) router.push(state.goTo);
  }, [state, router]);
  const [kind, setKind] = useState<FormKind>('shop_hosting');
  const [product, setProduct] = useState('');
  const [projectId, setProjectId] = useState('');
  const [site, setSite] = useState('');
  const [domain, setDomain] = useState('');
  const [fee, setFee] = useState('');
  const [name, setName] = useState('');
  const [registrar, setRegistrar] = useState('');
  const [registrant, setRegistrant] = useState(clientName);
  const [autoRenew, setAutoRenew] = useState(false);
  const invalid = (field: string) => (state.field === field ? true : undefined);

  const isShop = kind === 'shop_hosting' || kind === 'shop_email';
  const sentKind = kind === 'shop_hosting' ? 'hosting' : kind === 'shop_email' ? 'email' : kind;
  const nothingToLinkSite = kind === 'website' && sites !== null && (!sites.ok || sites.projects.length === 0);

  return (
    <form action={action} className={forms.form}>
      <input type="hidden" name="clientId" value={clientId} />
      <input type="hidden" name="kind" value={sentKind} />
      {isShop && <input type="hidden" name="from" value="storefront" />}

      <div className={forms.card}>
        <fieldset className={forms.section}>
          <legend className={forms.sectionTitle}>For {clientName}</legend>
          <div className={forms.grid}>
            {KINDS.map((option) => (
              <label key={option.value} className={`${forms.checkRow} ${forms.wide}`}>
                <input
                  type="radio"
                  name="kindChoice"
                  className={forms.check}
                  checked={kind === option.value}
                  onChange={() => setKind(option.value)}
                  disabled={pending}
                />
                <span className={forms.checkText}>
                  <span>{option.label}</span>
                  <span className={forms.hint}>{option.hint}</span>
                </span>
              </label>
            ))}
          </div>
        </fieldset>
      </div>

      {isShop && (
        <div className={forms.card}>
          <fieldset className={forms.section}>
            <legend className={forms.sectionTitle}>What they bought in the storefront</legend>
            <div className={forms.grid}>
              <TextField
                name="domain"
                label="Domain"
                value={domain}
                onChange={(event) => setDomain(event.target.value)}
                onBlur={() => setDomain(normaliseDomain(domain))}
                placeholder="example.co.tz"
                autoComplete="off"
                spellCheck={false}
                required
                maxLength={253}
                invalid={invalid('domain')}
                disabled={pending}
              />
              <TextField
                name="product"
                label="Plan"
                optional
                value={product}
                onChange={(event) => setProduct(event.target.value)}
                placeholder={kind === 'shop_email' ? 'Professional Email, 3 mailboxes' : 'Web Hosting Starter'}
                hint="As the storefront names it, for our own record."
                maxLength={80}
                disabled={pending}
              />
              <DateField
                name="renews"
                label="Renews"
                optional
                hint="As the storefront shows it. A fee that bills it sets the date instead."
                invalid={invalid('renews')}
                disabled={pending}
              />
              <CheckField
                name="autoRenew"
                label="The storefront renews it by itself"
                hint="On when a card of theirs, or ours, is charged there at each renewal."
                checked={autoRenew}
                onChange={(event) => setAutoRenew(event.target.checked)}
                disabled={pending}
                wide
              />
            </div>
          </fieldset>
        </div>
      )}

      {kind === 'website' && (
        <div className={forms.card}>
          <fieldset className={forms.section}>
            <legend className={forms.sectionTitle}>The website</legend>
            <div className={forms.grid}>
              <SelectField name="projectId" label="Project" value={projectId} onChange={setProjectId} invalid={invalid('projectId')} disabled={pending} hint="The client sees this project’s name as the website’s name, or their own name with no project.">
                <option value="">None</option>
                {projects.map((option) => (
                  <option key={option.id} value={option.id}>
                    {option.name}
                  </option>
                ))}
              </SelectField>
              {sites === null ? (
                <TextField
                  name="vercelProject"
                  label="Vercel project id"
                  value={site}
                  onChange={(event) => setSite(event.target.value.trim())}
                  placeholder="prj_…"
                  hint="Vercel is not connected, so the id is kept unchecked until it is."
                  autoComplete="off"
                  spellCheck={false}
                  required
                  maxLength={100}
                  invalid={invalid('vercelProject')}
                  disabled={pending}
                />
              ) : !sites.ok ? (
                <div className={forms.wide}>
                  <Callout kind="warn" title="The projects on Vercel could not be read.">
                    {sites.message}
                  </Callout>
                </div>
              ) : sites.projects.length === 0 ? (
                <p className={`${forms.hint} ${forms.wide}`}>Every project on Vercel is already linked to a service here.</p>
              ) : (
                <SelectField
                  name="vercelProject"
                  label="Project on Vercel"
                  value={site}
                  onChange={setSite}
                  placeholder="Choose a project"
                  invalid={invalid('vercelProject')}
                  disabled={pending}
                >
                  {sites.projects.map((option) => (
                    <option key={option.id} value={option.id}>
                      {`${option.name}${option.stopped ? ' (paused on Vercel)' : ''}`}
                    </option>
                  ))}
                </SelectField>
              )}
            </div>
          </fieldset>
        </div>
      )}

      {kind === 'domain' && (
        <div className={forms.card}>
          <fieldset className={forms.section}>
            <legend className={forms.sectionTitle}>The domain</legend>
            <div className={forms.grid}>
              <TextField
                name="name"
                label="Domain"
                value={name}
                onChange={(event) => setName(event.target.value)}
                onBlur={() => setName(normaliseDomain(name))}
                placeholder="example.co.tz"
                autoComplete="off"
                spellCheck={false}
                required
                maxLength={253}
                invalid={invalid('name')}
                disabled={pending}
              />
              <TextField
                name="registrar"
                label="Registrar"
                optional
                value={registrar}
                onChange={(event) => setRegistrar(event.target.value)}
                maxLength={120}
                disabled={pending}
              />
              <TextField
                name="registrant"
                label="Registered to"
                optional
                value={registrant}
                onChange={(event) => setRegistrant(event.target.value)}
                hint="Whose name the domain is in."
                maxLength={160}
                disabled={pending}
              />
              <DateField name="expires" label="Expires" optional invalid={invalid('expires')} disabled={pending} />
              <CheckField
                name="autoRenew"
                label="Renews automatically at the registrar"
                checked={autoRenew}
                onChange={(event) => setAutoRenew(event.target.checked)}
                disabled={pending}
                wide
              />
            </div>
          </fieldset>
        </div>
      )}

      <div className={forms.card}>
        <fieldset className={forms.section}>
          <legend className={forms.sectionTitle}>Billing</legend>
          <div className={forms.grid}>
            <SelectField name="lineItemId" label="Fee that bills it" value={fee} onChange={setFee} invalid={invalid('lineItemId')} disabled={pending} wide>
              <option value="">Not billed yet</option>
              {fees.map((option) => (
                <option key={option.id} value={option.id}>
                  {`${option.label} (${option.detail})`}
                </option>
              ))}
            </SelectField>
            {fees.length === 0 && (
              <p className={`${forms.hint} ${forms.wide}`}>
                {clientName} has no fee that renews and bills nothing else yet. Add one on a project’s Fees tab and link it later.
              </p>
            )}
          </div>
        </fieldset>

        <div className={forms.actions}>
          <button type="submit" className={forms.button} disabled={pending || Boolean(state.goTo) || nothingToLinkSite}>
            {pending || state.goTo
              ? 'Saving…'
              : isShop
                ? 'Add the service'
                : kind === 'website'
                ? 'Link the website'
                : 'Add the domain'}
          </button>
        </div>
        {state.status === 'error' && state.message && (
          <p className={forms.error} role="alert">
            {state.message}
          </p>
        )}
      </div>
    </form>
  );
}
