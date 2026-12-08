// Preloaded into the BUILT server by test/telemetry.test.mjs with
// `NODE_OPTIONS=--import <this file>`, the way an operator would register a
// real OpenTelemetry SDK. It registers a minimal recording tracer and meter
// through this directory's own copy of `@opentelemetry/api`, a different
// module instance from the one esbuild inlined into server/index.js. The API
// keeps its registrations on a versioned global, so spans the server records
// reach these providers only if that sharing works: the property operators
// rely on.
//
// Each ended span and each recorded duration is appended to the file named by
// IWAC_TEST_OTEL_FILE as one JSON line. Synchronous writes, so nothing is lost
// when the test closes the server.
import { appendFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { metrics, trace, TraceFlags } from "@opentelemetry/api";

const file = process.env.IWAC_TEST_OTEL_FILE;
if (!file) throw new Error("otel-preload: IWAC_TEST_OTEL_FILE is not set");
const record = (entry) => appendFileSync(file, `${JSON.stringify(entry)}\n`);

function recordingSpan(name, options) {
  const attributes = { ...options?.attributes };
  let status;
  const context = { traceId: randomBytes(16).toString("hex"), spanId: randomBytes(8).toString("hex"), traceFlags: TraceFlags.SAMPLED };
  const span = {
    spanContext: () => context,
    setAttribute(key, value) {
      attributes[key] = value;
      return span;
    },
    setAttributes(values) {
      Object.assign(attributes, values);
      return span;
    },
    addEvent: () => span,
    addLink: () => span,
    addLinks: () => span,
    setStatus(value) {
      status = value;
      return span;
    },
    updateName(value) {
      name = value;
      return span;
    },
    end: () => record({ type: "span", name, kind: options?.kind, attributes, status }),
    isRecording: () => true,
    recordException: () => {},
  };
  return span;
}

trace.setGlobalTracerProvider({
  getTracer: (scope) => ({
    startSpan: (name, options) => recordingSpan(name, options),
    startActiveSpan: () => {
      throw new Error(`otel-preload: startActiveSpan is not implemented (scope ${scope})`);
    },
  }),
});

metrics.setGlobalMeterProvider({
  getMeter: () => ({
    createHistogram: (name) => ({ record: (value, attributes) => record({ type: "metric", name, value, attributes }) }),
  }),
});
