'use client';

import { useActionState, useId, useState } from 'react';
import Link from 'next/link';
import type { ProjectStatus } from '@/generated/prisma/client';
import { moveProject, type MoveState } from './actions';
import { MenuDivider, MenuItem, MenuLink, MenuList, MenuNote, RowMenu } from '@/components/console/RowMenu';
import { RemoveProject } from './RemoveProject';
import forms from '@/styles/forms.module.css';
import styles from './StageActions.module.css';
import page from '../../Admin.module.css';

const INITIAL: MoveState = { status: 'idle' };

export type FixTab = 'fees' | 'billing' | 'documents' | 'updates' | 'overview' | 'review';

export type StageMove = {
  to: ProjectStatus;
  label: string;
  tone?: 'primary' | 'quiet' | 'danger';
  /** Said beside the button before it is pressed; pressing it accepts them. */
  warnings: { message: string; fix: FixTab | null }[];
  /** Why it cannot happen yet, and where that is put right. */
  blocked: { message: string; fix: FixTab | null } | null;
};

const FIX_LABEL: Record<FixTab, string> = {
  fees: 'Go to fees',
  billing: 'Go to billing',
  documents: 'Go to documents',
  updates: 'Go to updates',
  overview: 'See what the client still has to send',
  review: 'Go to the review',
};

const HAND_OFF: Record<FixTab, string> = {
  fees: 'Someone who can set fees needs to do this.',
  billing: 'Someone who handles invoices needs to do this.',
  documents: 'Someone who handles documents needs to do this.',
  updates: 'Someone who runs projects needs to do this.',
  overview: 'Someone who runs projects needs to do this.',
  review: 'Resume the work first to ask for a review.',
};

/**
 * The project's header with its next move: one main button for the step that
 * takes it on (the move, else the next thing done elsewhere such as sending
 * the agreement, else Mark complete, else Raise an invoice), and everything
 * else behind the menu. What the main step warns of is said under the title,
 * where it is read. The expected status travels with the post, so a project
 * someone else moved meanwhile is refused rather than recorded with a history
 * that never happened.
 */
