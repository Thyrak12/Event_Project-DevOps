import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import amqp, { type ConfirmChannel, type ConsumeMessage } from "amqplib";
import { z } from "zod";
import { logJson } from "@eventops/observability";
import { configuredUrl, uuid } from "./http.js";

export const domainTypes = [
  "event.created", "event.member.invited", "event.member.removed",
  "task.created", "task.assigned", "task.reassigned", "task.status.updated",
  "task.completed", "task.deadline.reminder",
] as const;
export const domainSchema = z.object({
  id: uuid, type: z.enum(domainTypes), version: z.literal(1), occurredAt: z.string().datetime(),
  requestId: z.string().min(1), eventId: uuid, actorId: uuid.nullable(),
  data: z.record(z.string(), z.union([z.string(), z.null()])),
});
export type DomainEvent = z.infer<typeof domainSchema>;

export function domainEvent(type: DomainEvent["type"], eventId: string, actorId: string | null,
  requestId: string, data: DomainEvent["data"]): DomainEvent {
  return { id: randomUUID(), type, version: 1, occurredAt: new Date().toISOString(), eventId, actorId, requestId, data };
}

const exchange = "eventops.domain";
const deadExchange = "eventops.dead";
const inboxExchange = "eventops.inbox";
const notifications = "eventops.notifications";
const retries = "eventops.notifications.retry";
const deadLetters = "eventops.notifications.dead";
const quorum = { "x-queue-type": "quorum" };

async function topology(channel: ConfirmChannel) {
  await channel.assertExchange(exchange, "topic", { durable: true });
  await channel.assertExchange(deadExchange, "direct", { durable: true });
  await channel.assertExchange(inboxExchange, "fanout", { durable: true });
  await channel.assertQueue(deadLetters, { durable: true, arguments: quorum });
  await channel.bindQueue(deadLetters, deadExchange, "notifications");
  await channel.assertQueue(notifications, {
    durable: true, arguments: {
      ...quorum, "x-dead-letter-exchange": deadExchange, "x-dead-letter-routing-key": "notifications",
      "x-dead-letter-strategy": "at-least-once", "x-overflow": "reject-publish", "x-delivery-limit": 5,
    },
  });
  await channel.bindQueue(notifications, exchange, "#");
  await channel.assertQueue(retries, {
    durable: true, arguments: {
      ...quorum, "x-message-ttl": 10000, "x-dead-letter-exchange": "", "x-dead-letter-routing-key": notifications,
      "x-dead-letter-strategy": "at-least-once", "x-overflow": "reject-publish",
    },
  });
}

function brokerLoop(service: string, work: (channel: ConfirmChannel, signal: AbortSignal) => Promise<void>) {
  const url = configuredUrl("RABBITMQ_URL", ["amqp:", "amqps:"]);
  const stop = new AbortController();
  let closeConnection: (() => Promise<void>) | undefined;
  const running = (async () => {
    while (!stop.signal.aborted) {
      const channelClosed = new AbortController();
      try {
        const connection = await amqp.connect(url.toString(), { timeout: 3500 });
        closeConnection = () => connection.close();
        connection.on("error", () => channelClosed.abort());
        connection.on("close", () => channelClosed.abort());
        const channel = await connection.createConfirmChannel();
        channel.on("error", () => channelClosed.abort());
        channel.on("close", () => channelClosed.abort());
        await topology(channel);
        await work(channel, AbortSignal.any([stop.signal, channelClosed.signal]));
      } catch {
        if (!stop.signal.aborted) logJson({ level: "warn", service, event: "broker_reconnect" });
      } finally {
        await closeConnection?.().catch(() => {});
        closeConnection = undefined;
      }
      await delay(1000, undefined, { signal: stop.signal }).catch(() => {});
    }
  })();
  return async () => {
    stop.abort();
    await closeConnection?.().catch(() => {});
    await running;
  };
}

export function relay(service: string,
  publishBatch: (send: (event: DomainEvent) => Promise<void>) => Promise<void>) {
  return brokerLoop(service, async (channel, signal) => {
    while (!signal.aborted) {
      await publishBatch(async (event) => {
        channel.publish(exchange, event.type, Buffer.from(JSON.stringify(event)), {
          persistent: true, contentType: "application/json", messageId: event.id, correlationId: event.requestId,
        });
        await channel.waitForConfirms();
      });
      await delay(500, undefined, { signal }).catch(() => {});
    }
  });
}

const deliverySchema = z.object({ id: uuid, recipientUserId: uuid, revokedEventId: uuid.optional() });
export type NotificationDelivery = z.infer<typeof deliverySchema>;

export function consumeNotifications(service: string, handle: (event: DomainEvent) => Promise<NotificationDelivery | null>,
  broadcast: (delivery: NotificationDelivery) => void) {
  return brokerLoop(service, async (channel, signal) => {
    const live = await channel.assertQueue("", { exclusive: true, autoDelete: true });
    await channel.bindQueue(live.queue, inboxExchange, "");
    await channel.consume(live.queue, (message) => {
      if (!message) return;
      const delivery = deliverySchema.safeParse(parseEnvelope(message.content));
      if (delivery.success) broadcast(delivery.data);
    }, { noAck: true });
    await channel.prefetch(1);
    async function deliver(message: ConsumeMessage) {
      const event = domainSchema.safeParse(parseEnvelope(message.content));
      if (!event.success) {
        channel.nack(message, false, false);
        return;
      }
      try {
        const delivery = await handle(event.data);
        if (delivery) {
          channel.publish(inboxExchange, "", Buffer.from(JSON.stringify(delivery)), { contentType: "application/json" });
          await channel.waitForConfirms();
        }
        channel.ack(message);
      } catch {
        const attempt = Number(message.properties.headers?.["eventops-attempt"] ?? 0);
        if (attempt >= 3) {
          channel.nack(message, false, false);
          return;
        }
        channel.sendToQueue(retries, message.content, {
          ...message.properties, persistent: true, headers: { "eventops-attempt": attempt + 1 },
        });
        await channel.waitForConfirms();
        channel.ack(message);
      }
    }
    await channel.consume(notifications, (message) => {
      if (!message) return;
      void deliver(message).catch(() => { void channel.close().catch(() => {}); });
    });
    if (!signal.aborted) await new Promise<void>((resolve) => signal.addEventListener("abort", () => resolve(), { once: true }));
  });
}

function parseEnvelope(content: Buffer): unknown {
  try { return JSON.parse(content.toString()); }
  catch { return null; }
}
