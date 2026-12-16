'use client';

import { useActionState, useState } from 'react';
import { SelectField, TextField } from '@/components/console/Fields';
import { MenuDivider, MenuItem, MenuList, MenuNote, MenuTitle, RowMenu } from '@/components/console/RowMenu';
import {
  DNS_TTL_CHOICES,
  DNS_TTL_DEFAULT,
  DNS_TYPE_HINT,
  EDITABLE_DNS_TYPES,
  dnsFullName,
  formatTtl,
  type EditableDnsType,
} from '@/lib/console/dns-rules';
import {
  addDnsRecordAction,
  changeDnsRecordAction,
  removeDnsRecordAction,
  copyRegistrarFactsAction,
  type FormState,
} from '../actions';
import forms from '@/styles/forms.module.css';

const IDLE: FormState = { status: 'idle' };

const VALUE_LABEL: Record<EditableDnsType, string> = {
  A: 'IPv4 address',
  AAAA: 'IPv6 address',
  CNAME: 'Points to',
  MX: 'Mail server',
  TXT: 'Text',
};
const VALUE_EXAMPLE: Record<EditableDnsType, string> = {
  A: '76.76.21.21',
  AAAA: '2606:4700::1111',
  CNAME: 'cname.vercel-dns.com',
  MX: 'mail.example.com',
  TXT: 'v=spf1 include:example.com ~all',
};

/** The choices for how long a record is remembered, with the record's own when it is none of ours. */
function TtlField({ value, onChange, disabled }: { value: string; onChange: (value: string) => void; disabled: boolean }) {
  const known = DNS_TTL_CHOICES.some((choice) => String(choice.seconds) === value);
  return (
    <SelectField name="ttl" label="Remembered for" value={value} onChange={onChange} disabled={disabled}>
      {!known && <option value={value}>{formatTtl(Number(value))}</option>}
      {DNS_TTL_CHOICES.map((choice) => (
        <option key={choice.seconds} value={String(choice.seconds)}>
          {choice.label}
        </option>
      ))}
    </SelectField>
  );
}

function Said({ state }: { state: FormState }) {
  if (state.status === 'idle' || !state.message) return null;
  return (
    <p className={state.status === 'error' ? forms.error : forms.hint} role="status" aria-live="polite">
      {state.message}
    </p>
  );
}

/** Add a record: its kind first, since the kind decides what the value is. */
export function AddDnsRecord({ serviceId, zone }: { serviceId: string; zone: string }) {
  const [state, action, pending] = useActionState(addDnsRecordAction, IDLE);
  const [type, setType] = useState<EditableDnsType>('A');
  const [name, setName] = useState('');
  const [data, setData] = useState('');
  const [priority, setPriority] = useState('10');
  const [ttl, setTtl] = useState(String(DNS_TTL_DEFAULT));
  const [sent, setSent] = useState<FormState>(IDLE);
  // Once a record is added the form empties, ready for the next.
  if (state !== sent) {
    setSent(state);
    if (state.status === 'done') {
      setName('');
      setData('');
    }
  }

  return (
    <form action={action} className={forms.form}>
      <input type="hidden" name="serviceId" value={serviceId} />
      <div className={forms.grid}>
        <SelectField
          name="type"
          label="Kind"
          value={type}
          onChange={(value) => setType(value as EditableDnsType)}
          hint={DNS_TYPE_HINT[type]}
          invalid={state.field === 'type' ? true : undefined}
          disabled={pending}
        >
          {EDITABLE_DNS_TYPES.map((kind) => (
            <option key={kind} value={kind}>
              {kind}
            </option>
          ))}
        </SelectField>
        <TextField
          name="name"
          label="Name"
          value={name}
          onChange={(event) => setName(event.target.value)}
          placeholder="@"
          hint={`The part before ${zone}, such as www. @ or empty is ${zone} itself.`}
          invalid={state.field === 'name' ? true : undefined}
          autoComplete="off"
          spellCheck={false}
          maxLength={200}
          disabled={pending}
        />
        <TextField
          name="data"
          label={VALUE_LABEL[type]}
          value={data}
          onChange={(event) => setData(event.target.value)}
          placeholder={VALUE_EXAMPLE[type]}
          invalid={state.field === 'data' ? true : undefined}
          autoComplete="off"
          spellCheck={false}
          maxLength={1000}
          disabled={pending}
          required
          wide={type === 'TXT'}
        />
        {type === 'MX' && (
          <TextField
            name="priority"
            label="Priority"
            value={priority}
            onChange={(event) => setPriority(event.target.value)}
            hint="The lowest is tried first."
            invalid={state.field === 'priority' ? true : undefined}
            inputMode="numeric"
            maxLength={5}
            disabled={pending}
          />
        )}
        <TtlField value={ttl} onChange={setTtl} disabled={pending} />
      </div>
      <div className={forms.actions}>
        <button type="submit" className={forms.button} disabled={pending}>
          {pending ? 'Adding…' : 'Add the record'}
        </button>
        <Said state={state} />
      </div>
    </form>
  );
}

