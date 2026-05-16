// server.js - Auth Service: Valida la edad del usuario para entrar a la licorería
'use strict';

require('./instrumentation'); // OTel DEBE cargarse primero

const express = require('express');
const axios = require('axios');
const { trace, metrics, SpanStatusCode, context, propagation } = require('@opentelemetry/api');
const logger = require('./logger');

const app = express();
app.use(express.json());

const PORT = process.env.PORT || 3001;
const INVENTORY_SERVICE_URL = process.env.INVENTORY_SERVICE_URL || 'http://inventory-service:3002';

// ─── Métricas Custom ───────────────────────────────────────────────────────────
const meter = metrics.getMeter('auth-service', '1.0.0');

// Contador de intentos de acceso
const accessAttempts = meter.createCounter('auth.access_attempts', {
  description: 'Total de intentos de acceso a la licorería',
  unit: 'requests',
});

// Contador de rechazos por edad
const ageRejections = meter.createCounter('auth.age_rejections', {
  description: 'Accesos denegados por ser menor de edad',
  unit: 'requests',
});

// Histograma de latencia de validación
const validationDuration = meter.createHistogram('auth.validation_duration_ms', {
  description: 'Duración de la validación de edad en milisegundos',
  unit: 'ms',
});

// Gauge de edad promedio (métrica custom)
const avgAgeGauge = meter.createObservableGauge('auth.last_approved_age', {
  description: 'Edad del último usuario aprobado',
  unit: 'years',
});
let lastApprovedAge = 0;
avgAgeGauge.addCallback((result) => result.observe(lastApprovedAge));

// ─── Tracer ────────────────────────────────────────────────────────────────────
const tracer = trace.getTracer('auth-service', '1.0.0');

// ─── Middleware de logging de requests ────────────────────────────────────────
app.use((req, res, next) => {
  const start = Date.now();
  res.on('finish', () => {
    const duration = Date.now() - start;
    logger.info('HTTP Request', {
      method: req.method,
      path: req.path,
      statusCode: res.statusCode,
      durationMs: duration,
      userAgent: req.get('User-Agent'),
      ip: req.ip,
    });
  });
  next();
});

// ─── Health check ─────────────────────────────────────────────────────────────
app.get('/health', (req, res) => {
  res.json({ status: 'ok', service: 'auth-service', timestamp: new Date().toISOString() });
});

