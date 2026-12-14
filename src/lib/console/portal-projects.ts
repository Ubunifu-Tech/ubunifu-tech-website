import 'server-only';
import { db } from '@/lib/db';
import { awaitingSignature, waitingOnClient } from '@/lib/console/live';
import { numbers } from '@/lib/console/money';
import { clientStage, type StatusTone } from '@/lib/console/project-status';

/** A project as the portal lists it: on Home and on Projects. */
export type PortalProjectRow = {
  id: string;
  name: string;
  slug: string;
  reference: string;
  stage: { label: string; tone: StatusTone };
  done: number;
  total: number;
  /** Items asked of the client and not yet sent. */
  waiting: number;
  target: Date | null;
  finished: boolean;
  /** An open review round, for Home's Needs you. */
  review: { round: number; title: string } | null;
};

const FINISHED = ['closed', 'cancelled'];

/** This client's projects, newest first. Scoped by the signed-in contact's client, never by an id from the URL. */
export async function portalProjects(clientId: string, now = new Date()): Promise<PortalProjectRow[]> {
  const [projects, signing] = await Promise.all([
    db.project
      .findMany({
        where: { clientId, deletedAt: null },
        orderBy: { createdAt: 'desc' },
        select: {
          id: true,
          name: true,
          slug: true,
          reference: true,
          status: true,
          targetDate: true,
          phases: {
            select: { deliverables: { where: { isClientVisible: true }, select: { isComplete: true } } },
          },
          assetRequests: { where: waitingOnClient, select: { id: true } },
          reviews: {
            where: { status: { not: 'withdrawn' } },
            orderBy: { round: 'desc' },
            take: 1,
            select: { round: true, title: true, status: true },
          },
        },
      })
      .then(numbers),
    db.document.findMany({
      where: { project: { clientId, deletedAt: null }, ...awaitingSignature(now) },
      select: { projectId: true },
    }),
  ]);
  return projects.map((project) => {
    const tasks = project.phases.flatMap((phase) => phase.deliverables);
    const review = project.reviews[0];
    return {
      id: project.id,
      name: project.name,
      slug: project.slug,
      reference: project.reference,
      stage: clientStage(project.status, review, {
        waiting: signing.some((document) => document.projectId === project.id),
      }),
      done: tasks.filter((task) => task.isComplete).length,
      total: tasks.length,
      waiting: project.assetRequests.length,
      target: project.targetDate,
      finished: FINISHED.includes(project.status),
      review: review?.status === 'open' ? { round: review.round, title: review.title } : null,
    };
  });
}
