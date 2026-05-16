// logger.js - Winston con correlación de trazas OTel
'use strict';

const winston = require('winston');
const { trace } = require('@opentelemetry/api');

const otelFormat = winston.format((info) => {
  const span = trace.getActiveSpan();
  if (span) {
    const ctx = span.spanContext();
    info.traceId = ctx.traceId;
    info.spanId = ctx.spanId;
    info.traceFlags = ctx.traceFlags;
  }
  info.service = 'inventory-service';
  info.environment = process.env.NODE_ENV || 'development';
  return info;
});

const logger = winston.createLogger({
  level: process.env.LOG_LEVEL || 'info',
  format: winston.format.combine(
    otelFormat(),
    winston.format.timestamp({ format: 'YYYY-MM-DDTHH:mm:ss.SSSZ' }),
    winston.format.errors({ stack: true }),
    winston.format.json()
  ),
  defaultMeta: { service: 'inventory-service' },
  transports: [
    new winston.transports.Console(),
  ],
});

module.exports = logger;
