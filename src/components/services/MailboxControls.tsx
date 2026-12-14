'use client';

import { createContext, useActionState, useContext, useEffect, useId, useState } from 'react';
import Link from 'next/link';
import { Modal } from '@/components/console/Modal';
import { SelectField, TextField } from '@/components/console/Fields';
import { MenuDivider, MenuItem, MenuList, MenuNote, MenuTitle, RowMenu } from '@/components/console/RowMenu';
import { formatMegabytes, typedMatches } from '@/lib/console/service-rules';
import forms from '@/styles/forms.module.css';
import services from '@/styles/services.module.css';

/**
 * Add a mailbox, and each mailbox's menu, for the console and the portal.
 * The two sides give their own server actions; every rule is checked again
 * there, so what this shows allows nothing by itself.
 *
 * In the portal, resetting a password, removing a mailbox and opening cPanel
 * need the person's portal password given in the last 15 minutes. The page
 * says whether it was (PasswordAgain); a dialog that needs it asks for it as
 * its first field, once, and the dialogs after it do not ask again. An action
 * that finds it has run out answers needsPassword, and the field comes back.
 */

export type FormState = {
  status: 'idle' | 'done' | 'error';
  message?: string;
  field?: string;
  goTo?: string;
  /** The portal password is needed, or has run out: ask for it. */
  needsPassword?: boolean;
  /** A request was raised; its page. */
  href?: string;
};
export type ShownState = FormState & { address?: string; password?: string };

type Action<State> = (previous: State, formData: FormData) => Promise<State>;
type Choices = { domains: string[]; sizesMb: number[] };

export type MailboxActions = {
  loadChoices: (serviceId: string) => Promise<({ ok: true } & Choices) | { ok: false; message: string }>;
  add: Action<ShownState>;
  reset: Action<ShownState>;
  size: Action<FormState>;
  signIn: Action<FormState>;
  /** Removing it here, with the address typed. */
  remove?: Action<FormState>;
  /** Asking Ubunifu to remove it, by a request. In the portal, offered beside remove. */
  askToRemove?: Action<FormState>;
};

const IDLE: FormState = { status: 'idle' };
const IDLE_SHOWN: ShownState = { status: 'idle' };

// ── The portal password, asked for again ────────────────────────────────────

const PasswordContext = createContext<{ needed: boolean; set: (needed: boolean) => void }>({
  needed: false,
  set: () => undefined,
});

/** Around a portal page's mailbox controls: whether the password must be given again. */
export function PasswordAgain({ fresh, children }: { fresh: boolean; children: React.ReactNode }) {
  const [needed, set] = useState(!fresh);
  return <PasswordContext.Provider value={{ needed, set }}>{children}</PasswordContext.Provider>;
}

/** Whether the password must be given again, and a way to say it was, for a form that is not an action. */
export function usePasswordNeeded() {
  return useContext(PasswordContext);
}

/**
 * Whether this dialog must ask for the password, and what to do with the
 * action's answer: a success means it was given, a needsPassword means it
 * has run out.
 */
export function usePasswordAgain(state: FormState) {
  const { needed, set } = useContext(PasswordContext);
  // After the render that shows the answer: the provider is another component.
  useEffect(() => {
    if (state.status === 'done') set(false);
    else if (state.needsPassword) set(true);
  }, [state, set]);
  return needed;
}

/** The field that asks for it, first in a dialog that needs it. */
export function PasswordField({ disabled }: { disabled?: boolean }) {
  return (
    <TextField
      name="portalPassword"
      type="password"
      label="Your portal password"
      hint="Asked for before anything that could let someone into a mailbox. Not again for 15 minutes."
      autoComplete="current-password"
      required
      disabled={disabled}
      data-autofocus
    />
  );
}

// ── Pieces ──────────────────────────────────────────────────────────────────

/** The domains and sizes for a mailbox, asked of the server when a form opens. */
function useChoices(actions: MailboxActions, serviceId: string, wanted: boolean) {
  const [choices, setChoices] = useState<Choices | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => {
    if (!wanted || choices) return;
    let current = true;
    actions.loadChoices(serviceId).then((result) => {
      if (!current) return;
      if (result.ok) setChoices({ domains: result.domains, sizesMb: result.sizesMb });
      else setProblem(result.message);
    });
    return () => {
      current = false;
    };
  }, [actions, serviceId, wanted, choices]);
  return { choices, problem };
}

