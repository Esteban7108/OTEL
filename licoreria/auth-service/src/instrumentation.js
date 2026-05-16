// instrumentation.js - Debe ser el PRIMER archivo en cargar (--require)
'use strict';

const { NodeSDK } = require('@opentelemetry/sdk-node');
const { OTLPTraceExporter } = require('@opentelemetry/exporter-trace-otlp-proto');
const { OTLPMetricExporter } = require('@opentelemetry/exporter-metrics-otlp-proto');
const { PeriodicExportingMetricReader } = require('@opentelemetry/sdk-metrics');
const { getNodeAutoInstrumentations } = require('@opentelemetry/auto-instrumentations-node');
const { Resource } = require('@opentelemetry/resources');
const { SEMRESATTRS_SERVICE_NAME, SEMRESATTRS_SERVICE_VERSION, SEMRESATTRS_DEPLOYMENT_ENVIRONMENT } = require('@opentelemetry/semantic-conventions');

const OTEL_EXPORTER_ENDPOINT = process.env.OTEL_EXPORTER_OTLP_ENDPOINT || 'http://otel-collector:4318';
const SERVICE_NAME = 'auth-service';
const SERVICE_VERSION = '1.0.0';
const ENVIRONMENT = process.env.NODE_ENV || 'development';

const resource = new Resource({
  [SEMRESATTRS_SERVICE_NAME]: SERVICE_NAME,
  [SEMRESATTRS_SERVICE_VERSION]: SERVICE_VERSION,
  [SEMRESATTRS_DEPLOYMENT_ENVIRONMENT]: ENVIRONMENT,
  'service.namespace': 'licoreria',
  'cloud.provider': 'gcp',
  'cloud.platform': 'gcp_cloud_run',
});

const traceExporter = new OTLPTraceExporter({
  url: `${OTEL_EXPORTER_ENDPOINT}/v1/traces`,
  headers: {},
});

const metricExporter = new OTLPMetricExporter({
  url: `${OTEL_EXPORTER_ENDPOINT}/v1/metrics`,
  headers: {},
});

const sdk = new NodeSDK({
  resource,
  traceExporter,
  metricReader: new PeriodicExportingMetricReader({
    exporter: metricExporter,
    exportIntervalMillis: 10000, // Exporta métricas cada 10s
  }),
  instrumentations: [
    getNodeAutoInstrumentations({
      // Instrumentación automática de Express, HTTP, y más
      '@opentelemetry/instrumentation-express': { enabled: true },
      '@opentelemetry/instrumentation-http': { enabled: true },
      '@opentelemetry/instrumentation-fs': { enabled: false }, // Reduce ruido
    }),
  ],
});

sdk.start();
console.log(`[OTEL] SDK iniciado para ${SERVICE_NAME} → ${OTEL_EXPORTER_ENDPOINT}`);

// Graceful shutdown
process.on('SIGTERM', () => {
  sdk.shutdown()
    .then(() => console.log('[OTEL] SDK apagado correctamente'))
    .catch((err) => console.error('[OTEL] Error al apagar SDK', err))
    .finally(() => process.exit(0));
});
