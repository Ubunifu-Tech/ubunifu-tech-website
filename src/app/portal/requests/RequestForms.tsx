'use client';

import { useActionState, useState } from 'react';
import { raiseRequest, replyToRequest, type RequestState } from './actions';
import { SignInAgain } from '../SignInAgain';
import { TICKET_KINDS } from '@/lib/console/tickets';
import forms from '@/styles/forms.module.css';
import { Select } from '@/components/console/Select';

const INITIAL: RequestState = { status: 'idle' };

/**
 * Asking us for something.
 *
 * No priority field. Everything a client raises is urgent to the client, and
 * asking them to rank it either produces all-urgent or makes them feel they
 * are being sorted. We set that on triage, where the comparison across clients
 * can actually be made.
 */
export function RaiseRequestForm({
  projects,
  services = [],
  defaults = {},
}: {
  projects: { id: string; name: string }[];
  /** The client's services, for "About a service". */
  services?: { id: string; name: string }[];
  /** Filled in already, when a page sent them here about something. */
  defaults?: { kind?: string; subject?: string; projectId?: string; serviceId?: string };
}) {
  const [state, action, pending] = useActionState(raiseRequest, INITIAL);
  const [kind, setKind] = useState<string>(
    TICKET_KINDS.some((option) => option.value === defaults.kind)
      ? (defaults.kind as string)
      : TICKET_KINDS[0].value,
  );
  // Held here, so what they wrote is still there if sending it fails.
  const [projectId, setProjectId] = useState(
    projects.some((project) => project.id === defaults.projectId) ? (defaults.projectId as string) : '',
  );
  const [serviceId, setServiceId] = useState(
    services.some((service) => service.id === defaults.serviceId) ? (defaults.serviceId as string) : '',
  );
  const [subject, setSubject] = useState(defaults.subject ?? '');
  const [body, setBody] = useState('');

  const chosen = TICKET_KINDS.find((option) => option.value === kind);

  return (
    <form action={action} className={forms.form}>
      <div className={forms.grid}>
        <div className={forms.field}>
          <label className={forms.label} htmlFor="req-kind">
            What do you need?
          </label>
          <Select
              id="req-kind"
              name="kind"
              value={kind}
              onValueChange={setKind}
              options={TICKET_KINDS}
              disabled={pending}
            />
          {chosen && <p className={forms.hint}>{chosen.hint}</p>}
        </div>

        {projects.length > 0 && (
          <div className={forms.field}>
            <label className={forms.label} htmlFor="req-project">
              Which project <span className={forms.optional}>(optional)</span>
            </label>
            <Select
                id="req-project"
                name="projectId"
                value={projectId}
                onValueChange={setProjectId}
                options={[
                  { value: '', label: 'Not about a particular project' },
                  ...projects.map((project) => ({ value: project.id, label: project.name })),
                ]}
                disabled={pending}
              />
          </div>
        )}

        {services.length > 0 && (
          <div className={forms.field}>
            <label className={forms.label} htmlFor="req-service">
              About a service <span className={forms.optional}>(optional)</span>
            </label>
            <Select
              id="req-service"
              name="serviceId"
              value={serviceId}
              onValueChange={setServiceId}
              options={[
                { value: '', label: 'Not about a service' },
                ...services.map((service) => ({ value: service.id, label: service.name })),
              ]}
              disabled={pending}
            />
          </div>
        )}

        <div className={`${forms.field} ${forms.wide}`}>
          <label className={forms.label} htmlFor="req-subject">
            Subject
          </label>
          <input
            id="req-subject"
            name="subject"
            className={forms.control}
            value={subject}
            onChange={(event) => setSubject(event.target.value)}
            minLength={4}
            maxLength={160}
            required
            placeholder="The contact form is not reaching us"
            disabled={pending}
          />
        </div>

        <div className={`${forms.field} ${forms.wide}`}>
          <label className={forms.label} htmlFor="req-body">
            Details
          </label>
          <textarea
            id="req-body"
            name="body"
            className={`${forms.control} ${forms.textarea}`}
            value={body}
            onChange={(event) => setBody(event.target.value)}
            minLength={10}
            maxLength={8000}
            required
            placeholder="For a problem, what happened and when. For a change, what you would like."
            disabled={pending}
          />
        </div>
      </div>

      <div className={forms.actions}>
        <button type="submit" className={forms.button} disabled={pending}>
          {pending ? 'Sending…' : 'Send request'}
        </button>
        <p className={forms.payoff}>We will reply here.</p>
      </div>

      {state.message && (
        <p className={forms.error} role="alert">
          {state.message}
          {state.signedOut && <SignInAgain />}
        </p>
      )}
    </form>
  );
}

export function ReplyForm({ ticketId, closed }: { ticketId: string; closed: boolean }) {
  const [state, action, pending] = useActionState(replyToRequest, INITIAL);
  // Kept if sending fails; cleared once it is sent.
  const [body, setBody] = useState('');
  const [seen, setSeen] = useState(state);
  if (state !== seen) {
    setSeen(state);
    if (state.status === 'done') setBody('');
  }

  if (closed) {
    return (
      <p className={forms.hint}>
        This request is closed. If you need more help, raise a new request.
      </p>
    );
  }

  return (
    <form action={action} className={forms.form}>
      <input type="hidden" name="ticketId" value={ticketId} />
      <div className={forms.field}>
        <label className={forms.label} htmlFor="reply-body">
          Reply
        </label>
        <textarea
          id="reply-body"
          name="body"
          className={`${forms.control} ${forms.textarea}`}
          value={body}
          onChange={(event) => setBody(event.target.value)}
          minLength={2}
          maxLength={8000}
          required
          disabled={pending}
        />
      </div>
      <div className={forms.actions}>
        <button type="submit" className={forms.button} disabled={pending}>
          {pending ? 'Sending…' : 'Send'}
        </button>
      </div>
      {state.message && (
        <p
          className={state.status === 'error' ? forms.error : forms.hint}
          role="status"
          aria-live="polite"
        >
          {state.message}
          {state.signedOut && <SignInAgain />}
        </p>
      )}
    </form>
  );
}
