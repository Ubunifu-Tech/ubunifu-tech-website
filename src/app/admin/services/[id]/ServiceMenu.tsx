'use client';

import { useActionState, useState } from 'react';
import { TextField } from '@/components/console/Fields';
import { Callout } from '@/components/console/Callout';
import { MenuItem, MenuList, MenuNote, MenuTitle, RowMenu } from '@/components/console/RowMenu';
import { typedMatches } from '@/lib/console/service-rules';
import {
  removeWholeService,
  resumeServiceAction,
  stopServiceAction,
  unlinkWebsiteAction,
  type FormState,
} from '../actions';
import forms from '@/styles/forms.module.css';

const IDLE: FormState = { status: 'idle' };

/** For an owner, on a running website: whether it can be stopped now, and what that does. */
export type SuspendOffer =
  | { allowed: true; why: string; consequences: string[] }
  | { allowed: false; why: string };

/**
 * The service's own actions, from the "…" at the top of its page. A website
 * has Stop and Resume for an owner, and Unlink; anything else has Remove for
 * an owner, which asks for its name to be typed. Stop says first what it
 * stops and why it is allowed. Each is checked again on the server.
 */
export function ServiceMenu({
  serviceId,
  name,
  removal,
  stop = null,
  resumable = false,
  unlink = null,
}: {
  serviceId: string;
  /** The domain, typed to confirm a removal. */
  name: string;
  /** For an owner: what removing does, and why it cannot be done yet. Null for anyone else. */
  removal: { consequences: string[]; blocked: string | null } | null;
  /** For an owner, while a website runs. Null for anyone else. */
  stop?: SuspendOffer | null;
  /** For an owner, while a website is stopped: Resume, in the menu. */
  resumable?: boolean;
  /** For a website, for whoever may manage services: Unlink, and why not yet. */
  unlink?: { blocked: string | null; platform: string } | null;
}) {
  const [open, setOpen] = useState(false);
  const [mode, setMode] = useState<'menu' | 'stop' | 'remove' | 'unlink'>('menu');
  const [resumeState, resumeAction, resuming] = useActionState(resumeServiceAction, IDLE);
  const [unlinkState, unlinkAction, unlinking] = useActionState(unlinkWebsiteAction, IDLE);
  const [removeState, removeAction, removing] = useActionState(removeWholeService, IDLE);
  const [suspendState, suspendAction, suspending] = useActionState(
    async (previous: FormState, formData: FormData) => {
      const result = await stopServiceAction(previous, formData);
      if (result.status === 'done') setMode('menu');
      return result;
    },
    IDLE,
  );
  const [typed, setTyped] = useState('');
  const last = [suspendState, resumeState].find((state) => state.status !== 'idle' && state.message);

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
            {stop && (
              <MenuItem danger onClick={() => setMode('stop')}>
                Stop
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
          {last?.message && <MenuNote tone={last.status === 'error' ? 'bad' : 'quiet'}>{last.message}</MenuNote>}
        </>
      )}

      {mode === 'stop' && stop && (
        <form action={suspendAction} className={forms.form}>
          <MenuTitle>Stop {name}?</MenuTitle>
          <input type="hidden" name="serviceId" value={serviceId} />
          {!stop.allowed ? (
            <>
              <Callout kind="info">{stop.why}</Callout>
              <div className={forms.actions}>
                <button type="button" className={`${forms.button} ${forms.quiet}`} onClick={() => setMode('menu')}>
                  Back
                </button>
              </div>
            </>
          ) : (
            <>
              <p className={forms.hint}>{stop.why}</p>
              <Callout kind="warn" items={stop.consequences} />
              <div className={forms.actions}>
                <button type="submit" className={`${forms.button} ${forms.danger}`} disabled={suspending}>
                  {suspending ? 'Stopping…' : 'Stop now'}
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
