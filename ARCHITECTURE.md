# Architecture — PharmaFlow Bolivia (farmaSNT)

> Fuente de verdad para la estructura del proyecto y el mapeo frontend ↔ backend.  
> Última actualización: 02 Oct 2026

---

## 1. Stack tecnológico

| Capa       | Tecnología                              |
|------------|-----------------------------------------|
| Backend    | Node.js + TypeScript (ESM), Fastify     |
| DB         | PostgreSQL (single DB, row-level `tenantId`) |
| ORM        | Prisma (schema en `backend/prisma/schema.prisma`) |
| Frontend   | React + Vite + TypeScript               |
| Styles     | Tailwind CSS v3 + CSS variables de branding |
| Fetching   | TanStack Query + Axios (`frontend/src/lib/api.ts`) |
| Realtime   | Socket.io (salas `tenant:<tenantId>`)   |
| Auth       | JWT (access token) + refresh token opaco hasheado |
| Auditoría  | `AuditEvent` append-only (GxP-friendly) |
| Storage    | S3-compatible (presigned URLs)          |
| Geo | `GeoService` (`backend/src/application/geo/geoService.ts`): Nominatim + datos estáticos de Bolivia (departamentos, ciudades, acrónimos de ciudad). Métodos: `resolveCityAcronym(city)`, `generateCustomerCode(city)` (patrón `C***LPZ`). |
| Deploy     | Docker + `deploy.sh`                    |
| Base URL   | `http://127.0.0.1:6000` (dev)           |

---

## 2. Estructura de directorios

### 2.1 Backend (`backend/`)

```
backend/
├── prisma/
│   ├── schema.prisma          # Modelo de datos + enums
│   ├── seed.ts                # Seed idempotente (admin@demo.local)
│   └── migrations/
│       └── 20260803143835_add_kardex_and_movement_request_to_location/
│           └── migration.sql
├── src/
│   ├── application/
│   │   ├── security/
│   │   │   ├── rbac.ts        # Guards: requireAuth, requirePermission, requireModuleEnabled
│   │   │   ├── permissions.ts # Enum de códigos de permiso
│   │   │   ├── branch.ts      # ScopeBranch helpers: branchDepartmentsOf, branchWarehouseIdOf
│   │   │   └── ensureSystemRoles.ts
│   │   ├── audit/
│   │   │   └── auditService.ts# Append-only AuditEvent
│   │   ├── stock/
│   │   │   └── stockMovementService.ts  # Transaccional: IN/OUT/TRANSFER/ADJUSTMENT
│   │   ├── geo/
│   │   │   ├── geoService.ts  # GeoService (Nominatim + static Bolivia data)
│   │   │   └── types.ts       # Country, AdminLevel1, City, Address types
│   │   └── shared/
│   │       ├── sequence.ts    # TenantSequence (MSYYYY-N, SOLYY####, COT-YYYY####)
│   │       └── productUnits.ts# formatPresentationLabel
│   ├── adapters/http/
│   │   ├── routes/
│   │   │   ├── auth.ts
│   │   │   ├── catalog.ts     # GET /api/v1/catalog/search
│   │   │   ├── products.ts    # CRUD productos, batches, presentaciones, recipe, kardex
│   │   │   ├── warehouses.ts  # CRUD warehouses/locations + served-departments
│   │   │   ├── stock.ts       # Movimientos, balances, movimientos-requests, returns, repack
│   │   │   ├── geo.ts         # Georef API: countries, admin-level1, cities, reverse, resolve-department
│   │   │   ├── customers.ts   # CRUD customers
│   │   │   ├── salesOrders.ts # Quotes, Orders, Deliveries, reservas, pagos
│   │   │   ├── salesQuotes.ts # Cotizaciones + sub-warehouses + available-batches
│   │   │   ├── salesPayments.ts  # Pagos (proof-upload, lista, pay)
│   │   │   ├── reportsShared.ts # Esquemas, tipos y helpers compartidos de reportes
│   │   │   ├── salesReports.ts  # Reportes read-only: ventas + email
│   │   │   ├── stockReports.ts  # Reportes read-only: stock + email
│   │   │   ├── reportSchedules.ts  # CRUD de envíos programados (SALES + STOCK)
│   │   │   ├── admin.ts       # RBAC: usuarios, roles, permisos
│   │   │   ├── audit.ts       # Read-side de auditoría
│   │   │   ├── notifications.ts
│   │   │   ├── dashboards.ts
│   │   │   ├── platform.ts    # Provisioning de tenants
│   │   │   ├── tenant.ts      # Branding + suscripción
│   │   │   ├── laboratory.ts  # Módulo LABORATORY
│   │   │   ├── contact.ts
│   │   │   └── wellKnown.ts
│   │   └── server.ts          # Registro de rutas + Socket.io
│   ├── db/
│   │   └── prisma.ts          # Cliente Prisma singleton
│   └── shared/
│       ├── env.ts             # Validación de env vars
│       └── geo.ts             # cityToDepartment, isValidDepartment (delegates to GeoService)
├── package.json
└── .env.example
```

### 2.2 Frontend (`frontend/`)

