import { W3CTraceContextPropagator } from '@opentelemetry/core';
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-http';
import { registerInstrumentations } from '@opentelemetry/instrumentation';
import { FetchInstrumentation } from '@opentelemetry/instrumentation-fetch';
import { resourceFromAttributes } from '@opentelemetry/resources';
import { BatchSpanProcessor } from '@opentelemetry/sdk-trace-base';
import { WebTracerProvider } from '@opentelemetry/sdk-trace-web';

/** Browser tracing, linked to backend traces through `traceparent` on same-origin API calls. */
export function startTracing(endpoint: string): void {
  const provider = new WebTracerProvider({
    resource: resourceFromAttributes({ 'service.name': 'medro-crm-web' }),
    spanProcessors: [new BatchSpanProcessor(new OTLPTraceExporter({ url: endpoint }))],
  });
  provider.register({ propagator: new W3CTraceContextPropagator() });
  registerInstrumentations({
    instrumentations: [
      new FetchInstrumentation({
        propagateTraceHeaderCorsUrls: [new RegExp(`^${window.location.origin}/api/`)],
        ignoreUrls: [/\/notifications\/stream/],
        applyCustomAttributesOnSpan: (span, _request, response) => {
          if (response instanceof Response) {
            const requestId = response.headers.get('x-request-id');
            if (requestId) span.setAttribute('http.request_id', requestId);
          }
        },
      }),
    ],
  });
}