export function StageActions({
  projectId,
  projectSlug,
  status,
  primary,
  complete,
  others,
  link,
  canOpen,
  removal,
  invoice,
  children,
}: {
  projectId: string;
  projectSlug: string;
  status: ProjectStatus;
  primary: StageMove | null;
  /** Shown as its own button. What it warns of is asked about when it is pressed. */
  complete: StageMove | null;
  others: StageMove[];
  link: { label: string; href: string } | null;
  canOpen: Partial<Record<FixTab, boolean>>;
  /** Offer Remove project last in the menu, for someone who may. */
  removal?: { projectName: string } | null;
  /** Where Raise an invoice goes, when there is something to bill. */
  invoice: string | null;
  /** The title and the facts under it. */
  children: React.ReactNode;
}) {
  const formId = useId();
  const [state, action, pending] = useActionState(moveProject, INITIAL);
  const [noting, setNoting] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [removing, setRemoving] = useState(false);

  const fixHref = (tab: FixTab) =>
    tab === 'overview'
      ? `/projects/${projectSlug}#from-the-client`
      : tab === 'review'
        ? `/projects/${projectSlug}#review`
        : `/projects/${projectSlug}?tab=${tab === 'billing' ? 'fees' : tab}`;
  const fix = (tab: FixTab | null) =>
    !tab ? null : canOpen[tab] !== false ? (
      <Link href={fixHref(tab)} className={forms.link}>
        {FIX_LABEL[tab]}
      </Link>
    ) : (
      <span className={styles.handOff}>{HAND_OFF[tab]}</span>
    );

  // Each warning counts as read only for the move it was shown beside.
  const shown = [primary, ...others].flatMap(
    (move) => move?.warnings.map((warning) => `${move.to}|${warning.message}`) ?? [],
  );
  const confirming = state.status === 'confirm' && state.to;
  const confirmLabel = [primary, complete, ...others].find((move) => move?.to === state.to)?.label;

  // One main step; whatever else is on offer goes in the menu.
  const main: 'primary' | 'link' | 'complete' | 'invoice' | null = primary
    ? 'primary'
    : link
      ? 'link'
      : complete
        ? 'complete'
        : invoice
          ? 'invoice'
          : null;
  const menuLink = link && main !== 'link' ? link : null;
  const menuComplete = complete && main !== 'complete' ? complete : null;
  const menuInvoice = invoice && main !== 'invoice' ? invoice : null;
  const hasMenu = Boolean(menuLink || menuComplete || menuInvoice || others.length > 0 || removal);
  const moves = Boolean(primary || complete || others.length > 0);

  return (
    <div className={page.projectTitleRow}>
      <div className={page.headText}>
        {children}

        <div className={styles.lines}>
          {primary?.blocked && (
            <p className={styles.line}>
              {primary.blocked.message} {fix(primary.blocked.fix)}
            </p>
          )}
          {primary &&
            !confirming &&
            primary.warnings.map((warning) => (
              <p key={warning.message} className={styles.line}>
                {warning.message} {fix(warning.fix)}
              </p>
            ))}

          {confirming && (
            <div className={styles.confirm} role="alert">
              {state.guards?.map((guard) => (
                <p key={guard.message} className={styles.line}>
                  {guard.message}
                </p>
              ))}
              <input type="hidden" name="acknowledged" value="on" form={formId} />
              <button
                type="submit"
                name="to"
                value={state.to}
                form={formId}
                className={forms.button}
                disabled={pending}
              >
                {confirmLabel ? `${confirmLabel} anyway` : 'Move anyway'}
              </button>
            </div>
          )}

          {moves &&
            (noting ? (
              <textarea
                name="note"
                form={formId}
                className={`${forms.control} ${forms.textarea} ${styles.note}`}
                maxLength={2000}
                placeholder="A note for the project history"
                aria-label="Note for the project history"
              />
            ) : (
              <button type="button" className={`${forms.link} ${styles.addNote}`} onClick={() => setNoting(true)}>
                Add a note to the move
              </button>
            ))}

          {state.status === 'error' && (
            <p className={forms.error} role="alert">
              {state.message}
            </p>
          )}
          {state.status === 'done' && (
            <p className={styles.done} role="status">
              {state.message}
            </p>
          )}
        </div>
      </div>

      <form id={formId} action={action} className={styles.buttons}>
        <input type="hidden" name="projectId" value={projectId} />
        <input type="hidden" name="expectedFrom" value={status} />
        {shown.map((value) => (
          <input key={value} type="hidden" name="shown" value={value} />
        ))}

        {main === 'primary' && primary && (
          <button
            type="submit"
            name="to"
            value={primary.to}
            className={forms.button}
            disabled={pending || primary.blocked !== null}
          >
            {pending ? 'Moving…' : primary.label}
          </button>
        )}
        {main === 'link' && link && (
          <Link href={link.href} className={forms.button}>
            {link.label}
          </Link>
        )}
        {main === 'complete' && complete && (
          <button type="submit" name="to" value={complete.to} className={forms.button} disabled={pending}>
            {pending ? 'Moving…' : complete.label}
          </button>
        )}
        {main === 'invoice' && invoice && (
          <Link href={invoice} className={forms.button}>
            Raise an invoice
          </Link>
        )}

        {hasMenu && (
          <RowMenu
            label="More moves"
            open={menuOpen}
            onOpenChange={(next) => {
              setMenuOpen(next);
              if (!next) setRemoving(false);
            }}
            wide={removing}
          >
            {removing && removal ? (
              <RemoveProject
                projectId={projectId}
                projectName={removal.projectName}
                startOpen
                onCancel={() => setRemoving(false)}
              />
            ) : (
              <>
                {(menuLink || menuComplete || menuInvoice) && (
                  <MenuList>
                    {menuLink && <MenuLink href={menuLink.href}>{menuLink.label}</MenuLink>}
                    {menuComplete && (
                      <MenuItem type="submit" form={formId} name="to" value={menuComplete.to} disabled={pending}>
                        {menuComplete.label}
                      </MenuItem>
                    )}
                    {menuInvoice && <MenuLink href={menuInvoice}>Raise an invoice</MenuLink>}
                  </MenuList>
                )}
                {(menuLink || menuComplete || menuInvoice) && others.length > 0 && <MenuDivider />}
                {others.length > 0 && (
                  <MenuList>
                    {others.map((move) => (
                      <MenuItem
                        key={move.to}
                        type="submit"
                        form={formId}
                        name="to"
                        value={move.to}
                        danger={move.tone === 'danger'}
                        disabled={pending || move.blocked !== null}
                      >
                        {move.label}
                      </MenuItem>
                    ))}
                  </MenuList>
                )}
                {others.some((move) => move.blocked || move.warnings.length > 0) && (
                  <MenuNote>
                    {others
                      .flatMap((move) => [
                        ...(move.blocked ? [`${move.label}: ${move.blocked.message}`] : []),
                        ...move.warnings.map((warning) => `${move.label}: ${warning.message}`),
                      ])
                      .join(' ')}
                  </MenuNote>
                )}
                {removal && (
                  <>
                    <MenuDivider />
                    <MenuList>
                      <MenuItem danger onClick={() => setRemoving(true)}>
                        Remove project
                      </MenuItem>
                    </MenuList>
                  </>
                )}
              </>
            )}
          </RowMenu>
        )}
      </form>
    </div>
  );
}