```
frontend/src/
├── App.tsx                    # Router + providers
├── main.tsx                   # Render + ThemeProvider
├── lib/
│   ├── api.ts                 # Instancia Axios + apiFetch helper
│   ├── socket.ts              # Conexión Socket.io
│   ├── exportPdf.ts           # Exportaciones PDF (jsPDF + html2canvas)
│   ├── exportXlsx.ts          # Exportaciones Excel
│   ├── pdfFonts.ts            # Font registration (DejaVu Sans) para jsPDF
│   │                            # — `PDF_FONT_FAMILY`, `registerPdfFonts(pdf)`
│   ├── numberFormat.ts        # Formateo numérico con thousandSeparator
│   ├── productName.ts         # Formateo presentaciones/cantidades
│   ├── productSorting.ts      # Orden alfabético por nombre
│   ├── catalogPdf.tsx         # Exportación PDF del catálogo comercial (brochure resumido/extendido, jsPDF)
│   ├── geo.ts                 # Frontend geo utilities
│   └── geoService.ts          # Frontend wrapper for GeoService API calls
├── hooks/
│   ├── usePermissions.ts      # usePermissions() → /api/v1/auth/me
│   ├── useNavigation.ts       # Navegación filtrada por permisos
│   ├── useAuth.ts             # AuthProvider context
│   └── useTenant.ts           # TenantProvider context
├── providers/
│   ├── AuthProvider.tsx       # JWT management
│   ├── TenantProvider.tsx     # Tenant + switch-tenant
│   └── ThemeProvider.tsx      # Dark/light mode
├── components/
│   ├── common/                # Reutilizables: MainLayout, PageContainer, Button, Modal, etc.
│   ├── geo/                   # Georef components: CountrySelector, AdminLevel1Selector, CitySelector (supports city/town/village/municipality/province), MapSelector
│   ├── reports/               # Componentes de reportes (KPICard, ReportSection, docs, ReportSchedulesManager, utils)
│   ├── ui/                    # Componentes base (Input, Select, Table)
│   └── index.ts               # Barrel exports
├── pages/
│   ├── auth/                  # Login, password-reset
│   ├── admin/                 # Usuarios, roles, permisos, branding
│   ├── platform/              # Tenants (provisioning)
│   ├── catalog/               # ProductsPage, ProductDetailPage, CommercialCatalogPage, SellerCatalogPage
│   ├── stock/                 # InventoryPage, MovementsPage, MovementRequestsPage, ReturnsPage, etc.
│   ├── sales/                 # QuotesPage, OrdersPage, DeliveriesPage, PaymentsPage
│   ├── reports/               # SalesReportsPage, StockReportsPage
│   ├── laboratory/            # Módulo LABORATORY (producción, insumos, etc.)
│   └── DashboardPage.tsx      # Dashboard con widget de suscripción
└── routes/                    # Definición de rutas (si existe separado)
```

---

## 3. Mapeo frontend ↔ backend

### 3.1 Auth & Multi-tenant

| Frontend (archivo:función/hook) | Backend endpoint | Notas |
|---|---|---|
| `hooks/usePermissions.ts:usePermissions()` | `GET /api/v1/auth/me` | Cache 5 min; expone `permissionCodes`, `isPlatformAdmin`, `isTenantAdmin` |
| `App.legacy.tsx` / providers | `POST /api/v1/auth/login` | Resuelve tenant por `Host` |
| `App.legacy.tsx` | `POST /api/v1/auth/refresh` | Refresh token rotation |
| `providers/TenantProvider.tsx` | `POST /api/v1/auth/switch-tenant` | Cambio de empresa activa |
| `components/Layout` / navbar | `GET /api/v1/public/tenant/branding` | Branding pre-login (sin JWT) |
| `providers/TenantProvider.tsx` | `GET /api/v1/tenant/branding` + `PATCH` | Branding con JWT |
| `pages/platform/TenantsPage.tsx` | `GET /api/v1/platform/tenants` + `POST` | Provisioning (platform admin) |
| `pages/admin/*` (Tenant Admin) | `GET /api/v1/admin/users`, `POST`, `PATCH`, `PUT /roles`, etc. | Gestión multi-rol |
| `pages/admin/*` (Branch Admin) | `GET /api/v1/admin/users` (filtrado por warehouse), `POST /users` (solo BRANCH_SELLER) | Gestión de vendedores de sucursal |

### 3.2 Catálogo & Productos

