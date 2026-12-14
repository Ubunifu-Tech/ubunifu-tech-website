import { requireClient } from '@/lib/console/auth';
import { portalProjects } from '@/lib/console/portal-projects';
import { ListToolbar } from '@/components/console/ListToolbar';
import { EmptyList } from '@/components/console/EmptyList';
import { ProjectsTable } from '../ProjectsTable';
import styles from '../Portal.module.css';
import forms from '@/styles/forms.module.css';
import Link from 'next/link';

export const metadata = { title: 'Projects' };

/** All of the client's projects: those in progress, and the finished ones under their own view. */
export default async function PortalProjects({ searchParams }: { searchParams: Promise<{ show?: string }> }) {
  const actor = await requireClient();
  const { show } = await searchParams;
  const rows = await portalProjects(actor.clientId);
  const finished = rows.filter((row) => row.finished);
  const current = rows.filter((row) => !row.finished);
  const view = show === 'finished' ? 'finished' : 'current';
  const shown = view === 'finished' ? finished : current;

  return (
    <main className={styles.page}>
      <div className={styles.pageHead}>
        <h1 className={styles.heading}>Projects</h1>
      </div>

      {rows.length === 0 ? (
        <EmptyList
          action={
            <Link href="/requests/new" className={`${forms.button} ${forms.quiet}`}>
              New request
            </Link>
          }
        >
          Your first project appears here once it is set up.
        </EmptyList>
      ) : (
        <ProjectsTable
          rows={shown}
          empty={view === 'finished' ? 'No project has finished yet.' : 'Nothing is in progress just now.'}
          toolbar={
            finished.length > 0 ? (
              <ListToolbar
                path="/projects"
                views={[
                  { key: 'current', label: 'In progress', count: current.length },
                  { key: 'finished', label: 'Finished', count: finished.length },
                ]}
                current={view}
                defaultView="current"
              />
            ) : undefined
          }
        />
      )}
    </main>
  );
}
