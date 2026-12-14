'use client';

import { useActionState, useEffect, useRef, useState } from 'react';
import { namesMatch, type RemovalState } from '@/lib/console/confirm-name';
import { Callout } from './Callout';
import { TextField } from './Fields';
import forms from '@/styles/forms.module.css';
import styles from './ConfirmRemoval.module.css';

const INITIAL: RemovalState = { status: 'idle' };

/**
 * Removing a whole client or project, behind two presses.
 *
 * The first press only says what will happen, with the real numbers. The
 * second needs the name typed out, because this is the one control in the
 * console that takes a record and everything under it out of sight at once,
 * and a stray click on the wrong page should not be enough.
 */
export function ConfirmRemoval({
  name,
  noun,
  action,
  hidden,
  consequences,
  blocked,
  onOpen,
  startOpen = false,
  onCancel,
}: {
  /** What has to be typed to confirm. */
  name: string;
  noun: 'client' | 'project';
  action: (previous: RemovalState, formData: FormData) => Promise<RemovalState>;
  hidden: Record<string, string>;
  /** One sentence each. Null while they are still being looked up. */
  consequences: string[] | null;
  /** Why it cannot be removed yet, when it cannot. Nothing is offered but Keep. */
  blocked?: string | null;
  /** Called on the first press, for a caller that looks the numbers up then. */
  onOpen?: () => void;
  /** Open already, when a menu item was the first press. */
  startOpen?: boolean;
  /** What Keep does instead of going back to the button. */
  onCancel?: () => void;
}) {
  const [state, formAction, pending] = useActionState(action, INITIAL);
  const [open, setOpen] = useState(startOpen);
  const opened = useRef(false);
  useEffect(() => {
    if (startOpen && !opened.current) {
      opened.current = true;
      onOpen?.();
    }
  }, [startOpen, onOpen]);
  const [typed, setTyped] = useState('');

  if (!open) {
    return (
      <button
        type="button"
        className={`${forms.button} ${forms.danger}`}
        onClick={() => {
          setOpen(true);
          onOpen?.();
        }}
      >
        Remove {noun}
      </button>
    );
  }

  const close = () => {
    setTyped('');
    if (onCancel) onCancel();
    else setOpen(false);
  };

  if (consequences !== null && blocked) {
    return (
      <div className={styles.confirm}>
        <div className={styles.summary}>
          <Callout kind="warn">{blocked}</Callout>
        </div>
        <div className={styles.actions}>
          <button type="button" className={`${forms.button} ${forms.quiet}`} onClick={close}>
            Keep
          </button>
        </div>
      </div>
    );
  }

  // Not ready until the page has said what will happen: a fast typist should
  // not be able to remove something before its consequences are on screen.
  const ready = namesMatch(typed, name) && consequences !== null;

  return (
    <form action={formAction} className={styles.confirm}>
      {Object.entries(hidden).map(([key, value]) => (
        <input key={key} type="hidden" name={key} value={value} />
      ))}

      {consequences === null ? (
        <p className={forms.hint}>Checking what it holds…</p>
      ) : (
        <div className={styles.summary}>
          <Callout kind="warn" title={`If you remove ${name}`} items={consequences} />
        </div>
      )}

      <TextField
        name="confirmName"
        label={`Type ${name} to confirm`}
        value={typed}
        onChange={(event) => setTyped(event.target.value)}
        autoComplete="off"
        spellCheck={false}
        maxLength={200}
        disabled={pending}
        required
      />

      <div className={styles.actions}>
        <button
          type="submit"
          className={`${forms.button} ${forms.danger}`}
          disabled={pending || !ready}
        >
          {pending ? 'Removing…' : `Remove ${noun}`}
        </button>
        <button
          type="button"
          className={`${forms.button} ${forms.quiet}`}
          disabled={pending}
          onClick={close}
        >
          Keep
        </button>
      </div>

      {state.status === 'error' && state.message && (
        <p className={forms.error} role="alert">
          {state.message}
        </p>
      )}
    </form>
  );
}

/** "3 invoices", "invoice": a count in words, without "1". */
function counted(count: number, one: string, many: string): string {
  return count === 1 ? one : `${count} ${many}`;
}

/** The documents out for signature, when there are any. */
export function withdrawnLine(waiting: number): string | null {
  if (waiting === 0) return null;
  return waiting === 1
    ? 'The document waiting for a signature is withdrawn.'
    : `${waiting} documents waiting for a signature are withdrawn.`;
}

/**
 * What stays on record after a removal, and where to find it again: removed
 * clients have their own list, and a removed project is listed on its
 * client's page.
 */
export function onRecordLine(owner: 'Their' | 'Its', invoices: number, signed: number): string {
  // Numbered whenever both are named: "their invoice and 2 signed documents"
  // is fine alone, but "2 invoices and signed document" is not.
  const both = invoices > 0 && signed > 0;
  const say = (count: number, one: string, many: string) =>
    both ? `${count} ${count === 1 ? one : many}` : counted(count, one, many);
  const parts = [
    invoices > 0 ? say(invoices, 'invoice', 'invoices') : null,
    signed > 0 ? say(signed, 'signed document', 'signed documents') : null,
  ].filter((part): part is string => part !== null);
  const place =
    owner === 'Their'
      ? 'You can find them, and bring the client back, under Removed clients.'
      : 'You can bring the project back from its client’s page.';
  if (parts.length === 0) return `${owner} history stays on record. ${place}`;
  const single = parts.length === 1 && invoices + signed === 1;
  return `${owner} ${parts.join(' and ')} ${single ? 'stays' : 'stay'} on record. ${place}`;
}