| Frontend | Backend | Archivo backend |
|---|---|---|
| `pages/catalog/ProductsPage.tsx` | `GET /api/v1/products` | `routes/products.ts:521` |
| `pages/catalog/ProductsPage.tsx` (crear) | `POST /api/v1/products` | `routes/products.ts:395` |
| `pages/catalog/ProductDetailPage.tsx` | `GET /api/v1/products/:id` | `routes/products.ts:767` |
| `pages/catalog/ProductDetailPage.tsx` (editar) | `PATCH /api/v1/products/:id` | `routes/products.ts:1010` |
| `pages/catalog/ProductDetailPage.tsx` (foto) | `POST /api/v1/products/:id/photo-upload` | `routes/products.ts:1097` |
| `components/CatalogSearch` | `GET /api/v1/catalog/search` | `routes/catalog.ts:21` |
| `pages/catalog/ProductDetailPage.tsx` (presentaciones) | `GET /api/v1/products/:productId/presentations` | `routes/products.ts:604` |
| | `POST /api/v1/products/:productId/presentations` | `routes/products.ts:635` |
| | `PATCH /api/v1/products/presentations/:id` | `routes/products.ts:686` |
| | `DELETE /api/v1/products/presentations/:id` | `routes/products.ts:743` |
| `pages/catalog/ProductDetailPage.tsx` (receta) | `GET /api/v1/products/:id/recipe` | `routes/products.ts:787` |
| | `PUT /api/v1/products/:id/recipe` | `routes/products.ts:831` |
| | `DELETE /api/v1/products/:id/recipe` | `routes/products.ts:977` |
| `pages/catalog/ProductDetailPage.tsx` (lotes) | `GET /api/v1/products/:id/batches` | `routes/products.ts:1149` |
| | `POST /api/v1/products/:id/batches` | `routes/products.ts:1589` |
| `pages/catalog/CommercialCatalogPage.tsx` (exportar PDF) | `GET /api/v1/products` (todos los activos, `includePresentations=true`) + `GET /api/v1/products/:id` (descripción, solo extendido) | `lib/catalogPdf.tsx:exportCommercialCatalogPdf` | Brochure PDF con jsPDF (sin html2canvas): resumido (3 col, foto+presentaciones+precio) y extendido (2 col, + descripción). Fondo gris, marco decorativo, logo sin redondear, sin "Powered by". Nombre centrado 11pt; descripción hasta 5 líneas con `...`; presentaciones con precio al lado; sin línea "P. unitario". |
| `hooks/useNavigation.ts` | — | — | `🛒 Comercial` visible para **todos** los roles con `catalog:read` (antes solo `isTenantAdmin`/`catalog:write`). |
| `pages/stock/MovementsPage.tsx` (lotes) | `GET /api/v1/products/:productId/batches/:batchId/movements` | `routes/products.ts:1305` |
| | `PATCH /api/v1/products/:productId/batches/:batchId/status` | `routes/products.ts:1758` |
| | `PATCH /api/v1/products/:productId/batches/:batchId` | `routes/products.ts:1807` |
| | `DELETE /api/v1/products/:productId/batches/:batchId` | `routes/products.ts:1901` |

### 3.3 Stock & Almacenes

