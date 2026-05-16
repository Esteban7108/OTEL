// server.js - Inventory Service: CRUD del inventario de la licorería
'use strict';

require('./instrumentation'); // OTel PRIMERO

const express = require('express');
const { trace, metrics, SpanStatusCode } = require('@opentelemetry/api');
const logger = require('./logger');
const pool = require('./db');

const app = express();
app.use(express.json());

const PORT = process.env.PORT || 3002;

// ─── Métricas Custom ───────────────────────────────────────────────────────────
const meter = metrics.getMeter('inventory-service', '1.0.0');

const inventoryRequests = meter.createCounter('inventory.requests_total', {
  description: 'Total de requests al inventario',
  unit: 'requests',
});

const purchaseCounter = meter.createCounter('inventory.purchases_total', {
  description: 'Total de compras realizadas',
  unit: 'purchases',
});

const purchaseAmount = meter.createHistogram('inventory.purchase_amount', {
  description: 'Monto en pesos de cada compra',
  unit: 'COP',
});

const dbQueryDuration = meter.createHistogram('inventory.db_query_duration_ms', {
  description: 'Duración de queries a la base de datos',
  unit: 'ms',
});

// Gauge de unidades vendidas (métrica custom)
let totalUnitsSold = 0;
const unitsSoldGauge = meter.createObservableGauge('inventory.units_sold_total', {
  description: 'Total de unidades vendidas desde el inicio',
});
unitsSoldGauge.addCallback((result) => result.observe(totalUnitsSold));

// ─── Tracer ────────────────────────────────────────────────────────────────────
const tracer = trace.getTracer('inventory-service', '1.0.0');

// ─── Middleware logging ────────────────────────────────────────────────────────
app.use((req, res, next) => {
  const start = Date.now();
  // Extrae info del usuario del header que envió auth-service
  const userName = req.headers['x-user-name'] || 'anon';
  const userAge = req.headers['x-user-age'] || 'unknown';
  const verified = req.headers['x-user-verified'] === 'true';

  res.on('finish', () => {
    logger.info('HTTP Request', {
      method: req.method,
      path: req.path,
      statusCode: res.statusCode,
      durationMs: Date.now() - start,
      userName,
      userAge,
      userVerified: verified,
    });
  });
  next();
});

// ─── Middleware de verificación de usuario ─────────────────────────────────────
const requireVerifiedUser = (req, res, next) => {
  if (req.headers['x-user-verified'] !== 'true') {
    logger.warn('Acceso directo sin verificación de auth-service', {
      ip: req.ip,
      path: req.path,
    });
    return res.status(401).json({
      mensaje: 'Acceso no autorizado. Debes pasar por el servicio de autenticación.',
    });
  }
  next();
};

// ─── Health check ─────────────────────────────────────────────────────────────
app.get('/health', async (req, res) => {
  try {
    await pool.query('SELECT 1');
    res.json({ status: 'ok', service: 'inventory-service', db: 'connected', timestamp: new Date().toISOString() });
  } catch (err) {
    res.status(503).json({ status: 'error', db: 'disconnected', error: err.message });
  }
});

// ─── GET /inventario - Listar todos los productos ─────────────────────────────
app.get('/inventario', requireVerifiedUser, async (req, res) => {
  return tracer.startActiveSpan('inventory.listar_productos', async (span) => {
    span.setAttribute('db.operation', 'SELECT');
    span.setAttribute('db.table', 'productos');
    span.setAttribute('user.name', req.headers['x-user-name'] || 'unknown');

    inventoryRequests.add(1, { operation: 'list' });

    const queryStart = Date.now();
    try {
      const result = await pool.query(
        'SELECT id, nombre, categoria, precio, stock, descripcion FROM productos ORDER BY categoria, nombre'
      );
      const queryMs = Date.now() - queryStart;

      dbQueryDuration.record(queryMs, { operation: 'SELECT', table: 'productos' });
      span.setAttribute('db.rows_returned', result.rows.length);
      span.setAttribute('db.query_duration_ms', queryMs);
      span.setStatus({ code: SpanStatusCode.OK });

      logger.info('Inventario consultado', {
        totalProductos: result.rows.length,
        queryMs,
        userName: req.headers['x-user-name'],
      });

      span.end();
      return res.json({
        productos: result.rows,
        total: result.rows.length,
        traceId: span.spanContext().traceId,
      });
    } catch (err) {
      const queryMs = Date.now() - queryStart;
      dbQueryDuration.record(queryMs, { operation: 'SELECT', table: 'productos', error: 'true' });

      span.recordException(err);
      span.setStatus({ code: SpanStatusCode.ERROR, message: err.message });
      span.setAttribute('error', true);
      span.end();

      logger.error('Error al listar inventario', { error: err.message });
      return res.status(500).json({ mensaje: 'Error al consultar inventario' });
    }
  });
});

