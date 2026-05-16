// db.js - Pool de conexiones a PostgreSQL
'use strict';

const { Pool } = require('pg');
const logger = require('./logger');

const pool = new Pool({
  host: process.env.DB_HOST || 'postgres',
  port: parseInt(process.env.DB_PORT || '5432', 10),
  database: process.env.DB_NAME || 'licoreria',
  user: process.env.DB_USER || 'licoreria_user',
  password: process.env.DB_PASSWORD || 'licoreria_pass',
  max: 10,                  // Máximo de conexiones en el pool
  idleTimeoutMillis: 30000,
  connectionTimeoutMillis: 5000,
});

pool.on('connect', () => {
  logger.info('Nueva conexión al pool de PostgreSQL establecida');
});

pool.on('error', (err) => {
  logger.error('Error inesperado en cliente idle del pool', { error: err.message });
});

module.exports = pool;