| Frontend | Backend | Archivo backend |
|---|---|---|
| `pages/stock/InventoryPage.tsx` (stock) | `GET /api/v1/warehouses` | `routes/warehouses.ts:54` |
| `pages/stock/InventoryPage.tsx` (ver stock) | `GET /api/v1/reports/stock/balances-expanded` | `routes/reports.ts:1435` |
| `pages/stock/InventoryPage.tsx` (kardex — vista "Por Sucursal") | `GET /api/v1/products/:id/kardex` | `routes/products.ts:1391` | Filtra movimientos por `warehouseId`; muestra origen/destino como `WAREHOUSE:Location`; incluye `fromWarehouseCode`/`toWarehouseCode`; para ventas (`OUT+SALES_ORDER`) el destino muestra `NRO_ORDEN: NombreCliente`; saldo acumulado filtrado por `affectsWarehouse`. |
| `pages/stock/InventoryPage.tsx` (ediciones — vista "Por Sucursal") | `PATCH /api/v1/products/:productId/batches/:batchId/status`, `POST /api/v1/stock/movements` | `routes/products.ts:1758`, `routes/stock.ts:2506` | Ambas vistas ("Por Producto" y "Por Sucursal") aplican `canEditWarehouse(warehouseId)`: solo edita ubicación (TRANSFER) y estado de lote en el almacén propio del usuario con scope de sucursal (`scope:branch`); los demás almacenes quedan en solo lectura. |
| `pages/stock/InventoryPage.tsx` (kardex export) | `GET /api/v1/products/:id/kardex` | `routes/products.ts:1391` (datos para exportToXlsx) | Exporta origen/destino con formato `WAREHOUSE:Location`, filtrando solo movimientos `affectsWarehouse`. |
| `pages/stock/CompletedMovementsPage.tsx` (historial) | `GET /api/v1/stock/completed-movements` | `routes/stock.ts:4232` | Columna "Origen → Destino" muestra `WAREHOUSE:Location` (sin prefijo `SUC-`). El `receiptStatus` se recalcula verificando que `fromLocation.warehouseId !== toLocation.warehouseId`; transferencias entre ubicaciones del mismo warehouse se marcan `RECEIVED` (no `PENDING`). Orden descendente por `completedAt`. |
| `components/MovementHistoryTab.tsx` (historial) | `GET /api/v1/stock/completed-movements` | `routes/stock.ts:4232` | Columna "Origen → Destino" muestra `WAREHOUSE:Location` con `SUC-` removido. Orden descendente por `completedAt`. |
| `pages/stock/MovementsPage.tsx` | `POST /api/v1/stock/movements` | `routes/stock.ts:2506` | | Lista de solicitudes y modal "Detalle de solicitud" muestran destino como `Warehouse:Location` (sin `SUC-`)
| | `GET /api/v1/warehouses/:id/locations` | `routes/warehouses.ts:200` |
| `pages/stock/MovementRequestsPage.tsx` | `GET /api/v1/stock/movement-requests` | `routes/stock.ts:792` |
| | | | | Rol `BRANCH_PROVIDER` (12 Ago 2026): almacenes `PROVIDER` ven/atenden TODAS las solicitudes sin filtro de ciudad (`branchCityOf` devuelve null para `warehouseType=PROVIDER`).\n| | | | | Rol `PROVIDER_STAFF` (09 Dic 2026, "Encargado de Proveedor"): `scope:branch` + almacén `PROVIDER` obligatorio; permisos `catalog:read/write, stock:read/manage/move/deliver, report:stock:read`; inventario/lotes restringidos a su almacén; atiende solicitudes/movimientos con origen en ese almacén (protocolo sin cambios).
| | `POST /api/v1/stock/movement-requests` | `routes/stock.ts:1117` |
| | `PUT /api/v1/stock/movement-requests/:id` | `routes/stock.ts:1323` |
| | `POST /api/v1/stock/movement-requests/:id/plan` | `routes/stock.ts:1574` |
| | `POST /api/v1/stock/movement-requests/:id/fulfill` | `routes/stock.ts:1824` |
| | `POST /api/v1/stock/movement-requests/:id/confirm` | `routes/stock.ts:2076` |
| | `POST /api/v1/stock/movement-requests/:id/cancel` | `routes/stock.ts:1490` |
| `pages/stock/BulkFulfillPage.tsx` | `POST /api/v1/stock/movement-requests/bulk-fulfill` | `routes/stock.ts:3047` |
| `pages/stock/BulkFulfillRequestsPageSimple.tsx` | `GET /api/v1/stock/movement-requests` (listado filtrado) | `routes/stock.ts:792` | Tarjetas de solicitud responsivas: en móvil, columna izquierda compacta + grilla de ítems (`grid grid-flow-col`, ≤3 filas) con scroll horizontal confinado al bloque `max-h-60` (`overflow-auto`), no a nivel de página. Soporta **over-fulfillment**: el usuario puede seleccionar cantidades mayores a las solicitadas (hasta el stock disponible). |
| `pages/stock/ReturnsPage.tsx` | `GET /api/v1/stock/returns` | `routes/stock.ts:517` | Receptions tab: unified "Recepción/Devolución" modal (11 Ago 2026) |
| | | | `POST /api/v1/stock/returns` | `routes/stock.ts:670` |
| | | | `GET /api/v1/stock/returns/:id` | `routes/stock.ts:615` |
| | | | `POST /api/v1/stock/returns/photo-upload` | `routes/stock.ts:471` |
| | | | `GET /api/v1/stock/movement-requests?status=SENT` | `routes/stock.ts:792` | Receptions tab data source |
| | | | `GET /api/v1/stock/completed-movements?take=100&receiptStatus=PENDING` | `routes/stock.ts:4232` | Transferencias pendientes de recepción en la sucursal del usuario (13 Ago 2026). Frontend filtra `type !== FULFILL_REQUEST` y `fromWarehouseCode !== toWarehouseCode`; el backend recalcula `receiptStatus` para excluir inter-ubicación del mismo warehouse. |
| | | | `POST /api/v1/stock/transfers/:id/receive` | `routes/stock.ts:4073` | Confirma recepción de TRANSFER/BULK_TRANSFER pendiente (solo sucursal destino) |
| | | | `POST /api/v1/stock/movement-requests/:id/reception` | `routes/stock.ts:3737` | Unified reception + return endpoint |
| | `POST /api/v1/stock/movement-requests/:id/reception` | `routes/stock.ts:3737` | Unified reception + return endpoint (created 11 Ago 2026) |
| `pages/stock/MovementRequestsTraceabilityPage.tsx` | `GET /api/v1/stock/movement-requests` | `routes/stock.ts:792` | Traceability: Warehouse:Location route (origin `fromWarehouse:fromLocation` on attended/received), batch per shipment, PDF export with signature names (11 Ago 2026) |
| `pages/stock/MovementsPage.tsx` (historial) | `GET /api/v1/stock/completed-movements` | `routes/stock.ts:4232` |
| | `GET /api/v1/stock/completed-movements/:id/picking` | `routes/stock.ts:4792` | Picking enriquecido: `meta` trae `requestCode`, `movementCode`, `requestedByName`, `sentByName`; cada `sentLine` trae `movementNumber` (13 Ago 2026) |
| | `GET /api/v1/stock/completed-movements/:id/label` | `routes/stock.ts:5044` |
| | `POST /api/v1/stock/bulk-transfers` | `routes/stock.ts:2760` |
| | `POST /api/v1/stock/repack` | `routes/stock.ts:2872` |
| `pages/stock/ExpiryPage.tsx` | `GET /api/v1/stock/expiry/summary` | `routes/stock.ts:2200` |
| | `GET /api/v1/stock/fefo-suggestions` | `routes/stock.ts:2302` |
| | `GET /api/v1/stock/balances` | `routes/stock.ts:2393` |
| | `GET /api/v1/stock/reservations` | `routes/stock.ts:2428` |

### 3.4 Ventas & Cobros

