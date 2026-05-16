# 🍾 Licorería - Microservicios con OpenTelemetry + New Relic

Plataforma de licorería con dos microservicios instrumentados con OpenTelemetry,
exportando trazas, métricas y logs hacia New Relic (y Jaeger para debug local).

## Arquitectura

```
┌─────────────┐     POST /acceso        ┌─────────────────┐
│   Cliente   │ ──(nombre, edad)──────► │  auth-service   │  :3001
│  (Postman)  │                         │  Valida edad    │
└─────────────┘                         └────────┬────────┘
                                                 │ GET /inventario
                                                 │ (W3C TraceContext propagado)
                                                 ▼
                                        ┌─────────────────┐
                                        │inventory-service│  :3002
                                        │  CRUD + Compras │
                                        └────────┬────────┘
                                                 │ SQL
                                                 ▼
                                        ┌─────────────────┐
                                        │   PostgreSQL    │  :5432
                                        └─────────────────┘

Telemetría (trazas + métricas + logs)
      │              │
      ▼              ▼
┌──────────────────────────────┐
│    OTel Collector :4318      │  (cola asíncrona habilitada)
└──────────┬───────────────────┘
           │              │
           ▼              ▼
    ┌──────────┐   ┌──────────────┐
    │  Jaeger  │   │  New Relic   │
    │ :16686   │   │  (nube)      │
    └──────────┘   └──────────────┘
```

## Inicio rápido

### 1. Configura tu New Relic License Key

```bash
cp .env.example .env
# Edita .env y pega tu NEW_RELIC_LICENSE_KEY
```

**Cómo obtener la License Key de New Relic:**
1. Ve a https://one.newrelic.com
2. Account Settings → API Keys
3. Create a key → Tipo: **INGEST - LICENSE**
4. Copia la clave (empieza con letras, ~40 caracteres)

### 2. Levanta todo

```bash
docker compose up --build
```

Espera ~30 segundos a que todo inicie. Verifica:
- Auth service:      http://localhost:3001/health
- Inventory service: http://localhost:3002/health
- Jaeger UI:         http://localhost:16686
- OTel zPages:       http://localhost:55679/debug/tracez

---

## Endpoints

### Auth Service (`:3001`)

#### `POST /acceso` — Validar edad y entrar a la licorería

```bash
# ✅ Mayor de edad
curl -X POST http://localhost:3001/acceso \
  -H "Content-Type: application/json" \
  -d '{"nombre": "Carlos", "edad": 25}'

# ❌ Menor de edad (403)
curl -X POST http://localhost:3001/acceso \
  -H "Content-Type: application/json" \
  -d '{"nombre": "Pepito", "edad": 16}'
```

**Respuesta exitosa:**
```json
{
  "acceso": true,
  "mensaje": "¡Bienvenido Carlos! Eres mayor de edad. Aquí está el inventario.",
  "traceId": "4bf92f3577b34da6a3ce929d0e0e4736",
  "inventario": { "productos": [...] }
}
```

---

### Inventory Service (`:3002`)

> ⚠️ Todos los endpoints requieren el header `x-user-verified: true`.
> En producción este header lo pone auth-service. Para pruebas directas, agrégalo manualmente.

#### `GET /inventario` — Listar todos los productos

```bash
curl http://localhost:3002/inventario \
  -H "x-user-verified: true" \
  -H "x-user-name: Carlos"
```

#### `GET /inventario/:id` — Ver un producto

```bash
curl http://localhost:3002/inventario/1 \
  -H "x-user-verified: true" \
  -H "x-user-name: Carlos"
```

#### `POST /inventario` — Crear producto (admin)

```bash
curl -X POST http://localhost:3002/inventario \
  -H "Content-Type: application/json" \
  -H "x-user-verified: true" \
  -H "x-user-name: admin" \
  -d '{
    "nombre": "Aguardiente Nariño 750ml",
    "categoria": "Aguardiente",
    "precio": 33000,
    "stock": 40,
    "descripcion": "Suave aguardiente del sur"
  }'
```

#### `PUT /inventario/:id` — Actualizar producto

```bash
curl -X PUT http://localhost:3002/inventario/1 \
  -H "Content-Type: application/json" \
  -H "x-user-verified: true" \
  -H "x-user-name: admin" \
  -d '{"precio": 36000, "stock": 60}'
```

#### `DELETE /inventario/:id` — Eliminar producto

```bash
curl -X DELETE http://localhost:3002/inventario/14 \
  -H "x-user-verified: true" \
  -H "x-user-name: admin"
```

#### `POST /comprar` — Comprar un producto

```bash
curl -X POST http://localhost:3002/comprar \
  -H "Content-Type: application/json" \
  -H "x-user-verified: true" \
  -H "x-user-name: Carlos" \
  -d '{"productoId": 1, "cantidad": 2}'
```

#### `GET /compras` — Historial de compras

```bash
curl http://localhost:3002/compras \
  -H "x-user-verified: true" \
  -H "x-user-name: Carlos"
```

---

## OpenTelemetry: qué está instrumentado

### Instrumentación automática (via `@opentelemetry/auto-instrumentations-node`)
- Todas las rutas HTTP de Express (spans automáticos)
- Queries a PostgreSQL con duración y SQL (en inventory-service)
- Llamadas HTTP salientes con axios (en auth-service)