// ─── GET /inventario/:id - Obtener un producto ────────────────────────────────
app.get('/inventario/:id', requireVerifiedUser, async (req, res) => {
  return tracer.startActiveSpan('inventory.obtener_producto', async (span) => {
    const { id } = req.params;
    span.setAttribute('db.operation', 'SELECT');
    span.setAttribute('db.table', 'productos');
    span.setAttribute('producto.id', parseInt(id, 10));

    inventoryRequests.add(1, { operation: 'get_one' });

    const queryStart = Date.now();
    try {
      const result = await pool.query(
        'SELECT * FROM productos WHERE id = $1',
        [id]
      );
      const queryMs = Date.now() - queryStart;
      dbQueryDuration.record(queryMs, { operation: 'SELECT', table: 'productos' });

      if (result.rows.length === 0) {
        span.setAttribute('producto.encontrado', false);
        span.setStatus({ code: SpanStatusCode.ERROR, message: 'Producto no encontrado' });
        span.end();

        logger.warn('Producto no encontrado', { id });
        return res.status(404).json({ mensaje: `Producto con id ${id} no encontrado` });
      }

      span.setAttribute('producto.encontrado', true);
      span.setAttribute('producto.nombre', result.rows[0].nombre);
      span.setStatus({ code: SpanStatusCode.OK });
      span.end();

      logger.info('Producto consultado', { id, nombre: result.rows[0].nombre });
      return res.json({ producto: result.rows[0], traceId: span.spanContext().traceId });
    } catch (err) {
      span.recordException(err);
      span.setStatus({ code: SpanStatusCode.ERROR, message: err.message });
      span.end();
      logger.error('Error al obtener producto', { id, error: err.message });
      return res.status(500).json({ mensaje: 'Error al consultar producto' });
    }
  });
});

// ─── POST /inventario - Agregar producto (Admin) ──────────────────────────────
app.post('/inventario', requireVerifiedUser, async (req, res) => {
  return tracer.startActiveSpan('inventory.crear_producto', async (span) => {
    const { nombre, categoria, precio, stock, descripcion } = req.body;

    span.setAttribute('db.operation', 'INSERT');
    span.setAttribute('db.table', 'productos');
    span.setAttribute('producto.nombre', nombre || '');
    span.setAttribute('producto.categoria', categoria || '');

    inventoryRequests.add(1, { operation: 'create' });

    if (!nombre || !precio || stock === undefined) {
      span.setStatus({ code: SpanStatusCode.ERROR, message: 'Campos requeridos faltantes' });
      span.setAttribute('error.type', 'VALIDATION_ERROR');
      span.end();
      logger.warn('Intento de crear producto con datos incompletos', { nombre, precio, stock });
      return res.status(400).json({ mensaje: 'nombre, precio y stock son requeridos' });
    }

    const queryStart = Date.now();
    try {
      const result = await pool.query(
        `INSERT INTO productos (nombre, categoria, precio, stock, descripcion)
         VALUES ($1, $2, $3, $4, $5)
         RETURNING *`,
        [nombre, categoria || 'Sin categoría', precio, stock, descripcion || '']
      );
      const queryMs = Date.now() - queryStart;
      dbQueryDuration.record(queryMs, { operation: 'INSERT', table: 'productos' });

      span.setAttribute('producto.id', result.rows[0].id);
      span.setStatus({ code: SpanStatusCode.OK });
      span.end();

      logger.info('Producto creado', {
        id: result.rows[0].id,
        nombre,
        precio,
        stock,
        queryMs,
      });

      return res.status(201).json({
        mensaje: 'Producto creado exitosamente',
        producto: result.rows[0],
        traceId: span.spanContext().traceId,
      });
    } catch (err) {
      span.recordException(err);
      span.setStatus({ code: SpanStatusCode.ERROR, message: err.message });
      span.end();
      logger.error('Error al crear producto', { error: err.message });
      return res.status(500).json({ mensaje: 'Error al crear producto' });
    }
  });
});