| Frontend | Backend | Archivo backend |
|---|---|---|
| `pages/catalog/SellerCatalogPage.tsx` (selector de sub-almacén) | `GET /api/v1/warehouses/{userWarehouseId}/locations?isActive=true` | `routes/warehouses.ts:96` | Filtra sub-almacenes por el `warehouseId` del usuario autenticado (vía `usePermissions`), NO por ciudad del cliente. Soporta multi-sucursal en la misma ciudad sin mezclar locations entre SALES y PROVIDER. |
| `pages/sales/QuotesPage.tsx` (selector de sub-almacén en modal de procesar) | `GET /api/v1/warehouses/sub-locations?city=<customerCity>&warehouseId=<userWarehouseId>` | `routes/warehouses.ts:104` | Doble filtro: ciudad del cliente + `warehouseId` del usuario. El backend aplica ambos como AND para garantizar que los sub-almacenes pertenezcan a la ciudad del cliente y al warehouse del usuario. |
| `pages/sales/QuoteDetailPage.tsx` (selector de sub-almacén en edición) | `GET /api/v1/warehouses/{userWarehouseId}/locations?isActive=true` | `routes/warehouses.ts:96` | Igual que `SellerCatalogPage`: filtra por `warehouseId` del usuario (vía `usePermissions`), no por ciudad del cliente. |
| `pages/sales/QuotesPage.tsx` | `GET /api/v1/sales/quotes` | `routes/salesQuotes.ts:584` |
| | `POST /api/v1/sales/quotes` | `routes/salesQuotes.ts:674` |
| | `GET /api/v1/sales/quotes/:id` | `routes/salesQuotes.ts:1435` |
| `pages/sales/QuoteDetailPage.tsx` (detalle + edición) | `GET /api/v1/sales/quotes/:id` | `routes/salesQuotes.ts:1435` | El frontend calcula `unitPriceBase` desde `Product.price` o `priceOverride / unitsPerPresentation` al seleccionar producto o cambiar presentación. |
| | `PUT /api/v1/sales/quotes/:id` | `routes/salesQuotes.ts:1544` | El `unitPrice` se envía en unidades base; backend aplica `priceOverride` si no se envía. |
| | `POST /api/v1/sales/quotes/:id/process` | `routes/salesQuotes.ts:959` |
| | `GET /api/v1/sales/quotes/next-number` | `routes/salesOrders.ts:668` |
| | `GET /api/v1/sales/quotes/sub-warehouses` | `routes/salesQuotes.ts:431` |
| | `GET /api/v1/sales/quotes/:id/available-batches` | `routes/salesQuotes.ts:477` |
| | `POST /api/v1/sales/quotes/:id/request-stock` | `routes/salesQuotes.ts:1270` |
| | `GET /api/v1/products/:id/presentations` | `routes/products.ts:604` | Incluye `priceOverride` para cálculo de precios por presentación. |
| | `GET /api/v1/catalog/search` | `routes/catalog.ts:21` | Con `includePresentations=true` devuelve `price` del producto y `priceOverride` de cada presentación. |
| `pages/sales/OrdersPage.tsx` | `GET /api/v1/sales/orders` | `routes/salesOrders.ts:697` |
| | `GET /api/v1/sales/orders/:id` | `routes/salesOrders.ts:852` |
| | `POST /api/v1/sales/orders/:id/cancel` | `routes/salesOrders.ts:954` |
| | `GET /api/v1/sales/orders/:id/reservations` | `routes/salesOrders.ts:1076` |
| | `POST /api/v1/sales/orders/:id/confirm` | `routes/salesOrders.ts:1807` |
| | `POST /api/v1/sales/orders/:id/fulfill` | `routes/salesOrders.ts:1866` |
| | `POST /api/v1/sales/orders/:id/deliver` | `routes/salesOrders.ts:1961` |
| | `POST /api/v1/sales/orders/:id/deliver-with-returns` | `routes/salesOrders.ts:1333` |
| | `POST /api/v1/sales/orders/:id/return` | `routes/salesOrders.ts:1656` |
| `pages/sales/DeliveriesPage.tsx` | `GET /api/v1/sales/deliveries` | `routes/salesOrders.ts:583` |
| `pages/sales/PaymentsPage.tsx` | `POST /api/v1/sales/payments/proof-upload` | `routes/salesPayments.ts:91` |
 | | `GET /api/v1/sales/payments` | `routes/salesPayments.ts:137` |
 | | `POST /api/v1/sales/payments/:id/pay` | `routes/salesPayments.ts:219` |
 | | `GET /api/v1/sales/orders/:id/payments` | `routes/salesOrders.ts:968` | Historial de pagos de la orden (SalesOrderPayment), ordenado ASC por createdAt. Filtra por branchDepartments (scope:branch). |
 | | `GET /api/v1/sales/payments/monthly` | `routes/salesPayments.ts` | Reporte mensual de pagos agrupado por department (v2.5.1). Aplica filtro branchDepartments (scope:branch); 409 si no hay sucursal seleccionada. |
| `pages/customers/CustomersPage.tsx` | `GET /api/v1/customers` | `routes/customers.ts:278` |
| | `GET /api/v1/customers/:id` | `routes/customers.ts:342` |
| | `POST /api/v1/customers` | `routes/customers.ts:178` |
| | `PATCH /api/v1/customers/:id` | `routes/customers.ts:392` |
| | `GET /api/v1/customers/branch-cities` | `routes/customers.ts:147` |

### 3.5 Reportes

