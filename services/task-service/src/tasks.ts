import { Prisma, TaskPriority, TaskStatus, type PrismaClient, type Task } from "../generated/client/index.js";
import { z } from "zod";

export const taskId = z.string().uuid();
const fields = z.object({
  title: z.string().trim().min(1).max(200),
  description: z.string().trim().max(4000).nullable().optional(),
  assignedTo: z.string().trim().min(1).max(320).nullable().optional(),
  assigneeId: taskId.nullable().optional(),
  priority: z.nativeEnum(TaskPriority).optional(),
  status: z.nativeEnum(TaskStatus).optional(),
  dueDate: z.string().datetime({ offset: true }).transform((value) => new Date(value)).nullable().optional(),
}).strict();

export type AssignmentInput = { assigneeId?: string | null; assignedTo?: string | null };
const singleAssignment = ({ assigneeId, assignedTo }: AssignmentInput) => assigneeId === undefined || assignedTo === undefined;
const assignmentMessage = "Provide either assigneeId or assignedTo";
export const taskInput = fields.extend({ eventId: taskId }).refine(singleAssignment, assignmentMessage);
export const taskUpdate = fields.partial()
  .refine((data) => Object.keys(data).length > 0, "At least one field is required")
  .refine(singleAssignment, assignmentMessage);
export const statusUpdate = z.object({ status: z.nativeEnum(TaskStatus) }).strict();

export type TaskUpdate = z.infer<typeof taskUpdate>;

export interface TaskStore {
  checkHealth(): Promise<void>;
  list(eventId?: string): Promise<Task[]>;
  findById(id: string): Promise<Task | null>;
  create(data: z.infer<typeof taskInput>): Promise<Task>;
  update(id: string, data: TaskUpdate): Promise<{ before: Task; after: Task } | null>;
  remove(id: string): Promise<boolean>;
}

export function prismaTaskStore(db: PrismaClient): TaskStore {
  return {
    async checkHealth() {
      await db.$queryRaw`SELECT 1`;
    },
    list: (eventId) => db.task.findMany({
      where: { eventId },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    }),
    findById: (id) => db.task.findUnique({ where: { id } }),
    create: (data) => db.task.create({ data }),
    update: (id, data) => db.$transaction(async (tx) => {
      // Serialize changes to the same task so overlapping requests compare against the saved state.
      await tx.$queryRaw`SELECT "id" FROM "Task" WHERE "id" = ${id}::uuid FOR UPDATE`;
      const before = await tx.task.findUnique({ where: { id } });
      if (!before) return null;
      const after = await tx.task.update({ where: { id }, data });
      return { before, after };
    }),
    async remove(id) {
      try {
        await db.task.delete({ where: { id } });
        return true;
      } catch (error) {
        if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2025") return false;
        throw error;
      }
    },
  };
}
