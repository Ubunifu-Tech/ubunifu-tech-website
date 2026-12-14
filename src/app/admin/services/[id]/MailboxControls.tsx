'use client';

import { useActionState, useEffect, useId, useState } from 'react';
import { Modal } from '@/components/console/Modal';
import { SelectField, TextField } from '@/components/console/Fields';
import { MenuDivider, MenuItem, MenuList, MenuNote, MenuTitle, RowMenu } from '@/components/console/RowMenu';
import { formatMegabytes, typedMatches } from '@/lib/console/service-rules';
import {
  addMailboxAction,
  changeSizeAction,
  loadMailboxChoices,
  removeMailboxAction,
  resetPasswordAction,
  signInAction,
  type FormState,
  type ShownState,
} from '../actions';
import forms from '@/styles/forms.module.css';
import services from '@/styles/services.module.css';

const IDLE: FormState = { status: 'idle' };
const IDLE_SHOWN: ShownState = { status: 'idle' };

type Choices = { domains: string[]; sizesMb: number[] };

/** The domains and sizes for a mailbox, asked of the server when a form opens. */
function useChoices(serviceId: string, wanted: boolean) {
  const [choices, setChoices] = useState<Choices | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => {
    if (!wanted || choices) return;
    let current = true;
    loadMailboxChoices(serviceId).then((result) => {
      if (!current) return;
      if (result.ok) setChoices({ domains: result.domains, sizesMb: result.sizesMb });
      else setProblem(result.message);
    });
    return () => {
      current = false;
    };
  }, [serviceId, wanted, choices]);
  return { choices, problem };
}

/** A value shown once, with a button that copies it. */
function CopyLine({ label, value }: { label: string; value: string }) {
  const [copied, setCopied] = useState(false);
  const id = useId();
  return (
    <div className={forms.field}>
      <span className={forms.label} id={id}>
        {label}
      </span>
      <div className={services.secret}>
        <span className={services.secretValue} aria-labelledby={id}>
          {value}
        </span>
        <button
          type="button"
          className={`${forms.button} ${forms.quiet}`}
          onClick={() => {
            navigator.clipboard.writeText(value).then(
              () => setCopied(true),
              () => setCopied(false),
            );
          }}
        >
          {copied ? 'Copied' : 'Copy'}
        </button>
      </div>
    </div>
  );
}

/**
 * The address and its new password, shown once. Nothing keeps the password
 * after this: closing the dialog is the end of it.
 */
function Shown({ address, password, onClose }: { address: string; password: string; onClose: () => void }) {
  return (
    <>
      <CopyLine label="Address" value={address} />
      <CopyLine label="Password" value={password} />
      <p className={forms.hint}>
        This password is shown once. Give it to the person and ask them to change it in webmail.
      </p>
      <div className={forms.actions}>
        <button type="button" className={forms.button} onClick={onClose} data-autofocus>
          Done
        </button>
      </div>
    </>
  );
}

/** Add a mailbox: a dialog that ends on the new address and its password. */
export function AddMailbox({ serviceId, disabled }: { serviceId: string; disabled?: string | null }) {
  const [open, setOpen] = useState(false);
  if (disabled) {
    return (
      <button type="button" className={forms.button} disabled title={disabled}>
        Add a mailbox
      </button>
    );
  }
  return (
    <>
      <button type="button" className={forms.button} onClick={() => setOpen(true)}>
        Add a mailbox
      </button>
      {open && <AddMailboxDialog serviceId={serviceId} onClose={() => setOpen(false)} />}
    </>
  );
}

