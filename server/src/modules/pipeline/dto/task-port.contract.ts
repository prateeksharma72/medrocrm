/**
 * The task-creation port (FR-04.9).
 *
 * "Closed Won triggers a handoff summary and an onboarding task template for
 * the MedroWorks pipeline." Tasks belong to `activity` (FR-05.4), which does
 * not exist until Day 4 — and writing `task` rows from here would be the
 * cross-module write ADR-03 forbids whenever it does.
 *
 * So `pipeline` declares what it needs and the composition root binds it. Today
 * that binding is a recorder that keeps the requested tasks on the handoff
 * summary; on Day 4 it becomes a call into `activity`'s public service, and
 * nothing in this module changes.
 *
 * The interface is deliberately narrower than FR-05.4's task model: a handoff
 * needs a title, an assignee and a due offset, and asking for anything more
 * would couple this module to a shape it has no opinion about.
 */
export interface TaskRequest {
  readonly title: string;
  readonly assigneeId: string | null;
  /** Days after the close, so the port needs no clock of its own. */
  readonly dueInDays: number;
  readonly relatedType: 'opportunity' | 'account';
  readonly relatedId: string;
  readonly template: string;
}

export interface TaskCreator {
  /** Creates a set of tasks, returning the ids it managed to create. */
  createTasks(tasks: readonly TaskRequest[]): Promise<readonly string[]>;
}

export const TASK_CREATOR = Symbol.for('medro.pipeline.taskCreator');

/**
 * The MedroWorks onboarding template (FR-04.9).
 *
 * Data rather than code so FR-08's workflow builder can replace it with a
 * configured set without touching the close path. The due offsets are the
 * order the work actually happens in: the tenant has to exist before data can
 * be imported into it, and training is pointless before either.
 */
export const MEDROWORKS_ONBOARDING: ReadonlyArray<
  Pick<TaskRequest, 'title' | 'dueInDays' | 'template'>
> = [
  { title: 'Create and configure MedroWorks tenant', dueInDays: 2, template: 'onboarding' },
  { title: 'Employee data import', dueInDays: 7, template: 'onboarding' },
  { title: 'Admin and HR training session', dueInDays: 14, template: 'onboarding' },
];