| Frontend | Backend | Archivo backend |
|---|---|---|
| `pages/reports/SalesReportsPage.tsx` | `GET /api/v1/reports/sales/summary` | `routes/salesReports.ts:108` | Chart llena todos los días del rango con ceros; branch-scoped users default a su sucursal propia. |
| | `GET /api/v1/reports/sales/by-customer` | `routes/salesReports.ts:177` |
| | `GET /api/v1/reports/sales/by-department` | `routes/salesReports.ts` |
| | `GET /api/v1/reports/sales/by-seller` | `routes/salesReports.ts` | Ventas por vendedor (órdenes, unidades, monto) por período/sucursal/estado; vendedor = `SalesOrder.sellerId` (fallback `createdBy`). |
| | `GET /api/v1/reports/sales/monthly-details` | `routes/salesReports.ts` | Detalle mensual por línea con `sellerName` (vendedor/creador), cliente/depto., producto/SKU y totales. |
| | `GET /api/v1/reports/sales/funnel` | `routes/salesReports.ts:327` |
| | `GET /api/v1/reports/sales/by-month` | `routes/salesReports.ts:453` |
| | `GET /api/v1/reports/sales/margins` | `routes/salesReports.ts:522` |
| | `GET /api/v1/reports/sales/top-products` | `routes/salesReports.ts:618` |
| | `GET /api/v1/reports/sales/top-products-by-presentation` | `routes/salesReports.ts:690` |
| | `GET /api/v1/reports/sales/branch-monthly-summary` | `routes/salesReports.ts:~880` | Nuevo tab BRANCH en SalesReportsPage: KPIs + tabla clientes + tabla productos/presentaciones. |
| | `POST /api/v1/reports/sales/email` | `routes/salesReports.ts:758` |
| | `GET /api/v1/reports/sales/schedules` | `routes/reportSchedules.ts:42` |
| | `POST /api/v1/reports/sales/schedules` | `routes/reportSchedules.ts:56` |
| | `PATCH /api/v1/reports/sales/schedules/:id` | `routes/reportSchedules.ts:98` |
| | `DELETE /api/v1/reports/sales/schedules/:id` | `routes/reportSchedules.ts:158` |
| `pages/reports/StockReportsPage.tsx` | `GET /api/v1/reports/stock/balances-expanded` | `routes/stockReports.ts:231` |
| | `GET /api/v1/reports/stock/inputs-by-product` | `routes/stockReports.ts:296` |
| | `GET /api/v1/reports/stock/existencias` | `routes/stockReports.ts:591` |
| | `GET /api/v1/reports/stock/transfers-between-warehouses` | `routes/stockReports.ts:862` |
| | `GET /api/v1/reports/stock/low-stock` | `routes/stockReports.ts:339` |
| | `GET /api/v1/reports/stock/expiry-alerts` | `routes/stockReports.ts:416` |
| | `GET /api/v1/reports/stock/rotation` | `routes/stockReports.ts:485` |
| | `GET /api/v1/reports/stock/movements-expanded` | `routes/stockReports.ts:1527` |
| | `GET /api/v1/reports/stock/movement-requests/by-department` | `routes/stockReports.ts:970` |
| | `GET /api/v1/reports/stock/movement-requests/flows` | `routes/stockReports.ts:1020` |
| | `GET /api/v1/reports/stock/movement-requests/fulfilled` | `routes/stockReports.ts:1137` |
| | `GET /api/v1/reports/stock/movement-requests/:id/trace` | `routes/stockReports.ts:1243` |
| | `GET /api/v1/reports/stock/movement-requests/summary` | `routes/stockReports.ts:915` |
| | `GET /api/v1/reports/stock/returns/summary` | `routes/stockReports.ts:1411` |
| | `GET /api/v1/reports/stock/returns/by-warehouse` | `routes/stockReports.ts:1451` |
| | `POST /api/v1/reports/stock/email` | `routes/stockReports.ts:1500` |
| | `GET /api/v1/reports/stock/schedules` | `routes/reportSchedules.ts:42` |
| | `POST /api/v1/reports/stock/schedules` | `routes/reportSchedules.ts:56` |
| | `PATCH /api/v1/reports/stock/schedules/:id` | `routes/reportSchedules.ts:98` |
| | `DELETE /api/v1/reports/stock/schedules/:id` | `routes/reportSchedules.ts:158` |
| | `GET /api/v1/reports/stock/provider-activity` | `routes/stockReports.ts:1646` |
| | `GET /api/v1/reports/stock/sales-branch-activity` | `routes/stockReports.ts:1738` |
| `pages/DashboardPage.tsx` | `GET /api/v1/dashboards/executive-summary` | `routes/dashboards.ts:10` |

> **Nota de filtrado de fechas**: los reportes que aceptan `from` / `to` usan semántica de rango hábil: `from` es inclusive (`>=`), `to` es exclusivo (`<`). El frontend envía `from` con componente de tiempo `T00:00:00.000` y `to` con `T23:59:59.999`, de modo que al seleccionar `to=2026-07-31` se incluyen todas las ventas del 31 de julio. El mes por defecto usa el primer día del mes como `from` y el último día del mes como `to`. Si `from`/`to` son omáltos (null), no se filtra por fecha.
| `pages/stock/InventoryPage.tsx` (ver stock) | `GET /api/v1/reports/stock/balances-expanded?warehouseId=...` | `routes/stockReports.ts:231` |

### 3.6 Auditoría

| Frontend | Backend | Archivo backend |
|---|---|---|
| `pages/admin/AuditPage.tsx` | `GET /api/v1/audit/events` | `routes/audit.ts:56` |
| | `GET /api/v1/audit/events/:id` | `routes/audit.ts:140` |

### 3.7 Notificaciones

| Frontend | Backend | Archivo backend |
|---|---|---|
| `components/NotificationsBell` | `GET /api/v1/notifications` | `routes/notifications.ts:37` |
| | `POST /api/v1/notifications/mark-all-read` | `routes/notifications.ts:103` |

### 3.8 Subida de archivos (S3 presigned)

| Frontend | Backend | Archivo backend |
|---|---|---|
| `components/ProductPhotoUploader` | `POST /api/v1/products/:id/photo-upload` | `routes/products.ts:1098` |
| `components/ImageUpload.tsx` (pago) | `POST /api/v1/sales/payments/proof-upload` | `routes/salesPayments.ts:91` |
| `components/ImageUpload.tsx` (devolución) | `POST /api/v1/stock/returns/photo-upload` | `routes/stock.ts:471` |
| `admin/BrandingPage.tsx` | `POST /api/v1/admin/tenant/branding/logo-upload` | `routes/tenant.ts:298` |

### 3.9 Laboratorio