function AddMailboxDialog({ serviceId, onClose }: { serviceId: string; onClose: () => void }) {
  const titleId = useId();
  const { choices, problem } = useChoices(serviceId, true);
  const [state, action, pending] = useActionState(addMailboxAction, IDLE_SHOWN);
  const [name, setName] = useState('');
  const [domain, setDomain] = useState('');
  const [size, setSize] = useState('');
  const [forWhom, setForWhom] = useState('');
  const chosenDomain = domain || choices?.domains[0] || '';
  const chosenSize = size || String(choices?.sizesMb.find((mb) => mb === 2048) ?? choices?.sizesMb[0] ?? '');

  return (
    <Modal labelledBy={titleId} onClose={onClose} className={services.dialog}>
      <h2 id={titleId} className={services.dialogTitle}>
        {state.status === 'done' ? 'Mailbox added' : 'Add a mailbox'}
      </h2>
      {state.status === 'done' && state.address && state.password ? (
        <Shown address={state.address} password={state.password} onClose={onClose} />
      ) : problem ? (
        <>
          <p className={forms.error} role="alert">
            {problem}
          </p>
          <div className={forms.actions}>
            <button type="button" className={`${forms.button} ${forms.quiet}`} onClick={onClose}>
              Close
            </button>
          </div>
        </>
      ) : !choices ? (
        <p className={forms.hint} role="status">
          Asking the server for this account’s domains…
        </p>
      ) : (
        <form action={action} className={forms.form}>
          <input type="hidden" name="serviceId" value={serviceId} />
          <div className={services.address}>
            <TextField
              name="name"
              label="Name"
              value={name}
              onChange={(event) => setName(event.target.value.toLowerCase())}
              autoComplete="off"
              spellCheck={false}
              required
              maxLength={63}
              disabled={pending}
              data-autofocus
            />
            <span className={services.at} aria-hidden="true">
              @
            </span>
            {choices.domains.length > 1 ? (
              <SelectField name="domain" label="Domain" value={chosenDomain} onChange={setDomain} disabled={pending}>
                {choices.domains.map((option) => (
                  <option key={option} value={option}>
                    {option}
                  </option>
                ))}
              </SelectField>
            ) : (
              <div className={forms.field}>
                <span className={forms.label}>Domain</span>
                <span className={services.fixedDomain}>{chosenDomain}</span>
                <input type="hidden" name="domain" value={chosenDomain} />
              </div>
            )}
          </div>
          <SelectField name="sizeMb" label="Storage" value={chosenSize} onChange={setSize} disabled={pending}>
            {choices.sizesMb.map((mb) => (
              <option key={mb} value={String(mb)}>
                {formatMegabytes(mb)}
              </option>
            ))}
          </SelectField>
          <TextField
            name="forWhom"
            label="Who it is for"
            optional
            value={forWhom}
            onChange={(event) => setForWhom(event.target.value)}
            hint="For our own record in Activity."
            maxLength={80}
            disabled={pending}
          />
          <div className={forms.actions}>
            <button type="submit" className={forms.button} disabled={pending || !name.trim() || !chosenDomain}>
              {pending ? 'Adding…' : 'Add the mailbox'}
            </button>
            <button type="button" className={`${forms.button} ${forms.quiet}`} onClick={onClose} disabled={pending}>
              Cancel
            </button>
          </div>
          {state.status === 'error' && state.message && (
            <p className={forms.error} role="alert">
              {state.message}
            </p>
          )}
        </form>
      )}
    </Modal>
  );
}

/**
 * A mailbox's menu: Reset password, Change storage, Stop or Allow sign-in,
 * Remove. Reset ends in a dialog with the new password, shown once; Remove
 * asks for the address to be typed.
 */
