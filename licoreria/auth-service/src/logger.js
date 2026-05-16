// logger.js - Winston con correlación automática de traceId y spanId
'use strict';

const winston = require('winston');
const { trace, context } = require('@opentelemetry/api');

// Formato custom que inyecta traceId y spanId del span activo
const otelFormat = winston.format((info) => {
  const span = trace.getActiveSpan();
  if (span) {
    const ctx = span.spanContext();
    info.traceId = ctx.traceId;
    info.spanId = ctx.spanId;
    info.traceFlags = ctx.traceFlags;
  }
  info.service = 'auth-service';
  info.environment = process.env.NODE_ENV || 'development';
  return info;
});

const logger = winston.createLogger({
  level: process.env.LOG_LEVEL || 'info',
  format: winston.format.combine(
    otelFormat(),
    winston.format.timestamp({ format: 'YYYY-MM-DDTHH:mm:ss.SSSZ' }),
    winston.format.errors({ stack: true }),
    winston.format.json()  // JSON estructurado para que New Relic lo parsee
  ),
  defaultMeta: { service: 'auth-service' },
  transports: [
    new winston.transports.Console(),
  ],
});

module.exports = logger;
