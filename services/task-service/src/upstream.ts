import { z } from "zod";
import { recordUpstreamRequest, type ServiceMetrics } from "@eventops/observability";
import { HttpError } from "./http-error.js";

export type NotificationMessage = {
  recipient: string;
  message: string;
  type: "TASK_ASSIGNED" | "TASK_STATUS_CHANGED";
  relatedTaskId: string;
};

export interface TaskDependencies {
  verifyEvent(eventId: string, requestId: string): Promise<void>;
  notify(message: NotificationMessage, requestId: string): Promise<void>;
}

const resourceResponse = z.object({
  success: z.literal(true),
  data: z.object({ id: z.string().uuid() }),
});
const missingEventResponse = z.object({
  success: z.literal(false),
  error: z.object({ code: z.literal("EVENT_NOT_FOUND") }),
});

function elapsedSeconds(startedAt: bigint): number {
  return Number(process.hrtime.bigint() - startedAt) / 1_000_000_000;
}

export function dependencies(config: {
  eventUrl: string;
  notificationUrl: string;
  internalToken: string;
  timeoutMs: number;
  metrics?: ServiceMetrics;
}): TaskDependencies {
  return {
    async verifyEvent(eventId, requestId) {
      const startedAt = process.hrtime.bigint();
      try {
        const response = await fetch(new URL(`/events/${eventId}`, config.eventUrl), {
          headers: { "X-Request-ID": requestId },
          signal: AbortSignal.timeout(config.timeoutMs),
          redirect: "error",
        }).catch(() => {
          throw new HttpError(503, "EVENT_SERVICE_UNAVAILABLE", "Event Service could not be reached");
        });
        if (response.status >= 500) {
          await response.body?.cancel().catch(() => {});
          throw new HttpError(503, "EVENT_SERVICE_UNAVAILABLE", "Event Service is unavailable");
        }
        let body: unknown;
        try {
          body = await response.json();
        } catch (error) {
          if (error instanceof Error && ["AbortError", "TimeoutError"].includes(error.name)) {
            throw new HttpError(503, "EVENT_SERVICE_UNAVAILABLE", "Event Service timed out");
          }
          throw new HttpError(502, "INVALID_EVENT_RESPONSE", "Event Service returned an invalid response");
        }
        if (response.status === 404 && missingEventResponse.safeParse(body).success) {
          throw new HttpError(404, "EVENT_NOT_FOUND", "Event not found");
        }
        const result = resourceResponse.safeParse(body);
        if (response.status !== 200 || !result.success || result.data.data.id.toLowerCase() !== eventId.toLowerCase()) {
          throw new HttpError(502, "INVALID_EVENT_RESPONSE", "Event Service returned an invalid response");
        }
        if (config.metrics) {
          recordUpstreamRequest(
            config.metrics,
            "event-service",
            "verify_event",
            "success",
            elapsedSeconds(startedAt),
          );
        }
      } catch (error) {
        if (config.metrics) {
          recordUpstreamRequest(
            config.metrics,
            "event-service",
            "verify_event",
            "failure",
            elapsedSeconds(startedAt),
          );
        }
        throw error;
      }
    },
    async notify(message, requestId) {
      const startedAt = process.hrtime.bigint();
      try {
        const response = await fetch(new URL("/notifications/internal", config.notificationUrl), {
          method: "POST",
          signal: AbortSignal.timeout(config.timeoutMs),
          redirect: "error",
          headers: {
            "Content-Type": "application/json",
            "X-Request-ID": requestId,
            "X-Internal-Token": config.internalToken,
          },
          body: JSON.stringify(message),
        });
        if (response.status !== 201) {
          await response.body?.cancel().catch(() => {});
          throw new Error(`Notification Service returned HTTP ${response.status}`);
        }
        if (!resourceResponse.safeParse(await response.json()).success) {
          throw new Error("Notification Service returned an invalid response");
        }
        if (config.metrics) {
          recordUpstreamRequest(
            config.metrics,
            "notification-service",
            "create_notification",
            "success",
            elapsedSeconds(startedAt),
          );
        }
      } catch (error) {
        if (config.metrics) {
          recordUpstreamRequest(
            config.metrics,
            "notification-service",
            "create_notification",
            "failure",
            elapsedSeconds(startedAt),
          );
        }
        throw error;
      }
    },
  };
}
