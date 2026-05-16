-- init.sql - Schema y datos iniciales de la licorería
-- Se ejecuta automáticamente al iniciar el contenedor de PostgreSQL

-- Tabla de productos
CREATE TABLE IF NOT EXISTS productos (
    id          SERIAL PRIMARY KEY,
    nombre      VARCHAR(100) NOT NULL,
    categoria   VARCHAR(50)  NOT NULL DEFAULT 'Sin categoría',
    precio      NUMERIC(10,2) NOT NULL CHECK (precio >= 0),
    stock       INTEGER      NOT NULL DEFAULT 0 CHECK (stock >= 0),
    descripcion TEXT,
    created_at  TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
    updated_at  TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);

-- Tabla de historial de compras (incluye trace_id para correlación OTel)
CREATE TABLE IF NOT EXISTS compras (
    id              SERIAL PRIMARY KEY,
    producto_id     INTEGER NOT NULL REFERENCES productos(id),
    cantidad        INTEGER NOT NULL CHECK (cantidad > 0),
    precio_unitario NUMERIC(10,2) NOT NULL,
    total           NUMERIC(10,2) NOT NULL,
    usuario         VARCHAR(100) NOT NULL,
    trace_id        VARCHAR(64),   -- TraceId de OpenTelemetry para correlación
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Índices
CREATE INDEX IF NOT EXISTS idx_productos_categoria ON productos(categoria);
CREATE INDEX IF NOT EXISTS idx_compras_usuario ON compras(usuario);
CREATE INDEX IF NOT EXISTS idx_compras_trace_id ON compras(trace_id);
CREATE INDEX IF NOT EXISTS idx_compras_created_at ON compras(created_at DESC);

-- ─── Datos de ejemplo - Inventario inicial ─────────────────────────────────
INSERT INTO productos (nombre, categoria, precio, stock, descripcion) VALUES
  ('Aguardiente Antioqueño Azul 750ml',  'Aguardiente',  35000, 50, 'Aguardiente sin azúcar, el más popular de Colombia'),
  ('Aguardiente Cristal 750ml',           'Aguardiente',  32000, 40, 'Suave y tradicional de Caldas'),
  ('Ron Medellín Añejo 750ml',            'Ron',          45000, 30, 'Ron añejo colombiano de alta calidad'),
  ('Ron Viejo de Caldas 750ml',           'Ron',          38000, 35, 'El ron de los colombianos'),
  ('Cerveza Club Colombia Dorada 330ml',  'Cerveza',       4500, 120, 'Cerveza premium colombiana'),
  ('Cerveza Águila 330ml',                'Cerveza',       3500, 150, 'La cerveza de Colombia'),
  ('Cerveza Poker 330ml',                 'Cerveza',       3200, 100, 'Refrescante lager colombiana'),
  ('Whisky Old Parr 12 Años 750ml',       'Whisky',      180000, 15, 'Blended Scotch Whisky premium'),
  ('Whisky Johnnie Walker Red 750ml',     'Whisky',       95000, 20, 'El whisky más vendido del mundo'),
  ('Vodka Absolut 750ml',                 'Vodka',        75000, 18, 'Vodka sueco de calidad superior'),
  ('Tequila José Cuervo Gold 750ml',      'Tequila',      85000, 12, 'El tequila más famoso del mundo'),
  ('Vino Gato Cabernet Sauvignon 750ml',  'Vino',         28000, 25, 'Vino chileno afrutado y suave'),
  ('Vino Santa Helena 750ml',             'Vino',         22000, 30, 'Vino tinto de mesa, excelente relación calidad-precio'),
  ('Botella de Agua Cristal 600ml',       'No Alcohólico', 2500, 200, 'Para los conductores designados')
ON CONFLICT DO NOTHING;