| Frontend | Backend | Archivo backend |
|---|---|---|
| `pages/laboratory/*` | `/api/v1/laboratories`, `/api/v1/laboratory/supplies`, `/api/v1/laboratory/receipts`, `/api/v1/laboratory/production-requests`, `/api/v1/laboratory/production-runs`, `/api/v1/laboratory/batches/:batchId/release`, etc. | `routes/laboratory.ts` |

---

## 4. Modelos de datos clave (Prisma)

| Modelo | Relación clave | Uso principal |
|---|---|---|
| `Tenant` | `users`, `roles`, `modules`, `domains` | Aislamiento multi-tenant + branding + suscripción |
| `User` | `tenant`, `roles (UserRole)`, `warehouse` | RBAC + scope branch |
| `Role` / `Permission` / `RolePermission` | N:M | Sistema de permisos |
| `Product` | `batches`, `presentations`, `recipe`, `balances` | Catálogo |
| `ProductPresentation` | `product` | Unidad de medida estructurada (unique: tenantId+productId+name+unitsPerPresentation) |
| `Batch` | `product`, `presentation`, `balances` | Lotes con vencimiento (FEFO) |
| `Warehouse` | `locations`, `users`, `servedDepartments` | Almacén/sucursal. Nuevo campo `department` (auto-asignado desde `city` via GeoService). |
| `WarehouseServedDepartment` | `warehouse` | Departamentos adicionales que un almacén SALES puede servir (multi-departamento). Unique: tenantId+warehouseId+department, tenantId+department. |
| `Location` | `warehouse`, `balances` | Ubicación física (BIN/SHELF/FLOOR/SUB_ALMACEN/SAMPLES) |
| `InventoryBalance` | `location`, `product`, `batch` | Stock por ubicación-lote |
| `StockMovement` | `product`, `batch`, `presentation`, `from/toLocation` | IN/OUT/TRANSFER/ADJUSTMENT (numerado MSYYYY-N) |
| `StockMovementRequest` | `warehouse`, `toLocation`, `items` | Solicitudes con código SOLYY#### + estado OPEN/SENT/FULFILLED/CANCELLED. Nuevo `requestedDepartment`. |
| `StockReturn` | `toLocation`, `items` | Devoluciones + IN movimientos |
| `Customer` | — | Clientes con `customerCode` (único por tenant). Doble criterio de unicidad: NIT+ciudad y nombre+ciudad (OR). |
| `SalesOrder` | `customer`, `quote`, `lines`, `reservations` | Órdenes de venta (DRAFT/CONFIRMED/FULFILLED/CANCELLED) |
| `SalesOrderLine` | `salesOrder`, `product`, `batch`, `presentation` | Líneas de orden |
| `SalesOrderReservation` | `balance` | Stock reservado |
| `SalesOrderPayment` | `salesOrder`, `paidBy` | Historial de pagos de orden (monto, modo, comprobante, fecha). Ordenado ASC por `createdAt`. |
| `Quote` | `customer`, `lines` | Cotizaciones (CREATED/PROCESSED) |
| `AuditEvent` | — | Append-only auditoría GxP |
| `TenantSequence` | — | Secuenciación por tenant+año |
| `Notification` | `warehouse` (v2.3.0), `department` (v2.4.0) | Campana de notificaciones, filtrada por `warehouseId` (no `city`) para multi-sucursal. `department` para filtrado legacy. |

---

## 5. Reglas de negocio críticas