// ─── PUT /inventario/:id - Actualizar producto ────────────────────────────────
app.put('/inventario/:id', requireVerifiedUser, async (req, res) => {
  return tracer.startActiveSpan('inventory.actualizar_producto', async (span) => {
    const { id } = req.params;
    const { nombre, categoria, precio, stock, descripcion } = req.body;

    span.setAttribute('db.operation', 'UPDATE');
    span.setAttribute('db.table', 'productos');
    span.setAttribute('producto.id', parseInt(id, 10));

    inventoryRequests.add(1, { operation: 'update' });

    const queryStart = Date.now();
    try {
      const result = await pool.query(
        `UPDATE productos
         SET nombre = COALESCE($1, nombre),
             categoria = COALESCE($2, categoria),
             precio = COALESCE($3, precio),
             stock = COALESCE($4, stock),
             descripcion = COALESCE($5, descripcion),
             updated_at = NOW()
         WHERE id = $6
         RETURNING *`,
        [nombre, categoria, precio, stock, descripcion, id]
      );
      const queryMs = Date.now() - queryStart;
      dbQueryDuration.record(queryMs, { operation: 'UPDATE', table: 'productos' });

      if (result.rows.length === 0) {
        span.setStatus({ code: SpanStatusCode.ERROR, message: 'Producto no encontrado' });
        span.end();
        return res.status(404).json({ mensaje: `Producto ${id} no encontrado` });
      }

      span.setStatus({ code: SpanStatusCode.OK });
      span.end();

      logger.info('Producto actualizado', { id, cambios: req.body, queryMs });
      return res.json({
        mensaje: 'Producto actualizado',
        producto: result.rows[0],
        traceId: span.spanContext().traceId,
      });
    } catch (err) {
      span.recordException(err);
      span.setStatus({ code: SpanStatusCode.ERROR, message: err.message });
      span.end();
      logger.error('Error al actualizar producto', { id, error: err.message });
      return res.status(500).json({ mensaje: 'Error al actualizar producto' });
    }
  });
});

// ─── DELETE /inventario/:id - Eliminar producto ───────────────────────────────
app.delete('/inventario/:id', requireVerifiedUser, async (req, res) => {
  return tracer.startActiveSpan('inventory.eliminar_producto', async (span) => {
    const { id } = req.params;
    span.setAttribute('db.operation', 'DELETE');
    span.setAttribute('db.table', 'productos');
    span.setAttribute('producto.id', parseInt(id, 10));

    inventoryRequests.add(1, { operation: 'delete' });

    const queryStart = Date.now();
    try {
      const result = await pool.query(
        'DELETE FROM productos WHERE id = $1 RETURNING id, nombre',
        [id]
      );
      const queryMs = Date.now() - queryStart;
      dbQueryDuration.record(queryMs, { operation: 'DELETE', table: 'productos' });

      if (result.rows.length === 0) {
        span.setStatus({ code: SpanStatusCode.ERROR, message: 'Producto no encontrado' });
        span.end();
        return res.status(404).json({ mensaje: `Producto ${id} no encontrado` });
      }

      span.setAttribute('producto.nombre', result.rows[0].nombre);
      span.setStatus({ code: SpanStatusCode.OK });
      span.end();

      logger.info('Producto eliminado', { id, nombre: result.rows[0].nombre, queryMs });
      return res.json({
        mensaje: `Producto "${result.rows[0].nombre}" eliminado`,
        traceId: span.spanContext().traceId,
      });
    } catch (err) {
      span.recordException(err);
      span.setStatus({ code: SpanStatusCode.ERROR, message: err.message });
      span.end();
      logger.error('Error al eliminar producto', { id, error: err.message });
      return res.status(500).json({ mensaje: 'Error al eliminar producto' });
    }
  });
});

