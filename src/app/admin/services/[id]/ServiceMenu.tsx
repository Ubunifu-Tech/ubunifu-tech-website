'use client';

import { useActionState, useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { SelectField, TextField } from '@/components/console/Fields';
import { Callout } from '@/components/console/Callout';
import { MenuDivider, MenuItem, MenuList, MenuNote, MenuTitle, RowMenu } from '@/components/console/RowMenu';
import { typedMatches } from '@/lib/console/service-rules';
import {
  changePlan,
  loadPlans,
  removeWholeService,
  resumeServiceAction,
  retryAccount,
  stopServiceAction,
  setClientMayManage,
  unlinkWebsiteAction,
  type FormState,
} from '../actions';
import forms from '@/styles/forms.module.css';

const IDLE: FormState = { status: 'idle' };

/** For an owner, on an active account: whether it can be suspended now, and what that does. */
export type SuspendOffer =
  | { allowed: true; why: string; consequences: string[] }
  | { allowed: false; why: string };

/**
 * The service's own actions, from the "…" at the top of its page: Change
 * plan, whether the client's people may manage it, and for an owner Suspend
 * and Remove. Suspend says first what it stops and why it is allowed, and
 * Remove asks for the domain to be typed. A website has Stop and Resume
 * instead, and Unlink in place of Remove. Each is checked again on the
 * server.
 */
export function ServiceMenu({
  serviceId,
  name,
  plan,
  canChangePlan,
  selfService,
  canSelfService,
  removal,
  suspend = null,
  stopWord = 'Suspend',
  resumable = false,
  unlink = null,
}: {
  serviceId: string;
  /** The domain, typed to confirm a removal. */
  name: string;
  plan: string | null;
  /** Why the plan cannot be changed now, or null when it can. */
  canChangePlan: string | null;
  selfService: boolean;
  canSelfService: boolean;
  /** For an owner: what removing takes with it, and why it cannot be done yet. Null for anyone else. */
  removal: { consequences: string[]; blocked: string | null } | null;
  /** For an owner, while the account is active. Null for anyone else. */
  suspend?: SuspendOffer | null;
  /** What stopping is called: Suspend for an account, Stop for a website. */
  stopWord?: 'Suspend' | 'Stop';
  /** For an owner, while a website is stopped: Resume, in the menu. */
  resumable?: boolean;
  /** For a website, for whoever may manage services: Unlink, and why not yet. */
  unlink?: { blocked: string | null; platform: string } | null;
}) {
  const [open, setOpen] = useState(false);
  const [mode, setMode] = useState<'menu' | 'plan' | 'suspend' | 'remove' | 'unlink'>('menu');
  const [resumeState, resumeAction, resuming] = useActionState(resumeServiceAction, IDLE);
  const [unlinkState, unlinkAction, unlinking] = useActionState(unlinkWebsiteAction, IDLE);
  const [planState, planAction, changing] = useActionState(changePlan, IDLE);
  const [selfState, selfAction, switching] = useActionState(setClientMayManage, IDLE);
  const [removeState, removeAction, removing] = useActionState(removeWholeService, IDLE);
  const [suspendState, suspendAction, suspending] = useActionState(
    async (previous: FormState, formData: FormData) => {
      const result = await stopServiceAction(previous, formData);
      if (result.status === 'done') setMode('menu');
      return result;
    },
    IDLE,
  );
  const [plans, setPlans] = useState<{ name: string; detail: string }[] | null>(null);
  const [plansProblem, setPlansProblem] = useState<string | null>(null);
  const [chosen, setChosen] = useState('');
  const [typed, setTyped] = useState('');
  const last = [planState, selfState, suspendState, resumeState].find((state) => state.status !== 'idle' && state.message);
  const stopping = stopWord === 'Stop' ? 'Stopping…' : 'Suspending…';

  useEffect(() => {
    if (mode !== 'plan' || plans) return;
    let current = true;
    loadPlans().then((result) => {
      if (!current) return;
      if (result.ok) setPlans(result.plans);
      else setPlansProblem(result.message);
    });
    return () => {
      current = false;
    };
  }, [mode, plans]);

  const change = (next: boolean) => {
    setOpen(next);
    if (!next) {
      setMode('menu');
      setTyped('');
    }
  };

  return (
    <RowMenu label="Actions for this service" open={open} onOpenChange={change} wide={mode !== 'menu'}>
      {mode === 'menu' && (
        <>
          <MenuList>
            {plan !== null && (
              <MenuItem onClick={() => setMode('plan')} disabled={canChangePlan !== null} title={canChangePlan ?? undefined}>
                Change plan
              </MenuItem>
            )}
            {canSelfService && (
              <form action={selfAction}>
                <input type="hidden" name="serviceId" value={serviceId} />
                <input type="hidden" name="on" value={selfService ? '0' : '1'} />
                <MenuItem type="submit" disabled={switching}>
                  {selfService ? 'Manage it for them' : 'Let their people manage it'}
                </MenuItem>
              </form>
            )}
            {(suspend || removal || resumable || unlink) && <MenuDivider />}
            {suspend && (
              <MenuItem danger onClick={() => setMode('suspend')}>
                {stopWord}
              </MenuItem>
            )}
            {resumable && (
              <form action={resumeAction}>
                <input type="hidden" name="serviceId" value={serviceId} />
                <MenuItem type="submit" disabled={resuming}>
                  {resuming ? 'Resuming…' : 'Resume'}
                </MenuItem>
              </form>
            )}
            {unlink && (
              <MenuItem danger onClick={() => setMode('unlink')}>
                Unlink from {unlink.platform}
              </MenuItem>
            )}
            {removal && (
              <MenuItem danger onClick={() => setMode('remove')}>
                Remove
              </MenuItem>
            )}
          </MenuList>
          {canChangePlan && plan !== null && <MenuNote>{canChangePlan}</MenuNote>}
          {last?.message && <MenuNote tone={last.status === 'error' ? 'bad' : 'quiet'}>{last.message}</MenuNote>}
        </>
      )}

      {mode === 'plan' && (
        <form action={planAction} className={forms.form}>
          <MenuTitle>Change plan</MenuTitle>
          <input type="hidden" name="serviceId" value={serviceId} />
          {plansProblem ? (
            <p className={forms.error}>{plansProblem}</p>
          ) : !plans ? (
            <p className={forms.hint} role="status">
              Asking the server for its plans…
            </p>
          ) : (
            <SelectField
              name="plan"
              label="Plan"
              value={chosen || plan || plans[0]?.name || ''}
              onChange={setChosen}
              hint={plan ? `It is on ${plan} now.` : undefined}
              disabled={changing}
            >
              {plans.map((option) => (
                <option key={option.name} value={option.name}>
                  {`${option.name}: ${option.detail}`}
                </option>
              ))}
            </SelectField>
          )}
          <div className={forms.actions}>
            <button type="submit" className={forms.button} disabled={changing || !plans}>
              {changing ? 'Asking the server…' : 'Move to this plan'}
            </button>
            <button type="button" className={`${forms.button} ${forms.quiet}`} onClick={() => setMode('menu')} disabled={changing}>
              Back
            </button>
          </div>
          {planState.status !== 'idle' && planState.message && (
            <p className={planState.status === 'error' ? forms.error : forms.hint} role="status">
              {planState.message}
            </p>
          )}
        </form>
      )}

      {mode === 'suspend' && suspend && (
        <form action={suspendAction} className={forms.form}>
          <MenuTitle>
            {stopWord} {name}?
          </MenuTitle>
          <input type="hidden" name="serviceId" value={serviceId} />
          {!suspend.allowed ? (
            <>
              <Callout kind="info">{suspend.why}</Callout>
              <div className={forms.actions}>
                <button type="button" className={`${forms.button} ${forms.quiet}`} onClick={() => setMode('menu')}>
                  Back
                </button>
              </div>
            </>
          ) : (
            <>
              <p className={forms.hint}>{suspend.why}</p>
              <Callout kind="warn" items={suspend.consequences} />
              <div className={forms.actions}>
                <button type="submit" className={`${forms.button} ${forms.danger}`} disabled={suspending}>
                  {suspending ? stopping : `${stopWord} now`}
                </button>
                <button type="button" className={`${forms.button} ${forms.quiet}`} onClick={() => setMode('menu')} disabled={suspending}>
                  Keep it running
                </button>
              </div>
              {suspendState.status === 'error' && suspendState.message && (
                <p className={forms.error} role="alert">
                  {suspendState.message}
                </p>
              )}
            </>
          )}
        </form>
      )}

      {mode === 'unlink' && unlink && (
        <form action={unlinkAction} className={forms.form}>
          <MenuTitle>Unlink {name}?</MenuTitle>
          <input type="hidden" name="serviceId" value={serviceId} />
          {unlink.blocked ? (
            <>
              <Callout kind="warn">{unlink.blocked}</Callout>
              <div className={forms.actions}>
                <button type="button" className={`${forms.button} ${forms.quiet}`} onClick={() => setMode('menu')}>
                  Keep
                </button>
              </div>
            </>
          ) : (
            <>
              <Callout
                kind="warn"
                items={[
                  `It is no longer a service here, and the client stops seeing it. Nothing changes on ${unlink.platform}: the site keeps running.`,
                  'Its history stays on record here. It can be linked again from Add a service.',
                ]}
              />
              <div className={forms.actions}>
                <button type="submit" className={`${forms.button} ${forms.danger}`} disabled={unlinking}>
                  {unlinking ? 'Unlinking…' : 'Unlink'}
                </button>
                <button type="button" className={`${forms.button} ${forms.quiet}`} onClick={() => setMode('menu')} disabled={unlinking}>
                  Keep
                </button>
              </div>
              {unlinkState.status === 'error' && unlinkState.message && (
                <p className={forms.error} role="alert">
                  {unlinkState.message}
                </p>
              )}
            </>
          )}
        </form>
      )}

      {mode === 'remove' && removal && (
        <form action={removeAction} className={forms.form}>
          <MenuTitle>Remove {name}?</MenuTitle>
          <input type="hidden" name="serviceId" value={serviceId} />
          {removal.blocked ? (
            <>
              <Callout kind="warn">{removal.blocked}</Callout>
              <div className={forms.actions}>
                <button type="button" className={`${forms.button} ${forms.quiet}`} onClick={() => setMode('menu')}>
                  Keep
                </button>
              </div>
            </>
          ) : (
            <>
              <Callout kind="warn" items={removal.consequences} />
              <TextField
                name="confirmName"
                label={`Type ${name} to confirm`}
                value={typed}
                onChange={(event) => setTyped(event.target.value)}
                autoComplete="off"
                spellCheck={false}
                maxLength={253}
                disabled={removing}
                required
              />
              <div className={forms.actions}>
                <button
                  type="submit"
                  className={`${forms.button} ${forms.danger}`}
                  disabled={removing || !typedMatches(typed, name)}
                >
                  {removing ? 'Removing…' : 'Remove'}
                </button>
                <button type="button" className={`${forms.button} ${forms.quiet}`} onClick={() => setMode('menu')} disabled={removing}>
                  Keep
                </button>
              </div>
              {removeState.status === 'error' && removeState.message && (
                <p className={forms.error} role="alert">
                  {removeState.message}
                </p>
              )}
            </>
          )}
        </form>
      )}
    </RowMenu>
  );
}

/** Retry, for an account that could not be set up. */
export function RetryButton({ serviceId }: { serviceId: string }) {
  const [state, action, pending] = useActionState(retryAccount, IDLE);
  return (
    <form action={action}>
      <input type="hidden" name="serviceId" value={serviceId} />
      <button type="submit" className={forms.button} disabled={pending}>
        {pending ? 'Asking the server…' : 'Retry'}
      </button>
      {state.status === 'error' && state.message && (
        <p className={forms.error} role="alert">
          {state.message}
        </p>
      )}
    </form>
  );
}

/**
 * While an account is being set up, the page reads itself again every few
 * seconds, so "Being set up" turns into Active or "Could not be set up"
 * without anyone pressing reload. It stops once the state changes.
 */
export function WhileSettingUp() {
  const router = useRouter();
  useEffect(() => {
    const timer = window.setInterval(() => router.refresh(), 3000);
    return () => window.clearInterval(timer);
  }, [router]);
  return null;
}
