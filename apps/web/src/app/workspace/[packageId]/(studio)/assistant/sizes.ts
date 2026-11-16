/** The task sizes: one table in package-contract (`TASK_SIZES`, extension-seams-v3 §2); named here as the UI calls them. */
import { TASK_SIZES, type TaskSize } from "@alembic/package-contract";

export const JOB_SIZES = TASK_SIZES;
export type JobSize = TaskSize;
export const MAX_TASK = 4000;