// ─── POST /comprar - Comprar un producto ──────────────────────────────────────
app.post('/comprar', requireVerifiedUser, async (req, res) => {
  return tracer.startActiveSpan('inventory.realizar_compra', async (span) => {
    const { productoId, cantidad } = req.body;
    const userName = req.headers['x-user-name'] || 'anon';

    span.setAttribute('db.operation', 'UPDATE');
    span.setAttribute('compra.producto_id', productoId);
    span.setAttribute('compra.cantidad', cantidad);
    span.setAttribute('user.name', userName);

    inventoryRequests.add(1, { operation: 'purchase' });

    if (!productoId || !cantidad || cantidad <= 0) {
      span.setStatus({ code: SpanStatusCode.ERROR, message: 'Datos de compra inválidos' });
      span.end();
      return res.status(400).json({ mensaje: 'productoId y cantidad (> 0) son requeridos' });
    }

    const client = await pool.connect();
    const queryStart = Date.now();
    try {
      await client.query('BEGIN');

      // Verificar stock disponible (span hijo)
      const stockCheck = await tracer.startActiveSpan('inventory.verificar_stock', async (stockSpan) => {
        stockSpan.setAttribute('producto.id', productoId);
        const r = await client.query('SELECT * FROM productos WHERE id = $1 FOR UPDATE', [productoId]);
        stockSpan.setAttribute('stock.disponible', r.rows[0]?.stock ?? 0);
        stockSpan.setStatus({ code: SpanStatusCode.OK });
        stockSpan.end();
        return r.rows[0];
      });

      if (!stockCheck) {
        await client.query('ROLLBACK');
        span.setStatus({ code: SpanStatusCode.ERROR, message: 'Producto no encontrado' });
        span.setAttribute('error.type', 'PRODUCT_NOT_FOUND');
        span.end();
        logger.warn('Intento de compra de producto inexistente', { productoId, userName });
        return res.status(404).json({ mensaje: 'Producto no encontrado' });
      }

      if (stockCheck.stock < cantidad) {
        await client.query('ROLLBACK');
        span.setStatus({ code: SpanStatusCode.ERROR, message: 'Stock insuficiente' });
        span.setAttribute('error.type', 'INSUFFICIENT_STOCK');
        span.setAttribute('stock.requerido', cantidad);
        span.setAttribute('stock.disponible', stockCheck.stock);
        span.end();

        logger.warn('Compra fallida por stock insuficiente', {
          productoId,
          stockDisponible: stockCheck.stock,
          cantidadSolicitada: cantidad,
          userName,
        });

        return res.status(409).json({
          mensaje: `Stock insuficiente. Disponible: ${stockCheck.stock}, solicitado: ${cantidad}`,
          traceId: span.spanContext().traceId,
        });
      }

      // Descontar stock
      const total = stockCheck.precio * cantidad;
      await client.query(
        'UPDATE productos SET stock = stock - $1, updated_at = NOW() WHERE id = $2',
        [cantidad, productoId]
      );

      // Registrar en historial de compras
      await client.query(
        `INSERT INTO compras (producto_id, cantidad, precio_unitario, total, usuario, trace_id)
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [productoId, cantidad, stockCheck.precio, total, userName, span.spanContext().traceId]
      );

      await client.query('COMMIT');

      const queryMs = Date.now() - queryStart;
      dbQueryDuration.record(queryMs, { operation: 'PURCHASE_TRANSACTION', table: 'productos' });

      // Métricas de negocio
      purchaseCounter.add(1, { categoria: stockCheck.categoria });
      purchaseAmount.record(total, { categoria: stockCheck.categoria });
      totalUnitsSold += cantidad;

      span.setAttribute('compra.total_cop', total);
      span.setAttribute('compra.producto_nombre', stockCheck.nombre);
      span.setStatus({ code: SpanStatusCode.OK });
      span.end();

      logger.info('Compra exitosa', {
        userName,
        productoId,
        productoNombre: stockCheck.nombre,
        cantidad,
        total,
        queryMs,
      });

      return res.json({
        mensaje: `¡Compra exitosa! ${cantidad}x ${stockCheck.nombre}`,
        total: `$${total.toLocaleString('es-CO')} COP`,
        traceId: span.spanContext().traceId,
      });
    } catch (err) {
      await client.query('ROLLBACK');
      const queryMs = Date.now() - queryStart;
      dbQueryDuration.record(queryMs, { operation: 'PURCHASE_TRANSACTION', error: 'true' });

      span.recordException(err);
      span.setStatus({ code: SpanStatusCode.ERROR, message: err.message });
      span.end();

      logger.error('Error en transacción de compra', { error: err.message, productoId, userName });
      return res.status(500).json({ mensaje: 'Error al procesar la compra' });
    } finally {
      client.release();
    }
  });
});

// ─── GET /compras - Historial de compras ──────────────────────────────────────
app.get('/compras', requireVerifiedUser, async (req, res) => {
  return tracer.startActiveSpan('inventory.historial_compras', async (span) => {
    span.setAttribute('db.operation', 'SELECT');
    span.setAttribute('db.table', 'compras');

    inventoryRequests.add(1, { operation: 'purchase_history' });

    try {
      const result = await pool.query(
        `SELECT c.id, p.nombre as producto, c.cantidad, c.precio_unitario, c.total,
                c.usuario, c.created_at, c.trace_id
         FROM compras c
         JOIN productos p ON c.producto_id = p.id
         ORDER BY c.created_at DESC
         LIMIT 50`
      );

      span.setAttribute('db.rows_returned', result.rows.length);
      span.setStatus({ code: SpanStatusCode.OK });
      span.end();

      logger.info('Historial de compras consultado', { total: result.rows.length });
      return res.json({
        compras: result.rows,
        total: result.rows.length,
        traceId: span.spanContext().traceId,
      });
    } catch (err) {
      span.recordException(err);
      span.setStatus({ code: SpanStatusCode.ERROR, message: err.message });
      span.end();
      logger.error('Error al consultar historial', { error: err.message });
      return res.status(500).json({ mensaje: 'Error al consultar historial' });
    }
  });
});

// ─── Error handler global ─────────────────────────────────────────────────────
app.use((err, req, res, next) => {
  logger.error('Error no manejado en inventory-service', { error: err.message, stack: err.stack });
  res.status(500).json({ mensaje: 'Error interno del servidor' });
});

app.listen(PORT, () => {
  logger.info(`Inventory Service escuchando en puerto ${PORT}`, { port: PORT });
});

module.exports = app;