/** A value with a button that copies it. */
/** A value in a list of settings, with Copy beside it. */
export function CopyValue({ value }: { value: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <span className={services.copyValue}>
      <span className={services.copyText}>{value}</span>
      <button
        type="button"
        className={`${forms.button} ${forms.quiet} ${services.copyButton}`}
        onClick={() => {
          navigator.clipboard.writeText(value).then(
            () => setCopied(true),
            () => setCopied(false),
          );
        }}
      >
        {copied ? 'Copied' : 'Copy'}
      </button>
    </span>
  );
}

export function CopyLine({ label, value }: { label: string; value: string }) {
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
function Shown({
  address,
  password,
  setupHref,
  onClose,
}: {
  address: string;
  password: string;
  setupHref?: string;
  onClose: () => void;
}) {
  return (
    <>
      <CopyLine label="Address" value={address} />
      <CopyLine label="Password" value={password} />
      <p className={forms.hint}>
        This password is shown once. Give it to the person and ask them to change it in webmail.
        {setupHref && (
          <>
            {' '}
            <Link href={setupHref} className={forms.link}>
              Set up a phone or computer
            </Link>
          </>
        )}
      </p>
      <div className={forms.actions}>
        <button type="button" className={forms.button} onClick={onClose} data-autofocus>
          Done
        </button>
      </div>
    </>
  );
}

function Problem({ state }: { state: FormState }) {
  if (state.status !== 'error' || !state.message) return null;
  return (
    <p className={forms.error} role="alert">
      {state.message}
    </p>
  );
}

// ── Add a mailbox ───────────────────────────────────────────────────────────

/** Add a mailbox: a dialog that ends on the new address and its password. */
export function AddMailbox({
  serviceId,
  actions,
  disabled,
  setupHref,
  startOpen = false,
}: {
  serviceId: string;
  actions: MailboxActions;
  disabled?: string | null;
  setupHref?: string;
  /** Open on arrival, for Home's Add a mailbox shortcut. */
  startOpen?: boolean;
}) {
  const [open, setOpen] = useState(startOpen && !disabled);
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
      {open && <AddMailboxDialog serviceId={serviceId} actions={actions} setupHref={setupHref} onClose={() => setOpen(false)} />}
    </>
  );
}

function AddMailboxDialog({
  serviceId,
  actions,
  setupHref,
  onClose,
}: {
  serviceId: string;
  actions: MailboxActions;
  setupHref?: string;
  onClose: () => void;
}) {
  const titleId = useId();
  const { choices, problem } = useChoices(actions, serviceId, true);
  const [state, action, pending] = useActionState(actions.add, IDLE_SHOWN);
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
        <Shown address={state.address} password={state.password} setupHref={setupHref} onClose={onClose} />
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
          Finding this account’s domains…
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
            hint="Kept in the record of changes, so you can tell later whose it is."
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
          <Problem state={state} />
        </form>
      )}
    </Modal>
  );
}

// ── A mailbox's menu ────────────────────────────────────────────────────────

/**
 * A mailbox's menu: Reset password, Change storage, Stop or Allow sign-in,
 * Remove, and in the portal Ask us to remove it. Reset ends in a dialog with the new
 * password, shown once; Remove asks for the address to be typed.
 */
