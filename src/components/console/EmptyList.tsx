import table from '@/styles/table.module.css';

/**
 * What a list says when there is nothing in it: one sentence and, where there
 * is one, the action that would fill it. Shown in place of the table, never
 * inside it: a row of column headings over a tall blank box says nothing the
 * sentence does not, and looks like something failed to load.
 */
export function EmptyList({ children, action }: { children: React.ReactNode; action?: React.ReactNode }) {
  return (
    <div className={table.emptyList}>
      <p className={table.emptyListText}>{children}</p>
      {action}
    </div>
  );
}