1. **Multi-tenant**: todas las queries filtran por `tenantId`. El `request.auth` incluye `tenantId`, `userId`, `permissions`, `isTenantAdmin`, `warehouseId`, `warehouseCity`, `warehouseDepartments`, `warehouseType`.
2. **ScopeBranch y discriminación por `warehouseId` + `department`**: usuarios con `Permissions.ScopeBranch` solo pueden ver/editar **su propia sucursal**. El discriminante operativo es `warehouseId`, NO `city` (Febsa opera con `SUC-LPZ` SALES y `SUC-NACIONAL` PROVIDER en la misma ciudad `LA PAZ`). Los usuarios SALES branch-scoped reciben `warehouseDepartments` (su `Warehouse.department` + `WarehouseServedDepartment`) para filtrar solicitudes/notificaciones por **departamento** (no por ciudad). Los roles `BRANCH_PROVIDER` y `PROVIDER_STAFF` (almacén tipo `PROVIDER`) ven TODAS las solicitudes sin filtro de ciudad. `GeoService` (`backend/src/application/geo/`) proporciona resolución estática de ciudades→departamentos para Bolivia y georeferenciación Nominatim (config vía `NOMINATIM_BASE_URL`, `NOMINATIM_EMAIL`, `NOMINATIM_RATE_LIMIT_MS`).
3. **Optimistic locking**: `version` en `Product`, `Batch`, `Tenant`, `TenantModule`, `Role`, `User`, etc. Retorna `409` si no coincide.
4. **FEFO**: los movimientos `OUT`/`TRANSFER` priorizan lotes con `expiresAt` más próximo. Se bloquean movimientos de lotes vencidos.
5. **Presentaciones**: las cantidades en UI se expresan en presentación (cajas); el backend convierte a unidades base usando `unitsPerPresentation`.
6. **S3 opcional**: si no se configuran las env vars S3, el sistema funciona excepto uploads de fotos/logos.
7. **Estado `SENT`**: las solicitudes de movimiento pasan por `SENT` (enviado) antes de `FULFILLED` (recibido).
8. **Cross-city stock enforcement**: al procesar una cotización (`POST /api/v1/sales/quotes/:id/process`), el backend valida que la ubicación/lote seleccionado pertenezca a la misma ciudad que el cliente. El endpoint `available-batches` también filtra lotes por la ciudad del cliente y rechaza (fallback a filtrado por ciudad) ubicaciones de otro municipio.
9. **SAMPLES location type**: ubicaciones de tipo `SAMPLES` (sub-almacén de muestras) se excluyen de los totales de balance por defecto; el endpoint `balances-expanded` acepta `?includeSamples=true` para incluirlos. Se usan para lotes de muestra que no deben afectar el stock comercial. El movimiento `OUT_SAMPLE` requiere que el lote provenga de una ubicación `SAMPLES`.
9. **Over-fulfillment permitido**: al atender una solicitud de movimiento (`POST /api/v1/stock/movement-requests/bulk-fulfill`), el backend **permite** enviar una cantidad mayor a la solicitada. El único límite es el stock disponible en el almacén origen. El `remainingQuantity` del ítem puede quedar negativo y la solicitud se marca `SENT` normalmente.
10. **Multi-sucursal en la misma ciudad**: cuando un tenant tiene más de un warehouse en la misma ciudad (Febsa: `SUC-LPZ` SALES + `SUC-NACIONAL` PROVIDER, ambas en `LA PAZ`), el sistema **no debe filtrar por `Warehouse.city` en operaciones**. El discriminante es `warehouseId`. `Notification.warehouseId` (nuevo en v2.3.0) se usa en el filtrado de la campana para evitar que un usuario de SUC-LPZ SALES vea notificaciones del SUC-NACIONAL PROVIDER. Las notificaciones legacy sin `warehouseId` poblado se siguen filtrando por `city` (compatibilidad).
11. **Unicidad de clientes (doble criterio, v2.4.1)**: un cliente es duplicado si comparte (NIT + ciudad) **o** (nombre + ciudad) con otro cliente del mismo tenant. Las funciones `findDuplicateCustomerByNit` y `findDuplicateCustomerByName` filtran por ciudad. El endpoint `GET /api/v1/customers?conflicts=true` detecta conflictos usando dos agrupaciones independientes: `(normalizedNIT, normalizedCity)` y `(normalizedName, normalizedCity)`; un cliente está en conflicto si aparece en un grupo con >1 miembro en **cualquiera** de las dos agrupaciones. Cada duplicado bloquea la creación/edición con `409 Conflict` y un mensaje específico.
12. **Reportes de ventas — autonomía de sucursal y visualización completa**: usuarios con `scope:branch` (BRANCH_ADMIN, BRANCH_PROVIDER) ven **solo su propia sucursal** en reportes de ventas (`GET /api/v1/reports/sales/*`); el selector de sucursal se deshabilita y el `warehouseId` se fuerza al almacén propio del usuario. Los tenant admins pueden seleccionar cualquier sucursal o "Todas las sucursales". El gráfico de evolución diaria (`summary`) llena todos los días del rango seleccionado, mostrando ceros en días sin ventas.
13. **Reporte mensual de sucursal (tab BRANCH)**: `SalesReportsPage` (tab `BRANCH`) muestra KPIs consolidados (facturación, órdenes, unidades vendidas, clientes, productos distintos), ranking de clientes y tabla de productos/presentaciones. En el ranking se muestra **Departamento** (no Ciudad) y columnas de pago por cliente en el rango: órdenes pagadas/total (`paidOrdersCount`/órdenes), fecha de último pago (`lastPaidAt`), formas de pago agregadas (`paymentModes`), si hay comprobante (`hasAnyReceipt`) y si hubo pagos parciales (`hasPartial`, más de un pago en alguna orden del cliente en el rango). Exporta PDF (`SalesBranchDocument`) y Excel; `warehouseName` en el header cuando aplica.
14. **Auto-receive (auto-apply) de transferencias inter-sucursal**: al crear un movimiento `TRANSFER` con `referenceType: 'MOVEMENT_REQUEST'` (vinculado a una solicitud de movimiento), el backend **automáticamente crea** el movimiento `IN` de recepción en el destino **solo si** el almacén origen y destino son distintos (`toWarehouseId !== fromWarehouseId`). Las transferencias entre ubicaciones del **mismo warehouse** no disparan auto-receive. El endpoint `POST /api/v1/stock/movement-requests/bulk-fulfill` llama a `createStockMovementTx` directamente, no al path de auto-apply, evitando doble-decremento. El endpoint `POST /api/v1/stock/movements` con `autoApply=true` solo dispara auto-receive para `referenceType: 'MOVEMENT_REQUEST'`.
15. **Reporte de productos más vendidos (v2.5.0)**: `GET /api/v1/reports/sales/top-products` devuelve `orderCount` (órdenes distintas) además de `quantity` (unidades vendidas) y `amount` (facturación). El ranking se ordena por `amount` DESC y la tabla muestra columnas: Órdenes, Cantidad, Total. El `GET /api/v1/sales/orders` con `productId` devuelve `lineQuantity` y `lineTotal` para las líneas del producto. El drill-down por producto agrupa por cliente: Cliente, Órdenes, Cantidad (unidades del producto), Total (facturación del producto).

---

## 6. Eventos realtime (Socket.io)

| Evento | Condición |
|---|---|
| `stock.movement.created` | Nuevo movimiento de stock |
| `stock.balance.changed` | Balance actualizado |
| `stock.alert.low` | Balance llega a 0 |
| `sales.order.confirmed` | Orden confirmada |
| `sales.order.delivered` | Orden marcada como entregada |
| `sales.order.paid` | Orden totalmente pagada |