export function MailboxMenu({
  serviceId,
  address,
  signInStopped,
  quotaMb,
}: {
  serviceId: string;
  address: string;
  signInStopped: boolean;
  quotaMb: number | null;
}) {
  const [open, setOpen] = useState(false);
  const [mode, setMode] = useState<'menu' | 'size' | 'remove'>('menu');
  const [resetting, setResetting] = useState(false);
  const [sizeState, sizeAction, sizing] = useActionState(changeSizeAction, IDLE);
  const [signState, signAction, signing] = useActionState(signInAction, IDLE);
  const [removeState, removeAction, removing] = useActionState(removeMailboxAction, IDLE);
  const [typed, setTyped] = useState('');
  const { choices, problem } = useChoices(serviceId, open && mode === 'size');
  const [size, setSize] = useState('');
  const last = [sizeState, signState, removeState].find((state) => state.status !== 'idle' && state.message);

  const close = (next: boolean) => {
    setOpen(next);
    if (!next) {
      setMode('menu');
      setTyped('');
    }
  };

  return (
    <>
      <RowMenu label={`Actions for ${address}`} open={open} onOpenChange={close} wide={mode !== 'menu'}>
        {mode === 'menu' && (
          <>
            <MenuList>
              <MenuItem
                onClick={() => {
                  close(false);
                  setResetting(true);
                }}
              >
                Reset password
              </MenuItem>
              <MenuItem onClick={() => setMode('size')}>Change storage</MenuItem>
              <form action={signAction}>
                <input type="hidden" name="serviceId" value={serviceId} />
                <input type="hidden" name="address" value={address} />
                <input type="hidden" name="allowed" value={signInStopped ? '1' : '0'} />
                <MenuItem type="submit" disabled={signing}>
                  {signing ? 'Asking the server…' : signInStopped ? 'Allow sign-in' : 'Stop sign-in'}
                </MenuItem>
              </form>
              <MenuDivider />
              <MenuItem danger onClick={() => setMode('remove')}>
                Remove
              </MenuItem>
            </MenuList>
            {last?.message && <MenuNote tone={last.status === 'error' ? 'bad' : 'quiet'}>{last.message}</MenuNote>}
          </>
        )}

        {mode === 'size' && (
          <form action={sizeAction} className={forms.form}>
            <MenuTitle>Storage for {address}</MenuTitle>
            <input type="hidden" name="serviceId" value={serviceId} />
            <input type="hidden" name="address" value={address} />
            {problem ? (
              <p className={forms.error}>{problem}</p>
            ) : !choices ? (
              <p className={forms.hint} role="status">
                Asking the server what its plan allows…
              </p>
            ) : (
              <SelectField
                name="sizeMb"
                label="Storage"
                value={size || String(choices.sizesMb.includes(quotaMb ?? -1) ? quotaMb : choices.sizesMb[0])}
                onChange={setSize}
                hint={quotaMb === null ? 'It has no limit now.' : `It can hold ${formatMegabytes(quotaMb)} now.`}
                disabled={sizing}
              >
                {choices.sizesMb.map((mb) => (
                  <option key={mb} value={String(mb)}>
                    {formatMegabytes(mb)}
                  </option>
                ))}
              </SelectField>
            )}
            <div className={forms.actions}>
              <button type="submit" className={forms.button} disabled={sizing || !choices}>
                {sizing ? 'Saving…' : 'Save'}
              </button>
              <button type="button" className={`${forms.button} ${forms.quiet}`} onClick={() => setMode('menu')}>
                Back
              </button>
            </div>
            {sizeState.status !== 'idle' && sizeState.message && (
              <p className={sizeState.status === 'error' ? forms.error : forms.hint} role="status">
                {sizeState.message}
              </p>
            )}
          </form>
        )}

        {mode === 'remove' && (
          <form action={removeAction} className={forms.form}>
            <MenuTitle>Remove {address}?</MenuTitle>
            <p className={forms.hint}>The mailbox and every message in it are deleted from the server. This cannot be undone.</p>
            <input type="hidden" name="serviceId" value={serviceId} />
            <input type="hidden" name="address" value={address} />
            <TextField
              name="confirmAddress"
              label={`Type ${address} to confirm`}
              value={typed}
              onChange={(event) => setTyped(event.target.value)}
              autoComplete="off"
              spellCheck={false}
              maxLength={200}
              disabled={removing}
              required
            />
            <div className={forms.actions}>
              <button
                type="submit"
                className={`${forms.button} ${forms.danger}`}
                disabled={removing || !typedMatches(typed, address)}
              >
                {removing ? 'Removing…' : 'Remove mailbox'}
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
          </form>
        )}
      </RowMenu>
      {resetting && <ResetDialog serviceId={serviceId} address={address} onClose={() => setResetting(false)} />}
    </>
  );
}

/** Reset password: a plain confirm, then the new password, shown once. */
function ResetDialog({ serviceId, address, onClose }: { serviceId: string; address: string; onClose: () => void }) {
  const titleId = useId();
  const [state, action, pending] = useActionState(resetPasswordAction, IDLE_SHOWN);
  return (
    <Modal labelledBy={titleId} onClose={onClose} className={services.dialog}>
      <h2 id={titleId} className={services.dialogTitle}>
        {state.status === 'done' ? 'New password' : `Reset the password for ${address}?`}
      </h2>
      {state.status === 'done' && state.address && state.password ? (
        <Shown address={state.address} password={state.password} onClose={onClose} />
      ) : (
        <form action={action} className={forms.form}>
          <input type="hidden" name="serviceId" value={serviceId} />
          <input type="hidden" name="address" value={address} />
          <p className={forms.hint}>
            Whoever uses it now will need the new password on every phone and computer they read it on.
          </p>
          <div className={forms.actions}>
            <button type="submit" className={forms.button} disabled={pending} data-autofocus>
              {pending ? 'Resetting…' : 'Reset password'}
            </button>
            <button type="button" className={`${forms.button} ${forms.quiet}`} onClick={onClose} disabled={pending}>
              Cancel
            </button>
          </div>
          {state.status === 'error' && state.message && (
            <p className={forms.error} role="alert">
              {state.message}
            </p>
          )}
        </form>
      )}
    </Modal>
  );
}
