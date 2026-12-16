'use client';

import { useActionState } from 'react';
import { Callout } from '@/components/console/Callout';
import { CheckField, NumberField, TextField } from '@/components/console/Fields';
import { saveLimits, saveNotice, saveStorefront, testConnection, type LimitsState, type TestState } from './actions';
import styles from '../../Admin.module.css';
import forms from '@/styles/forms.module.css';
import table from '@/styles/table.module.css';
import hosting from './Hosting.module.css';

/**
 * The connection and what its token may do. Test connection asks the server
 * once and fills in the last column; until then it says "Not checked". When
 * the connection is not set up the button is there but inactive, with the
 * reason beside it.
 */
export function ConnectionPanel({
  state: standing,
  facts,
  unavailable,
  privileges,
}: {
  /** How the connection stands before a test: "Not set up", "Stand-in", "Set". */
  state: string;
  facts: { label: string; value: string }[];
  unavailable: string | null;
  privileges: readonly { key: string; does: string }[];
}) {
  const [state, action, pending] = useActionState(testConnection, { status: 'idle' } as TestState);
  const answered = state.status === 'done' ? state : null;

  return (
    <>
      <div className={table.frame}>
        <div className={table.toolbar}>
          <div className={table.toolbarText}>
            <h2 className={table.title}>Connection</h2>
            <span className={table.count}>{standing}</span>
          </div>
        </div>
        <dl className={hosting.facts}>
          {facts.map((fact) => (
            <div key={fact.label} className={hosting.fact}>
              <dt className={hosting.factLabel}>{fact.label}</dt>
              <dd className={hosting.factValue}>{fact.value}</dd>
            </div>
          ))}
        </dl>
        <div className={`${styles.frameForm} ${styles.hosting}`}>
          <form action={action} className={hosting.test}>
            <button type="submit" className={forms.button} disabled={pending || unavailable !== null}>
              {pending ? 'Asking the server…' : 'Test connection'}
            </button>
            <p className={forms.payoff} role="status" aria-live="polite">
              {unavailable ??
                (state.status === 'idle'
                  ? 'Asks the server what this token may do. Nothing on the server changes.'
                  : `Asked at ${state.at}.`)}
            </p>
          </form>
          {state.status === 'error' && (
            <Callout kind="bad" title="The server could not be asked.">
              {state.message}
            </Callout>
          )}
          {answered && (
            <div className={styles.hosting}>
              <p className={styles.note}>
                {answered.summary} {answered.capacity}
              </p>
              {answered.tooBroad.length > 0 && (
                <Callout
                  kind="bad"
                  title="This token can do more than the console needs."
                  items={answered.tooBroad}
                  action={
                    <span>
                      Make a new token with only the privileges below, replace WHM_API_TOKEN with it, and delete
                      this one in WHM.
                    </span>
                  }
                />
              )}
            </div>
          )}
        </div>
      </div>

      <div className={table.frame}>
        <div className={table.toolbar}>
          <div className={table.toolbarText}>
            <h2 className={table.title}>What the token may do</h2>
            <span className={table.count}>
              {answered ? `${answered.granted.length} of ${privileges.length} granted` : 'Only these, and no others'}
            </span>
          </div>
        </div>
        <div className={table.scroll}>
          <table className={`${table.table} ${table.compact} ${hosting.fits}`}>
            <thead>
              <tr>
                <th className={table.th} scope="col">What the console does with it</th>
                <th className={`${table.th} ${table.deskOnly}`} scope="col">Privilege</th>
                <th className={table.th} scope="col">This token</th>
              </tr>
            </thead>
            <tbody>
              {privileges.map((privilege) => {
                const granted = answered?.granted.includes(privilege.key);
                return (
                  <tr key={privilege.key} className={table.tr}>
                    <td className={`${table.td} ${table.primary}`}>
                      {privilege.does}
                      <span className={`${table.sub} ${table.phoneOnly}`}>{privilege.key}</span>
                    </td>
                    <td className={`${table.td} ${table.nowrap} ${table.deskOnly}`}>
                      <code>{privilege.key}</code>
                    </td>
                    <td className={`${table.td} ${table.nowrap}`}>
                      {!answered ? (
                        <span className={table.muted}>Not checked</span>
                      ) : granted ? (
                        <span className={`${forms.badge} ${forms.badgeGood}`}>Granted</span>
                      ) : (
                        <span className={`${forms.badge} ${forms.badgeWarn}`}>Not granted</span>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>
    </>
  );
}

/** Where clients buy and manage hosting and email: the storefront's address, or empty for none. */
export function StorefrontForm({ url }: { url: string }) {
  const [state, action, pending] = useActionState(saveStorefront, { status: 'idle' } as LimitsState);
  return (
    <form action={action} className={forms.form}>
      <div className={forms.grid}>
        <TextField
          name="url"
          label="Address"
          optional
          type="url"
          inputMode="url"
          defaultValue={url}
          placeholder="https://shop.ubunifutech.com"
          hint="In full, as a client would open it. Empty means the portal sends nobody anywhere."
          autoComplete="off"
          spellCheck={false}
          maxLength={300}
          invalid={state.status === 'error' ? true : undefined}
          disabled={pending}
          wide
        />
      </div>
      <div className={forms.actions}>
        <button type="submit" className={forms.button} disabled={pending}>
          {pending ? 'Saving…' : 'Save'}
        </button>
        {state.message && (
          <p className={state.status === 'error' ? forms.error : forms.hint} role="status" aria-live="polite">
            {state.message}
          </p>
        )}
      </div>
    </form>
  );
}

/** What our own plan with the host allows. The server does not say, so an owner types it. */
export function LimitsForm({ accounts, diskGb }: { accounts: string; diskGb: string }) {
  const [state, action, pending] = useActionState(saveLimits, { status: 'idle' } as LimitsState);
  return (
    <form action={action} className={forms.form}>
      <div className={forms.grid}>
        <NumberField
          name="accounts"
          label="Accounts"
          optional
          defaultValue={accounts}
          min={1}
          step={1}
          disabled={pending}
          suffix="accounts"
        />
        <NumberField
          name="diskGb"
          label="Disk space"
          optional
          defaultValue={diskGb}
          min={1}
          step="any"
          inputMode="decimal"
          disabled={pending}
          suffix="GB"
        />
      </div>
      <div className={forms.actions}>
        <button type="submit" className={forms.button} disabled={pending}>
          {pending ? 'Saving…' : 'Save'}
        </button>
        {state.message && (
          <p className={state.status === 'error' ? forms.error : forms.hint} role="status" aria-live="polite">
            {state.message}
          </p>
        )}
      </div>
    </form>
  );
}

/** How long a client has, and how many times they are told, before their account may be suspended. */
export function NoticeForm({
  days,
  notices,
  reminders,
  bounds,
}: {
  days: number;
  notices: number;
  reminders: boolean;
  bounds: { days: { min: number; max: number }; notices: { min: number; max: number } };
}) {
  const [state, action, pending] = useActionState(saveNotice, { status: 'idle' } as LimitsState);
  return (
    <form action={action} className={forms.form}>
      <div className={forms.grid}>
        <NumberField
          name="days"
          label="Notice period"
          hint="Counted from the first notice given after the invoice fell due."
          defaultValue={String(days)}
          min={bounds.days.min}
          max={bounds.days.max}
          step={1}
          required
          disabled={pending}
          suffix="days"
        />
        <NumberField
          name="notices"
          label="Notices to give"
          hint="Each on a different day, recorded on the invoice."
          defaultValue={String(notices)}
          min={bounds.notices.min}
          max={bounds.notices.max}
          step={1}
          required
          disabled={pending}
          suffix="notices"
        />
        <CheckField
          name="reminders"
          label="Email the notices automatically"
          hint="Each morning the client’s main contact is emailed about an overdue invoice for hosting or email, spread across the notice period, and each email is recorded on the invoice. Suspending stays with an owner."
          defaultChecked={reminders}
          disabled={pending}
          wide
        />
      </div>
      <div className={forms.actions}>
        <button type="submit" className={forms.button} disabled={pending}>
          {pending ? 'Saving…' : 'Save'}
        </button>
        {state.message && (
          <p className={state.status === 'error' ? forms.error : forms.hint} role="status" aria-live="polite">
            {state.message}
          </p>
        )}
      </div>
    </form>
  );
}