### Instrumentación manual (spans propios)
| Servicio | Span | Qué mide |
|---|---|---|
| auth-service | `auth.validar_acceso` | Flujo completo de validación |
| auth-service | `auth.verificar_mayoria_edad` | Lógica de edad |
| auth-service | `auth.call_inventory_service` | Llamada HTTP al otro servicio |
| inventory-service | `inventory.listar_productos` | Query SELECT |
| inventory-service | `inventory.obtener_producto` | Query SELECT por ID |
| inventory-service | `inventory.crear_producto` | Query INSERT |
| inventory-service | `inventory.actualizar_producto` | Query UPDATE |
| inventory-service | `inventory.eliminar_producto` | Query DELETE |
| inventory-service | `inventory.realizar_compra` | Transacción completa |
| inventory-service | `inventory.verificar_stock` | Sub-operación dentro de compra |
| inventory-service | `inventory.historial_compras` | Query JOIN |

### Propagación de contexto
Se usa **W3C TraceContext** (`traceparent` header). Cuando auth-service llama a inventory-service, el `traceId` es el mismo en ambos servicios → trazabilidad de punta a punta.

### Métricas custom
| Métrica | Tipo | Servicio |
|---|---|---|
| `auth.access_attempts` | Counter | auth-service |
| `auth.age_rejections` | Counter | auth-service |
| `auth.validation_duration_ms` | Histograma | auth-service |
| `auth.last_approved_age` | Gauge | auth-service |
| `inventory.requests_total` | Counter | inventory-service |
| `inventory.purchases_total` | Counter | inventory-service |
| `inventory.purchase_amount` | Histograma | inventory-service |
| `inventory.db_query_duration_ms` | Histograma | inventory-service |
| `inventory.units_sold_total` | Gauge | inventory-service |

### Logs correlacionados
Cada log emitido con Winston incluye:
```json
{
  "level": "info",
  "message": "Compra exitosa",
  "service": "inventory-service",
  "traceId": "4bf92f3577b34da6a3ce929d0e0e4736",
  "spanId": "00f067aa0ba902b7",
  "timestamp": "2025-01-15T10:30:00.000Z",
  "userName": "Carlos",
  "productoNombre": "Aguardiente Antioqueño",
  "total": 70000
}
```
El `traceId` y `spanId` permiten correlacionar logs con trazas en New Relic.

---

## New Relic: tableros sugeridos

Una vez que los datos lleguen, en New Relic crea estas consultas NRQL:

### Solicitudes por segundo (RPS)
```sql
SELECT rate(count(*), 1 second) FROM Span
WHERE service.name IN ('auth-service', 'inventory-service')
FACET service.name TIMESERIES
```

### Latencia p95
```sql
SELECT percentile(duration.ms, 95) FROM Span
WHERE service.name = 'inventory-service'
FACET name TIMESERIES
```

### Errores por endpoint
```sql
SELECT count(*) FROM Span
WHERE otel.status_code = 'ERROR'
FACET name, service.name
```

### Tiempo de queries a BD
```sql
SELECT average(duration.ms) FROM Span
WHERE db.system = 'postgresql'
FACET db.operation TIMESERIES
```

### Trazas completas (punta a punta)
En New Relic → Distributed Tracing → busca por `service.name = auth-service`
y expande el trace para ver auth-service → inventory-service → PostgreSQL.

### Métrica custom: unidades vendidas
```sql
SELECT latest(`inventory.units_sold_total`) FROM Metric
WHERE service.name = 'inventory-service' TIMESERIES
```

---

## Despliegue en Google Cloud Run

```bash
# 1. Build y push de imágenes
gcloud auth configure-docker
docker build -t gcr.io/TU_PROJECT/auth-service ./auth-service
docker build -t gcr.io/TU_PROJECT/inventory-service ./inventory-service
docker push gcr.io/TU_PROJECT/auth-service
docker push gcr.io/TU_PROJECT/inventory-service

# 2. Despliega auth-service en Cloud Run
gcloud run deploy auth-service \
  --image gcr.io/TU_PROJECT/auth-service \
  --region us-central1 \
  --set-env-vars OTEL_EXPORTER_OTLP_ENDPOINT=https://otlp.nr-data.net:4318 \
  --set-env-vars INVENTORY_SERVICE_URL=https://inventory-service-xxx.run.app \
  --allow-unauthenticated

# 3. En Cloud Run, el OTel Collector puede correr como un sidecar
#    O exportar directamente a New Relic endpoint (sin collector local)
#    cambiando el endpoint en instrumentation.js a:
#    https://otlp.nr-data.net:4318
#    con header: api-key: TU_LICENSE_KEY
```

### Nota sobre Cloud Run + OTel
En Cloud Run no hay red privada entre servicios por defecto. Opciones:
1. **Directo a New Relic**: cada servicio exporta directo a `otlp.nr-data.net:4318`
2. **Collector en Cloud Run**: despliega el collector como un servicio separado con URL pública
3. **VPC Connector**: usa Cloud VPC para red privada entre servicios

---

## Preguntas del ejercicio → Dónde encontrar la respuesta

| Pregunta | Herramienta | Cómo |
|---|---|---|
| ¿Dónde inició el request? | Jaeger / NR Distributed Tracing | Primer span del trace (auth-service) |
| ¿Cuál servicio tardó más? | NR Distributed Tracing | Ancho del span en el timeline |
| ¿Cuál span falló? | NR / Jaeger | Spans en rojo con `otel.status_code = ERROR` |
| ¿Qué operación generó latencia? | NR query percentile | NRQL con `percentile(duration.ms, 95)` |
| ¿Requests por segundo? | NR métricas | `rate(count(*), 1 second)` |
| ¿Percentil p95? | NR métricas | `percentile(duration.ms, 95)` |
| ¿Quién consume más memoria? | NR Infrastructure | `process.memory.usage` por servicio |
| ¿Cuál endpoint tiene más errores? | NR / Jaeger | `count(*) WHERE status = ERROR FACET name` |
