import {
  Counter,
  Gauge,
  Histogram,
  Registry,
  collectDefaultMetrics,
  type CounterConfiguration,
  type GaugeConfiguration,
  type HistogramConfiguration,
} from "@prometheus-io/client";
import { randomUUID } from "node:crypto";

type Route = string | string[] | RegExp;

export type MetricsRequest = {
  method: string;
  path: string;
  baseUrl: string;
  route?: { path?: Route };
  get?: (name: string) => string | undefined;
};

export type MetricsResponse = {
  statusCode: number;
  locals: Record<string, unknown>;
  on(event: "finish", listener: () => void): MetricsResponse;
  setHeader(name: string, value: string): void;
  end(body?: string): void;
};

type MetricsNext = () => void;

export type ServiceMetrics = {
  registry: Registry;
  httpRequestsTotal: Counter<string>;
  httpRequestDurationSeconds: Histogram<string>;
  httpRequestsInFlight: Gauge;
  businessOperationsTotal: Counter<string>;
  upstreamRequestsTotal: Counter<string>;
  upstreamRequestDurationSeconds: Histogram<string>;
};

const uuidSegment = /\/[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}(?=\/|$)/gi;

function metric<T extends CounterConfiguration<string> | GaugeConfiguration<string> | HistogramConfiguration<string>>(config: T): T {
  return config;
}

export function createMetrics(service: string): ServiceMetrics {
  const registry = new Registry();
  registry.setDefaultLabels({ service });
  collectDefaultMetrics({ register: registry, prefix: "eventops_" });

  const httpRequestsTotal = new Counter(metric({
    name: "eventops_http_requests_total",
    help: "Total number of HTTP requests handled by the service.",
    labelNames: ["method", "route", "status_code"],
    registers: [registry],
  }));
  const httpRequestDurationSeconds = new Histogram(metric({
    name: "eventops_http_request_duration_seconds",
    help: "HTTP request duration in seconds.",
    labelNames: ["method", "route", "status_code"],
    buckets: [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10],
    registers: [registry],
  }));
  const httpRequestsInFlight = new Gauge(metric({
    name: "eventops_http_requests_in_flight",
    help: "Current number of HTTP requests being handled.",
    labelNames: [],
    registers: [registry],
  }));
  const businessOperationsTotal = new Counter(metric({
    name: "eventops_business_operations_total",
    help: "Total number of completed business operations.",
    labelNames: ["operation", "outcome"],
    registers: [registry],
  }));
  const upstreamRequestsTotal = new Counter(metric({
    name: "eventops_upstream_requests_total",
    help: "Total number of service-to-service requests.",
    labelNames: ["upstream_service", "operation", "outcome"],
    registers: [registry],
  }));
  const upstreamRequestDurationSeconds = new Histogram(metric({
    name: "eventops_upstream_request_duration_seconds",
    help: "Service-to-service request duration in seconds.",
    labelNames: ["upstream_service", "operation"],
    buckets: [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10],
    registers: [registry],
  }));

  return {
    registry,
    httpRequestsTotal,
    httpRequestDurationSeconds,
    httpRequestsInFlight,
    businessOperationsTotal,
    upstreamRequestsTotal,
    upstreamRequestDurationSeconds,
  };
}

export function routeName(request: MetricsRequest): string {
  const route = request.route?.path;
  if (typeof route === "string") return `${request.baseUrl}${route}` || "/";
  if (Array.isArray(route)) return `${request.baseUrl}${route[0]}` || "/";
  return request.path.replace(uuidSegment, "/:id") || "/";
}

export function logJson(fields: Record<string, unknown>): void {
  console.log(JSON.stringify({ timestamp: new Date().toISOString(), ...fields }));
}

export function requestLoggingMiddleware(service: string) {
  return (request: MetricsRequest, response: MetricsResponse, next: MetricsNext): void => {
    const incoming = request.get?.("X-Request-ID");
    const requestId = incoming && /^[A-Za-z0-9_-]{1,100}$/.test(incoming) ? incoming : randomUUID();
    const startedAt = process.hrtime.bigint();
    response.locals.requestId = requestId;
    response.setHeader("X-Request-ID", requestId);
    response.on("finish", () => {
      const status = response.statusCode;
      logJson({
        level: status >= 500 ? "error" : status >= 400 ? "warn" : "info",
        service,
        requestId,
        method: request.method,
        route: routeName(request),
        path: request.path,
        status,
        durationMs: Math.round(Number(process.hrtime.bigint() - startedAt) / 10_000_000) / 100,
        errorCode: response.locals.errorCode,
        error: response.locals.errorMessage,
      });
    });
    next();
  };
}

export function metricsMiddleware(metrics: ServiceMetrics) {
  return (request: MetricsRequest, response: MetricsResponse, next: MetricsNext): void => {
    const startedAt = process.hrtime.bigint();
    metrics.httpRequestsInFlight.inc();
    response.on("finish", () => {
      const durationSeconds = Number(process.hrtime.bigint() - startedAt) / 1_000_000_000;
      const labels = {
        method: request.method,
        route: routeName(request),
        status_code: String(response.statusCode),
      };
      metrics.httpRequestsTotal.inc(labels);
      metrics.httpRequestDurationSeconds.observe(labels, durationSeconds);
      metrics.httpRequestsInFlight.dec();
    });
    next();
  };
}

export function metricsHandler(metrics: ServiceMetrics) {
  return async (_request: MetricsRequest, response: MetricsResponse): Promise<void> => {
    response.setHeader("Content-Type", metrics.registry.contentType);
    response.end(await metrics.registry.metrics());
  };
}

export function recordBusinessOperation(
  metrics: ServiceMetrics,
  operation: string,
  outcome: "success" | "failure",
): void {
  metrics.businessOperationsTotal.inc({ operation, outcome });
}

export function recordUpstreamRequest(
  metrics: ServiceMetrics,
  upstreamService: string,
  operation: string,
  outcome: "success" | "failure",
  durationSeconds: number,
): void {
  const labels = { upstream_service: upstreamService, operation };
  metrics.upstreamRequestsTotal.inc({ ...labels, outcome });
  metrics.upstreamRequestDurationSeconds.observe(labels, durationSeconds);
}