// ─── POST /acceso - Endpoint principal: validación de edad ────────────────────
app.post('/acceso', async (req, res) => {
  const startTime = Date.now();

  // Span manual para la validación completa
  return tracer.startActiveSpan('auth.validar_acceso', async (parentSpan) => {
    const { nombre, edad } = req.body;

    // Atributos del span para trazabilidad completa
    parentSpan.setAttribute('user.name', nombre || 'desconocido');
    parentSpan.setAttribute('user.age', edad ?? -1);
    parentSpan.setAttribute('http.route', '/acceso');
    parentSpan.setAttribute('licoreria.operation', 'validacion_edad');

    accessAttempts.add(1, { endpoint: '/acceso' });

    logger.info('Intento de acceso recibido', { nombre, edad });

    // ── Validación de campos ───────────────────────────────────────────────
    if (!nombre || edad === undefined || edad === null) {
      const duration = Date.now() - startTime;
      validationDuration.record(duration, { result: 'error_validacion' });

      parentSpan.setStatus({ code: SpanStatusCode.ERROR, message: 'Campos requeridos faltantes' });
      parentSpan.setAttribute('error', true);
      parentSpan.setAttribute('error.type', 'MISSING_FIELDS');
      parentSpan.end();

      logger.warn('Acceso rechazado - campos faltantes', { nombre, edad });
      return res.status(400).json({
        acceso: false,
        mensaje: 'Se requieren nombre y edad',
        traceId: parentSpan.spanContext().traceId,
      });
    }

    const edadNum = parseInt(edad, 10);

    // ── Validación de edad con span hijo ──────────────────────────────────
    const esAdulto = await tracer.startActiveSpan('auth.verificar_mayoria_edad', async (ageSpan) => {
      ageSpan.setAttribute('user.age', edadNum);
      ageSpan.setAttribute('user.name', nombre);
      ageSpan.setAttribute('validation.threshold', 18);

      // Simula pequeña latencia de lógica de negocio
      await new Promise(r => setTimeout(r, 5));

      const adulto = edadNum >= 18;
      ageSpan.setAttribute('validation.result', adulto ? 'approved' : 'rejected');
      ageSpan.setStatus({ code: adulto ? SpanStatusCode.OK : SpanStatusCode.ERROR });
      ageSpan.end();
      return adulto;
    });

    const duration = Date.now() - startTime;
    validationDuration.record(duration, { result: esAdulto ? 'aprobado' : 'rechazado' });

    // ── Menor de edad: acceso denegado ─────────────────────────────────────
    if (!esAdulto) {
      ageRejections.add(1, { reason: 'menor_de_edad' });
      parentSpan.setStatus({ code: SpanStatusCode.ERROR, message: 'Menor de edad' });
      parentSpan.setAttribute('auth.result', 'DENIED');
      parentSpan.setAttribute('auth.deny_reason', 'menor_de_edad');
      parentSpan.end();

      logger.warn('Acceso DENEGADO - menor de edad', {
        nombre,
        edad: edadNum,
        motivo: 'menor_de_edad',
      });

      return res.status(403).json({
        acceso: false,
        mensaje: `Lo sentimos ${nombre}, debes ser mayor de 18 años para ingresar.`,
        traceId: parentSpan.spanContext().traceId,
      });
    }

    // ── Mayor de edad: propagar contexto al inventory-service ─────────────
    lastApprovedAge = edadNum;
    parentSpan.setAttribute('auth.result', 'APPROVED');

    logger.info('Acceso APROBADO - propagando al inventory-service', { nombre, edad: edadNum });

    // Propagación de contexto W3C TraceContext al siguiente servicio
    const headersWithContext = {};
    propagation.inject(context.active(), headersWithContext);

    let inventoryResponse;
    try {
      inventoryResponse = await tracer.startActiveSpan('auth.call_inventory_service', async (callSpan) => {
        callSpan.setAttribute('http.url', `${INVENTORY_SERVICE_URL}/inventario`);
        callSpan.setAttribute('http.method', 'GET');
        callSpan.setAttribute('peer.service', 'inventory-service');

        const response = await axios.get(`${INVENTORY_SERVICE_URL}/inventario`, {
          headers: {
            ...headersWithContext,
            'x-user-name': nombre,
            'x-user-age': edadNum,
            'x-user-verified': 'true',
          },
          timeout: 5000,
        });

        callSpan.setAttribute('http.status_code', response.status);
        callSpan.setStatus({ code: SpanStatusCode.OK });
        callSpan.end();
        return response.data;
      });
    } catch (err) {
      parentSpan.recordException(err);
      parentSpan.setStatus({ code: SpanStatusCode.ERROR, message: err.message });
      parentSpan.end();

      logger.error('Error al llamar al inventory-service', {
        error: err.message,
        url: `${INVENTORY_SERVICE_URL}/inventario`,
      });

      return res.status(502).json({
        acceso: false,
        mensaje: 'Error interno al consultar inventario',
        traceId: parentSpan.spanContext().traceId,
      });
    }

    parentSpan.end();

    logger.info('Flujo completo exitoso', {
      nombre,
      edad: edadNum,
      durationMs: duration,
    });

    return res.json({
      acceso: true,
      mensaje: `¡Bienvenido ${nombre}! Eres mayor de edad. Aquí está el inventario.`,
      traceId: parentSpan.spanContext().traceId,
      inventario: inventoryResponse,
    });
  });
});

// ─── Manejo global de errores ─────────────────────────────────────────────────
app.use((err, req, res, next) => {
  logger.error('Error no manejado', { error: err.message, stack: err.stack });
  res.status(500).json({ mensaje: 'Error interno del servidor' });
});

app.listen(PORT, () => {
  logger.info(`Auth Service escuchando en puerto ${PORT}`, { port: PORT });
});

module.exports = app;