/** Change or remove one record, behind the row's one button. */
export function DnsRecordMenu({
  serviceId,
  zone,
  record,
}: {
  serviceId: string;
  zone: string;
  record: { id: string; name: string; type: EditableDnsType; data: string; ttl: number; priority: number | null };
}) {
  const [open, setOpen] = useState(false);
  const [mode, setMode] = useState<'menu' | 'change' | 'remove'>('menu');
  const [changeState, changeAction, changing] = useActionState(changeDnsRecordAction, IDLE);
  const [removeState, removeAction, removing] = useActionState(removeDnsRecordAction, IDLE);
  const [name, setName] = useState(record.name);
  const [data, setData] = useState(record.data);
  const [priority, setPriority] = useState(String(record.priority ?? 10));
  const [ttl, setTtl] = useState(String(record.ttl));
  const full = dnsFullName(record.name, zone);
  const last = [changeState, removeState].find((state) => state.status === 'error' && state.message);

  const close = (next: boolean) => {
    setOpen(next);
    if (!next) setMode('menu');
  };

  return (
    <RowMenu label={`Actions for the ${record.type} record on ${full}`} open={open} onOpenChange={close} wide={mode !== 'menu'}>
      {mode === 'menu' && (
        <>
          <MenuList>
            <MenuItem onClick={() => setMode('change')}>Change</MenuItem>
            <MenuDivider />
            <MenuItem danger onClick={() => setMode('remove')}>
              Remove
            </MenuItem>
          </MenuList>
          {last?.message && <MenuNote tone="bad">{last.message}</MenuNote>}
        </>
      )}

      {mode === 'change' && (
        <form action={changeAction} className={forms.form}>
          <MenuTitle>
            {record.type} record on {full}
          </MenuTitle>
          <input type="hidden" name="serviceId" value={serviceId} />
          <input type="hidden" name="recordId" value={record.id} />
          <TextField
            name="name"
            label="Name"
            value={name}
            onChange={(event) => setName(event.target.value)}
            invalid={changeState.field === 'name' ? true : undefined}
            autoComplete="off"
            spellCheck={false}
            maxLength={200}
            disabled={changing}
          />
          <TextField
            name="data"
            label={VALUE_LABEL[record.type]}
            value={data}
            onChange={(event) => setData(event.target.value)}
            invalid={changeState.field === 'data' ? true : undefined}
            autoComplete="off"
            spellCheck={false}
            maxLength={1000}
            disabled={changing}
            required
          />
          {record.type === 'MX' && (
            <TextField
              name="priority"
              label="Priority"
              value={priority}
              onChange={(event) => setPriority(event.target.value)}
              invalid={changeState.field === 'priority' ? true : undefined}
              inputMode="numeric"
              maxLength={5}
              disabled={changing}
            />
          )}
          <TtlField value={ttl} onChange={setTtl} disabled={changing} />
          <div className={forms.actions}>
            <button type="submit" className={forms.button} disabled={changing}>
              {changing ? 'Saving…' : 'Save'}
            </button>
            <button type="button" className={`${forms.button} ${forms.quiet}`} onClick={() => setMode('menu')} disabled={changing}>
              Back
            </button>
          </div>
          <Said state={changeState} />
        </form>
      )}

      {mode === 'remove' && (
        <form action={removeAction} className={forms.form}>
          <MenuTitle>
            Remove the {record.type} record on {full}?
          </MenuTitle>
          <p className={forms.hint}>
            {record.type === 'MX'
              ? 'Mail for the domain stops arriving at that server. '
              : record.type === 'TXT'
                ? 'Whatever reads this text stops finding it. '
                : 'The name stops pointing there. '}
            It is removed at the registrar straight away, and can be added again.
          </p>
          <input type="hidden" name="serviceId" value={serviceId} />
          <input type="hidden" name="recordId" value={record.id} />
          <div className={forms.actions}>
            <button type="submit" className={`${forms.button} ${forms.danger}`} disabled={removing}>
              {removing ? 'Removing…' : 'Remove the record'}
            </button>
            <button type="button" className={`${forms.button} ${forms.quiet}`} onClick={() => setMode('menu')} disabled={removing}>
              Keep
            </button>
          </div>
          <Said state={removeState} />
        </form>
      )}
    </RowMenu>
  );
}

/** Copies the registrar's expiry date and auto-renew onto our own record of the service. */
export function CopyRegistrarFacts({ serviceId }: { serviceId: string }) {
  const [state, action, pending] = useActionState(copyRegistrarFactsAction, IDLE);
  return (
    <form action={action} className={forms.actionsBare}>
      <input type="hidden" name="serviceId" value={serviceId} />
      <button type="submit" className={`${forms.button} ${forms.quiet}`} disabled={pending}>
        {pending ? 'Updating…' : 'Use the registrar’s dates'}
      </button>
      <Said state={state} />
    </form>
  );
}