export function MailboxMenu({
  serviceId,
  address,
  signInStopped,
  quotaMb,
  actions,
  setupHref,
}: {
  serviceId: string;
  address: string;
  signInStopped: boolean;
  quotaMb: number | null;
  actions: MailboxActions;
  setupHref?: string;
}) {
  const [open, setOpen] = useState(false);
  const [mode, setMode] = useState<'menu' | 'size' | 'remove' | 'ask'>('menu');
  const [resetting, setResetting] = useState(false);
  const [sizeState, sizeAction, sizing] = useActionState(actions.size, IDLE);
  const [signState, signAction, signing] = useActionState(actions.signIn, IDLE);
  const [removeState, removeAction, removing] = useActionState(actions.remove ?? (async () => IDLE), IDLE);
  const [askState, askAction, asking] = useActionState(actions.askToRemove ?? (async () => IDLE), IDLE);
  const needsPassword = usePasswordAgain(removeState);
  const [typed, setTyped] = useState('');
  const { choices, problem } = useChoices(actions, serviceId, open && mode === 'size');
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
                  {signing ? 'Changing…' : signInStopped ? 'Allow sign-in' : 'Stop sign-in'}
                </MenuItem>
              </form>
              {(actions.remove || actions.askToRemove) && <MenuDivider />}
              {actions.remove && (
                <MenuItem danger onClick={() => setMode('remove')}>
                  Remove
                </MenuItem>
              )}
              {actions.askToRemove && (
                <MenuItem onClick={() => setMode('ask')}>Ask us to remove it</MenuItem>
              )}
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
                Finding what the plan allows…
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
            {needsPassword && <PasswordField disabled={removing} />}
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
            <Problem state={removeState} />
          </form>
        )}

        {mode === 'ask' && (
          <form action={askAction} className={forms.form}>
            <MenuTitle>Ask us to remove {address}?</MenuTitle>
            <input type="hidden" name="serviceId" value={serviceId} />
            <input type="hidden" name="address" value={address} />
            {askState.status === 'done' ? (
              <p className={forms.hint} role="status">
                {askState.message}{' '}
                {askState.href && (
                  <Link href={askState.href} className={forms.link}>
                    Open the request
                  </Link>
                )}
              </p>
            ) : (
              <>
                <p className={forms.hint}>
                  We remove it, with every message in it, and reply to your request when it is done.
                </p>
                <div className={forms.actions}>
                  <button type="submit" className={forms.button} disabled={asking}>
                    {asking ? 'Sending…' : 'Send the request'}
                  </button>
                  <button type="button" className={`${forms.button} ${forms.quiet}`} onClick={() => setMode('menu')} disabled={asking}>
                    Back
                  </button>
                </div>
                <Problem state={askState} />
              </>
            )}
          </form>
        )}
      </RowMenu>
      {resetting && (
        <ResetDialog
          serviceId={serviceId}
          address={address}
          action={actions.reset}
          setupHref={setupHref}
          onClose={() => setResetting(false)}
        />
      )}
    </>
  );
}

/** Reset password: a plain confirm, then the new password, shown once. */
function ResetDialog({
  serviceId,
  address,
  action: reset,
  setupHref,
  onClose,
}: {
  serviceId: string;
  address: string;
  action: Action<ShownState>;
  setupHref?: string;
  onClose: () => void;
}) {
  const titleId = useId();
  const [state, action, pending] = useActionState(reset, IDLE_SHOWN);
  const needsPassword = usePasswordAgain(state);
  return (
    <Modal labelledBy={titleId} onClose={onClose} className={services.dialog}>
      <h2 id={titleId} className={services.dialogTitle}>
        {state.status === 'done' ? 'New password' : `Reset the password for ${address}?`}
      </h2>
      {state.status === 'done' && state.address && state.password ? (
        <Shown address={state.address} password={state.password} setupHref={setupHref} onClose={onClose} />
      ) : (
        <form action={action} className={forms.form}>
          <input type="hidden" name="serviceId" value={serviceId} />
          <input type="hidden" name="address" value={address} />
          {needsPassword && <PasswordField disabled={pending} />}
          <p className={forms.hint}>
            Whoever uses it now will need the new password on every phone and computer they read it on.
          </p>
          <div className={forms.actions}>
            <button type="submit" className={forms.button} disabled={pending} data-autofocus={needsPassword ? undefined : true}>
              {pending ? 'Resetting…' : 'Reset password'}
            </button>
            <button type="button" className={`${forms.button} ${forms.quiet}`} onClick={onClose} disabled={pending}>
              Cancel
            </button>
          </div>
          <Problem state={state} />
        </form>
      )}
    </Modal>
  );
}
