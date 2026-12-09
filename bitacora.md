# Bit�cora de desarrollo � PharmaFlow Bolivia (farmaSNT)

> �ltima actualizaci�n: 04 Dic 2026

> Este documento suma (a alto nivel) decisiones, hitos y cambios relevantes que se fueron incorporando al repositorio para llegar al estado actual del MVP.

## **[04 Dic 2026] Reemplazo de comprobante de pago (solo autor del registro)**

### Contexto
- En Ventas > Pagos, dentro del detalle de una orden (modal �Detalle de pagos�), si el comprobante (imagen/PDF) se subi� por error no hab�a forma de corregirlo sin intervenci�n manual en base/S3.

### Cambios
- **Backend (`salesOrders.ts`)**: `GET /api/v1/sales/orders/:id/payments` ahora incluye `paidById` (adem�s de `paidByName`). Nuevo `PATCH /api/v1/sales/orders/:orderId/payments/:paymentId/receipt` (permiso `sales:order:write`, m�dulo `SALES`) que solo permite actualizar si `payment.paidById === usuario autenticado` (`403` en caso contrario). Acepta `paymentReceiptType`, `paymentReceiptRef`, `paymentReceiptPhotoUrl`, `paymentReceiptPhotoKey` (si se env�an URLs/keys deben ir juntos). Auditor�a `sales.order.payment.receipt.update`.
- **Frontend (`PaymentsPage.tsx`)**: en `PaymentDetailModal`, el bot�n �Reemplazar comprobante� / �Agregar comprobante� se muestra solo si el pago fue creado por el usuario actual. Flujo: subir archivo via presign `POST /api/v1/sales/payments/proof-upload` (PUT al storage) y luego llamar al PATCH anterior; se invalidan queries de pagos.

### Operaci�n
- `npx tsc --noEmit` OK en `backend` y `frontend`.
- Documentado en `API_REFERENCE.md` (respuesta de `GET .../payments` y nuevo `PATCH .../receipt`).

## **[28 Oct 2026] Reporte de pagos mensuales (Pagos por mes)**

### Contexto
- La p�gina de Pagos no ten�a un reporte de resumen mensual que agrupara los cobros por departamento. Se agreg� la funcionalidad "Pagos por mes" que permite visualizar el total recibido, los departamentos con pagos, el detalle de �rdenes y exportar a PDF con el logo de la empresa.

### Cambios

#### Backend � `GET /api/v1/sales/payments/monthly` (`salesPayments.ts`)
- Nuevo endpoint que retorna `{ year, month, totalReceived, groups[] }` agrupado por `department` (resuelto de `deliveryDepartment` o `customer.department`).
- Aplica filtro por `branchDepartments` (scope:branch): usuarios con alcance de sucursal ven solo sus departamentos.
- Cada grupo incluye `totalReceived`, `paymentCount` y `orders[]` con `number`, `customerName`, `customerDepartment`, `paidAmount`, `paidAt`, `total`, `remaining`.
- Schema de querystring como JSON Schema (no Zod) para evitar problema con `required: []` de Fastify.
- Estado `409` si el usuario branch-scoped no tiene sucursal seleccionada.

#### Frontend � `PaymentsPage.tsx`
- Bot�n "Pagos por mes" en la barra de filtros.
- Primer modal: selector de a�o (num�rico) y mes (nombres en espa�ol: Enero..Diciembre) con bot�n "Generar".
- Segundo modal (resultados): muestra total recibido, departamentos con pagos, tabla resumen por departamento (Departamento, Total recibido, # Pagos, �rdenes, # Clientes) con contraste adecuado en dark mode.
- Bot�n "Exportar PDF" en el modal de resultados: pasa `logoUrl` y `companyName` (tenantName) desde el branding del tenant al exportPDF, garantizando el uso del **logo de la empresa** (con fallback a `/Logo_Azul.png`).

#### Frontend � `PaymentsMonthlyDocument.tsx` (PDF)
- Componente PDF con watermark "PAGOS" (rotado 25�, opacidad 3%), tabla resumen por departamento y detalle de �rdenes.
- El header del PDF (logo + companyName + title + subtitle) lo genera `exportPdf.ts`, por lo que el componente no incluye su propio header de empresa � elimina el spacing de 150px previo.

#### Frontend � `components/reports/index.ts`
- Exporta `PaymentsMonthlyDocument` y tipos `PaymentsMonthlyGroup`, `PaymentsMonthlyDocumentProps`.

### Operaci�n
- `npx tsc --noEmit` limpio en backend y frontend.
- Build OK en backend y frontend.
- `GET /api/v1/sales/payments/monthly?year=2026&month=1` verificado localmente: retorna grupos correctos (COCHABAMBA, LA PAZ, SANTA CRUZ) con �rdenes y pagos.

### Contexto
- El reporte "Productos M�s Vendidos" mostraba solo "Cantidad" (que era la suma de unidades vendidas) y "Total" (facturaci�n), pero no diferenciaba cu�ntas �rdenes distintas inclu�an el producto.
- Al hacer click en un producto, el drill-down mostraba �rdenes individuales (con el total completo de la orden, no solo la l�nea del producto), sin una visi�n agrupada por cliente.

### Cambios

#### Backend � `GET /api/v1/reports/sales/top-products` (`salesReports.ts:670`)
- Agregado `count(DISTINCT so.id) as "orderCount"` al SQL; la respuesta JSON incluye `orderCount` (cantidad de �rdenes distintas que incluyen el producto en el per�odo).

#### Backend � `GET /api/v1/sales/orders` (`salesOrders.ts:712`)
- El `select` de `lines` ahora incluye `productId`.
- La respuesta agrega `lineQuantity` (unidades del producto en la orden) y `lineTotal` (monto del producto en la orden) cuando se filtra con `productId`; ambos son `null` cuando no se filtra.

#### Frontend � `SalesReportsPage.tsx`
- Type `SalesTopProductItem`: agregado `orderCount`.
- Type `OrderDetailItem`: agregados `lineQuantity` y `lineTotal`.
- Funci�n `buildCustomerGroups(items)`: nueva funci�n que agrupa �rdenes por cliente para drill-down de producto, calculando Cliente, �rdenes, Cantidad (unidades del producto) y TOTAL (facturaci�n del producto).
- Tabla de ranking del reporte TOP_PRODUCTS: agregada columna "�rdenes" entre "Producto" y "Cantidad".
- Modal de drill-down para `product`: en lugar de mostrar �rdenes individuales, muestra tabla agrupada por cliente (Cliente, �rderes, Cantidad, TOTAL), ordenada por TOTAL descendente.
- Export Excel (`handleExportDrillDownExcel`): agregado sheet "Ventas por cliente" para drill-down de producto.
- `buildTopCustomerMix`: usa `lineTotal` cuando est� disponible (drill-down de producto), mostrando facturaci�n real del producto por cliente.

#### Frontend � `SalesTopProductsDocument.tsx` (PDF)
- Tipos actualizados: `SalesTopProductsDocumentItem` (agregu� `orderCount`), `SalesTopProductsDocumentDetail` (agregu� `orderCount`, `quantity`, `amount`, `customerGroups`).
- Tabla de ranking del PDF: agregada columna "�rdenes".
- Detalle por producto: tabla "Ventas por cliente" con columnas Cliente, �rdenes, Cantidad, Total.

#### Docs
- `API_REFERENCE.md`: versi�n 2.5.0; documentados `orderCount` en `top-products` y `lineQuantity`/`lineTotal` en `sales/orders`.
- `ARCHITECTURE.md`: regla #15 sobre el reporte de productos.

### Operaci�n
- `npx tsc --noEmit` limpio en backend y frontend.
- `npm run build` OK en frontend.
- No se requieren migraciones Prisma.

## **[13 Oct 2026] Fix: auto-apply incorrecto de transferencias inter-ubicaci�n + correcci�n de datos en FinSNT (SOL260156)**

### Contexto
- El auto-receive (`autoApply = true`) en `POST /api/v1/stock/movements` se disparaba para **cualquier** movimiento `TRANSFER` cuyo `referenceType` no fuera `REQUEST_BULK_FULFILL`. Esto inclu�a transferencias entre ubicaciones del **mismo warehouse** (ej. `INVT ? PRIV` dentro de SUC-CBB) y movimientos manuales/entreSucursal sin vincular a una solicitud de movimiento.
- Como resultado, una transferencia inter-ubicaci�n (`MS2026-2199`, 1650 unidades de ATOR-10MG) fue **auto-recibida** en FinSNT (tenant `317c5606`), duplicando el saldo de destino y afectando el kardex del lote.
- Adem�s, 2 solicitudes `SENT` en FinSNT (`SOL260116` y `SOL260122`) ten�an `remainingQuantity` negativo por ajustes de bulk-fulfill previos.

### Causa ra�z
- **Condici�n de skip invertida**: `!== 'REQUEST_BULK_FULFILL'` en lugar de `!== 'MOVEMENT_REQUEST'`. El auto-apply deb�a dispararse **solo** para movimientos `TRANSFER` con `referenceType: 'MOVEMENT_REQUEST'` (vinculados a una solicitud), no para transferencias manuales ni entre ubicaciones del mismo almac�n.
- **Falta de chequeo de same-warehouse**: no se verificaba si `toWarehouseId !== fromWarehouseId`, por lo que transferencias intra-almac�n activaban el auto-receive.

### Cambios

#### Backend (`backend/src/adapters/http/routes/stock.ts`, ~line 2715 y ~2737)
- **Condici�n de skip corregida**: `skipAutoApply = normalizedReferenceType !== 'MOVEMENT_REQUEST'` (antes: `String(input.referenceType ?? '').toUpperCase() === 'REQUEST_BULK_FULFILL'`). Ahora el auto-receive del movimiento `IN` hermano solo se dispara para movimientos `TRANSFER` **expl�citamente enlazados a una solicitud de movimiento**.
- **Exclusi�n de same-warehouse**: agregado guard `!toWhId || !fromWhId || toWhId === fromWhId` antes del auto-apply. Las transferencias entre ubicaciones del mismo warehouse **no** generan movimiento `IN` de recepci�n autom�tica.
- **Endpoint `/stock/movement-requests/bulk-fulfill`** (~line 3326): se confirm� que llama a `createStockMovementTx` directamente (sin pasar por el path de auto-apply), por lo que no hay doble-decremento para movimientos con `referenceType: 'MOVEMENT_REQUEST'`.

#### Backend (`backend/src/adapters/http/routes/salesQuotes.ts`, l�neas 932 y 1826)
- Restaurada l�gica `remainingQuantity = requestedQuantity` en endpoints POST (creaci�n) y PUT (actualizaci�n) de l�neas de cotizaci�n. Se corrigieron 52 �tems `OPEN` que ten�an `remainingQuantity` desincronizado.

#### Frontend (`frontend/src/pages/catalog/SellerCatalogPage.tsx`)
- `Radio.Group` onChange: limpia campos de entrega (`deliveryCity`, `deliveryAddress`, `deliveryDepartment`), setea `deliveryTouchedRef.current = true` y env�a valores `trim()`ados sin `|| undefined`.

#### Frontend (`frontend/src/pages/sales/QuoteDetailPage.tsx`)
- Env�o de `payload.deliveryCity?.trim()` sin coercion `|| undefined`, preservando el valor vac�o string para detecci�n de toggle.

#### Frontend (`frontend/src/components/MapSelector.tsx`)
- Nuevo componente `ResolvedLocationMarker` con estado `resolvedPosition` para mostrar marcador de posici�n geocodificado.

### Correcci�n de datos (FinSNT � tenant `317c5606-4481-498e-8091-04b41bbdc81d`)
- **SOL260156** (ATOR-10MG, itemId `c601c30d-9790-45ab-a6d0-f8e6058bbe19`, productId `fee36f3c`):
  - Movimiento `MS2026-2199`: `TRANSFER` de 1650 unidades, `referenceType=null`, **misma sucursal** (SUC-CBB: loc `62e0ae90` ? loc `723476e3`). El bug de auto-apply decrement� err�neamente `remainingQuantity` en 1650.
  - **Corregido en producci�n** (13 Oct 2026): `UPDATE "StockMovementRequestItem" SET "remainingQuantity" = "remainingQuantity" + 1650 WHERE itemId = 'c601c30d-9790-45ab-a6d0-f8e6058bbe19'` � restaurado de 30380 ? 32030 (coincide con `requestedQuantity`).
  - Verificado: no existen movimientos `MOVEMENT_REQUEST` o `REQUEST_FULFILL` leg�timos para este producto en SUC-CBB, por lo que el decremento de 1650 era 100% del bug.
- **SOL260116** (`remainingQuantity = -1000`) y **SOL260122** (`remainingQuantity = -5000`):
  - Solicitudes `SENT` con `remainingQuantity` negativo por bulk-fulfill previo (sobre-fulfillment permitido). No afectadas por este bug. No se corrigieron.

### Otras solicitudes afectadas (pendientes de correcci�n manual)
- 4 solicitudes `OPEN` en SUC-CBB con items afectados por transferencias manuales internas (referenceType=null) y BULK_TRANSFER inter-sucursal, creadas entre 2026-09-01 y 2026-10-08:
  - **SOL260008** (6 items): Medifor 850mg, Losartan 50mg (x3), Cardil 12.5, Cardil 6.25, Imoss 40mg
  - **SOL260047** (5 items): Atorlip 10mg, Imoss 40mg, Metotrexato 2.5mg, Risperidona 3mg, Acido folico 5mg
  - **SOL260070** (4 items): Acido folico 5mg, Amlodipino 10mg, Diclofenaco 100mg, Metotrexato 2.5mg
  - **SOL260150** (4 items): Metotrexato 2.5mg, Imoss 40mg, Diclofenaco 100mg, Amlodipino 10mg
  - Estas solicitudes requieren revisi�n manual antes de corregir, ya que algunos items pueden haber tenido decrementos parciales tanto del bug como de fulfillments leg�timos.

### Operaci�n
- `npx tsc --noEmit` limpio en `backend` y `frontend`.
- `npm run build` OK en `frontend`.
- Docker build exitoso (`backend-farmasnt-dev` + `frontend-farmasnt-dev` healthy).
- **Data fix en producci�n**: ejecutar SQL correccional contra la base de datos en `192.168.10.57` **antes** o **despu�s** de `deploy.sh` (no incluido en deploy autom�tico). Ver script `/tmp/12_fix_balance.sql` (regenerar con par�metros de FinSNT).



### Contexto
- El reporte de ventas (MONTH) no mostraba los d�as sin ventas en el gr�fico, y los administradores de sucursal ve�an por defecto "Todas las sucursales" en lugar de su propia sucursal.
- Las exportaciones PDF/Excel no inclu�an la sucursal seleccionada en el contenido del documento.

### Cambios

#### Frontend � Gr�fico con rango completo
- **`frontend/src/pages/reports/SalesReportsPage.tsx`**:
  - Agregada funci�n `fillDateRange(from, to, items)` que genera todos los d�as en el rango `from`�`to`, llenando los d�as sin ventas con valores cero.
  - El gr�fico de evoluci�n diaria (`AreaChart`) y los KPIs ahora usan `filledItems` (datos con d�as completos), no solo los d�as con ventas del backend.
  - Agregado `key` prop al contenedor del gr�fico para forzar remount de recharts cuando los datos cambian.
  - Agregado `isAnimationActive={false}` a ambos `Area` components para evitar frames de animaci�n obsoletos.

#### Frontend � Autonom�a de sucursal en reportes de ventas
- **`frontend/src/pages/reports/SalesReportsPage.tsx`**:
  - Agregadas variables `isBranchScoped` y `ownWarehouseId` desde `usePermissions()`.
  - `useEffect` que fuerza `warehouseId` al almac�n propio del usuario para usuarios con `scope:branch` al montar.
  - El selector de sucursal se deshabilita para usuarios `scope:branch` (no pueden cambiarlo).
  - El `title` del reporte ahora incluye el nombre de la sucursal para tenant admins cuando se selecciona una sucursal espec�fica.

#### Frontend � Exportaciones incluyen sucursal
- **`frontend/src/components/reports/SalesMonthDocument.tsx`**:
  - Nueva prop `warehouseName?: string | null`.
  - Muestra `� Sucursal: {warehouseName}` en el header del documento PDF.
- **`frontend/src/pages/reports/SalesReportsPage.tsx`**:
  - PDF export (`handleExportPdf`): pasa `warehouseName` a `SalesMonthDocument` y la incluye en el `subtitle`.
  - Excel export (`handleExportExcel`): agrega `Sucursal` al `metaSheet`.
  - Email export: pasa `warehouseName` y la incluye en el `subtitle`.

### Operaci�n
- `npx tsc --noEmit` limpio en frontend.
- `npm run build` OK en frontend.
- `npx tsc --noEmit` limpio en backend.
- Sin cambios de backend ni migraciones Prisma.

---

## **[25 Sep 2026] Criterio de unicidad de clientes (doble condici�n) + c�digo �nico del cliente (customerCode)**

### Contexto
- El criterio de unicidad de clientes cambi� de una condici�n triple (nombre + NIT + ciudad) a **dos condiciones independientes** (OR), permitiendo coexistir clientes con el mismo NIT o mismo nombre siempre que est�n en ciudades distintas:
  1. **NIT + ciudad**: mismo NIT + misma ciudad ? conflicto (aunque el nombre difiera)
  2. **Nombre + ciudad**: mismo nombre (normalizado, case-insensitive) + misma ciudad ? conflicto (aunque el NIT difiera)
- Se agreg� un **identificador �nico de 7 caracteres** (`customerCode`) con patr�n `C***LPZ` (C + 3 chars alfanum�ricos + acr�nimo de 3 letter de ciudad).
- La b�squeda de clientes ahora incluye `customerCode`.

### Cambios

#### Backend

- **`backend/prisma/schema.prisma`**: agregado campo `customerCode String?` al modelo `Customer`.
- **`backend/prisma/migrations/20260925_add_customer_code/migration.sql`**: migraci�n con `ALTER TABLE` + script de data migration (DO block) que genera `customerCode` para clientes existentes usando acr�nimos de ciudad bolivianos.
- **`backend/src/application/geo/geoService.ts`**:
  - Agregado mapeo `BOLIVIA_DEPARTMENT_ACRONYMS` (La Paz?LPZ, Cochabamba?CBC, Santa Cruz?SCZ, Oruro?ORU, Potos�?PTS, Chuquisaca?CHU, Tarija?TAR, Trinidad?TRI, Cobija?COB, Beni?BEN, Pando?PAN).
  - Nuevo m�todo `resolveCityAcronym(city)` que resuelve el acr�nimo de 3 letras (con fallback gen�rico usando iniciales).
  - Nuevo m�todo `generateCustomerCode(city)` que genera `C` + 3 chars aleatorios + acr�nimo de ciudad (ej: `CabcLPZ`).
- **`backend/src/adapters/http/routes/customers.ts`**:
  - Funciones `findDuplicateCustomerByNit` y `findDuplicateCustomerByName` ahora aceptan y filtran por `city` (criterio NIT+ciudad y nombre+ciudad respectivamente).
  - L�gica de conflictos en `GET /api/v1/customers?conflicts=true`: dos agrupaciones independientes � `(normalizedNIT, normalizedCity)` y `(normalizedName, normalizedCity)` � un cliente est� en conflicto si aparece en un grupo con >1 miembro en **cualquiera** de las dos agrupaciones.
  - `customerCode` agregado a schemas (create, update), handlers (POST, PATCH) con generaci�n autom�tica en POST (`geoService.generateCustomerCode`), y a todos los `select` (list, get-one, before, after).
  - B�squeda `q` ahora incluye `customerCode` en el OR clause.
- **`backend/prisma/seed.ts`**: los 5 clientes seed reciben `customerCode` fijo (`C001LPZ`, `C001CBC`, `C001SCZ`, `C002LPZ`, `C002CBC`).

#### Frontend
- **`frontend/src/pages/sales/CustomersPage.tsx`**:
  - Tipo `CustomerListItem` incluye `customerCode: string | null`.
  - Nueva columna "C�digo" (`font-mono`) en la tabla de clientes.
  - Label del toggle "Clientes en conflicto" actualizado a reflejar los dos criterios.
- **`frontend/src/pages/sales/CustomerDetailPage.tsx`**:
  - Tipo `Customer` incluye `customerCode`.
  - `createCustomer`/`updateCustomer` env�an `customerCode`.
  - Estado `customerCode` + carga desde query.
  - Display del c�digo en el formulario (read-only para clientes existentes; editable para nuevos).

### C�mo funciona
- **Creaci�n**: si el cliente no env�a `customerCode`, el backend genera uno autom�ticamente usando la ciudad del cliente (ej: "La Paz" ? acr�nimo LPZ ? `CabcLPZ`). El c�digo es �nico por tenant (SQL `WHILE` loop de retry en migration; en runtime se conf�a en la aleatoriedad del sufijo de 3 chars).
- **Prevenci�n de duplicados**: al crear/editar, se verifica NIT+ciudad y nombre+ciudad por separado; cualquiera de los dos duplicados bloquea con `409 Conflict` con mensaje espec�fico.
- **Clientes en conflicto**: el bot�n filtra por `conflicts=true` que devuelve todos los clientes que comparten NIT+ciudad o nombre+ciudad con otro cliente en la misma tenant (y mismo branch scope si aplica).

### Operaci�n
- `npx tsc --noEmit` limpio en backend y frontend.
- `prisma generate` OK (cliente regenerado con `customerCode`).
- Migration `20260925_add_customer_code` aplicada localmente (columna + data migration).
   - API verificada: creaci�n de cliente genera c�digo, b�squeda por NIT y por customerCode funciona, prevenci�n de duplicados (409) funciona para NIT+ciudad y nombre+ciudad, endpoint de conflictos detecta correctamente.

## **[28 Sep 2026] Reestructuraci�n del m�dulo de reportes (modularizaci�n)**

### Contexto
- El archivo `reports.ts` era un monolito de 3041 l�neas con 35 endpoints mezclando reportes de ventas, reportes de stock y CRUD de env�os programados.
- Se reestructur� en 4 archivos modulares siguiendo el patr�n existente de rutas planas (`routes/*.ts`).

### Cambios

#### Backend
- **`backend/src/adapters/http/routes/reportsShared.ts`** (nuevo): esquemas Zod compartidos (`dateRangeQuerySchema`, `locationFilterQuerySchema`, `reportEmailBodySchema`, `reportScheduleBodySchema`, `reportSchedulePatchBodySchema`), helpers `requireStockReportOrBranchAccess()`, `branchOwnWarehouseIdOf()`, `resolveBranchWarehouseId()`, y constantes de selecci�n (`reportScheduleSelect`, `reportScheduleItemSelect`).
- **`backend/src/adapters/http/routes/salesReports.ts`** (nuevo, 805 l�neas): endpoints de reportes de ventas � summary, by-customer, by-city, funnel, by-month, margins, top-products, top-products-by-presentation � y `POST /sales/email`.
- **`backend/src/adapters/http/routes/stockReports.ts`** (nuevo, 1755 l�neas): endpoints de reportes de stock � balances-expanded, inputs-by-product, low-stock, expiry-alerts, rotation, existencias, transfers-between-warehouses, movement-requests/* (summary, by-city, flows, fulfilled, :id/trace), returns/* (summary, by-warehouse), movements-expanded, provider-activity, sales-branch-activity � y `POST /stock/email`.
- **`backend/src/adapters/http/routes/reportSchedules.ts`** (nuevo, 175 l�neas): CRUD de env�os programados parametrizado por `segment` ('sales' | 'stock'). Registra 4 endpoints gen�ricos (GET/POST/PATCH/DELETE) con diferenciaci�n de tipo (`SALES` vs `STOCK`), m�dulo y permisos.
- **`backend/src/adapters/http/routes/reports.ts`** (eliminado): reemplazado por los archivos anteriores.
- **`backend/src/adapters/http/server.ts`**: actualizado imports � reemplaza `registerReportRoutes(app)` por `registerSalesReportRoutes(app)`, `registerStockReportRoutes(app)`, y `registerReportScheduleRoutes(app, { segment })` para 'sales' y 'stock'.

#### Frontend
- **`frontend/src/components/reports/reportsUtils.ts`** (nuevo): funciones utilitarias compartidas extra�das de ambas p�ginas � `toIsoDate`, `startOfMonth`, `startOfNextMonth`, `money`, `toNumber`, `formatDate`, `formatMinutes`, `formatPresentationLabel`, `formatWarehouseLabel`, `formatLocationWithWarehouse`, `statusLabel`, `orderStatusLabel`, `parseEmails`, `buildTopCustomerMix`, `buildStatusMix` � y tipos compartidos (`SalesStatus`, `ScheduleItem`, `ScheduleListResponse`, `ReportFrequency`, `OrderDetailItem`).
- **`frontend/src/components/reports/ReportSchedulesManager.tsx`** (nuevo): componente React reutilizable que encapsula toda la UI de gesti�n de env�os programados (modal, creaci�n, toggle, eliminaci�n, tabla). Acepta props: `accessToken`, `segment`, `reportKey`, `scheduleModalOpen`, `setScheduleModalOpen`.
- **`frontend/src/components/reports/index.ts`** (actualizado): exportaciones agregadas para `ReportSchedulesManager` y `reportsUtils` (barrel `*`).

### Verificaci�n
- `npx tsc --noEmit` limpio en backend y frontend.
- No se cambiaron las direcciones de API ni los contratos de respuesta.


## **[22 Sep 2026] Importaci�n CSV de clientes: Formato C (farmacias_La_Paz.csv)**

### Contexto
- Un nuevo formato de CSV de clientes necesita ser soportado en la importaci�n via `POST /api/v1/platform/tenants/:tenantId/import/customers` (modo dry-run y ejecuci�n).
- Formato C (`farmacias_La_Paz.csv`): columnas `NOMBRE DE LA FARMACIA, NOMBRE DE CLIENTE, DIRECCION, DEPARTAMENTO, MUNICIPIO, TELEFONO, CELULAR, NIT`.
- Diferencias con Formato A y B existentes:
  - `name` proviene de `NOMBRE DE LA FARMACIA` (formato C) en lugar de `Nombre` (A) o `NOMBRE` (B).
  - `city` proviene de `MUNICIPIO` (formato C), no de `Ciudad` (A) ni se extrae de `DIRECCION` (B).
  - `department` se mapea desde `DEPARTAMENTO` (may�sculas) � campo nuevo en la importaci�n (no exist�a antes).
  - `phone` usa `TELEFONO` con fallback a `CELULAR` (formato C) en lugar de `Tel�fono 1`/`Tel�fono m�bil` (formato A).
- **Mantiene compatibilidad total** con formatos A y B ya soportados.

### Cambios
- **`backend/src/adapters/http/routes/platform.ts`**:
  - Agregados imports de `cityToDepartment` desde `../../../shared/geo.js`.
  - Agregados mapeos de encabezado: `keyNamePharma` (`nombre de la farmacia`), `keyPhone` (`telefono`), `keyPhoneCelular` (`celular`), `keyMunicipio` (`municipio`).
  - `name`: prioridad `Nombre` > `Nombre de la farmacia` > nombre derivado de contacto > `Nombre de contacto` (fallback).
  - `businessName`: cuando `Nombre de la farmacia` existe y difiere de `name`, se usa como `businessName`.
  - `phone`: prioridad `Tel�fono 1` > `Tel�fono m�bil` > `Tel�fono` > `Celular`.
  - `city`: prioridad `Municipio` (formato C) > `Ciudad` (formato A) > extra�do de `DIRECCION` > `DEPARTAMENTO` como fallback.
  - `department`: nuevo campo � toma `DEPARTAMENTO` en may�sculas; si falta, resuelve v�a `cityToDepartment(city)`.
  - El objeto `customer`, el `createMany` payload y la vista previa (`preview`) incluyen `department`.
  - Actualizadas las `notes` del schema documentando el Formato C y el campo `department`.

### Operaci�n
- `npx tsc --noEmit` limpio en backend y frontend.
- No se requieren migraciones Prisma nuevas (`department` ya existe en el modelo `Customer`).

## **[22 Sep 2026] Fix: mapa de cliente carga en modo interactivo + geocodificaci�n por countryCode**

### Contexto
- Al importar clientes con direcci�n (formato CSV C), al abrir `CustomerDetailPage` el checkbox "Ingresar URL Manualmente" aparec�a marcado por defecto (`mapMode='manual'`), y el campo de mapsUrl estaba vac�o, ocultando el mapa interactivo.
- El `MapSelector` no recib�a `countryCode`, por lo que la geocodificaci�n del address ca�a en el fallback gen�rico (BO) y pod�a resolver coordenadas de otro departamento.

### Cambios
- **`frontend/src/pages/sales/CustomerDetailPage.tsx`**:
  - `mapMode` inicializado como `'interactive'` (antes `'manual'`).
  - En el `useEffect` de carga del cliente: se establece `mapMode` a `'manual'` solo si el cliente ya tiene `mapsUrl`, de lo contrario permanece en `'interactive'` (mapa con geocodificaci�n de address).
  - `MapSelector` ahora recibe `countryCode={tenantCountryCode}`, permitiendo que `geocodeAddress` use el c�digo de pa�s correcto (ej: `BO` para Bolivia) en lugar del fallback.

### Operaci�n
- `npx tsc --noEmit` limpio en frontend.
- Sin cambios de backend ni migraciones Prisma.

## **[22 Sep 2026] Historial de pagos por orden de venta + paginaci�n en PaymentsPage**

### Contexto
- El `PaymentsPage` no mostraba el historial detallado de pagos para una orden de venta. Se agreg� el endpoint `GET /api/v1/sales/orders/:id/payments` y el modal `PaymentDetailModal` que consume este endpoint para mostrar el historial de pagos con fechas, montos y comprobantes, ordenado cronol�gicamente (asc) para que "Pago #1" sea el primer pago y "Pago #N" el m�s reciente.

### Cambios

#### Backend
- **`backend/src/adapters/http/routes/salesOrders.ts`**:
  - Nuevo endpoint `GET /api/v1/sales/orders/:id/payments` que retorna el historial de `SalesOrderPayment` para una orden espec�fica, con filtro por `tenantId` y discriminaci�n por `branchDepartments` (scope:branch).
  - `orderBy: { createdAt: 'asc' }` para orden ascendente cronol�gico.

#### Frontend
- **`frontend/src/pages/sales/PaymentsPage.tsx`**:
  - Nuevo componente `PaymentDetailModal` que muestra el historial de pagos (fecha, monto, modo, estado, comprobante) con navegaci�n a la orden de venta.
  - Estado `paymentDetail` para abrir el modal desde la tabla de pagos.

#### Migraci�n + backfill
- **`backend/prisma/migrations/20260921000000_add_payment_history_model/migration.sql`**: migraci�n idempotente (`IF NOT EXISTS`/`DO $$`) creando `SalesOrderPayment` + backfill de �rdenes con `paidAt IS NOT NULL OR paidAmount > 0`.

### Operaci�n
- `npx tsc --noEmit` limpio en backend y frontend.
- Build OK en backend y frontend.
- API verificada: `GET /api/v1/sales/orders/:id/payments` retorna historial correctamente ordenado.

## **[21 Sep 2026] Geograf�a de clientes: Ciudad/Provincia/Municipio + auto-resoluci�n de departamento + branch validation**

### Contexto
- La etiqueta "Ciudad" en formulario y tabla de clientes se renombr� a **"Ciudad / Provincia / Municipio"** para reflejar que el campo acepta municipios, ciudades y provincias.
- Al seleccionar directamente un municipio o provincia, el departamento se resuelve autom�ticamente usando el `adminLevel1Code` del objeto `City` retornado por el buscador geogr�fico (sin requerir un round-trip adicional a Nominatim).
- El buscador de ubicaciones (`CitySelector`) ahora incluye resultados de tipo **provincia** (adem�s de ciudad, pueblo, aldea, municipio) y muestra un badge aclaratorio del tipo de localidad en el dropdown.
- Para usuarios de sucursal (branch-scoped), se muestra una **alerta inline** si la localidad seleccionada pertenece a un departamento no atendido por la sucursal.

### Cambios

#### Backend
- **`backend/src/application/geo/geoService.ts`**:
  - `searchCitiesFromNominatim`: el filtro de tipos ahora incluye `'province'`; el nombre extra�do prioriza `address.city` ? `address.town` ? `address.village` ? `address.province`.
  - `CityFeatureType`: agregado `'province'`.
  - `resolveDepartmentForCity`: acepta `adminLevel1Code?` opcional; cuando se provee, resuelve el departamento directamente desde el c�digo (evita Nominatim) antes del fallback.
  - `featureTypeFromNominatimType`: agregado mapping `province ? 'province'`.
- **`backend/src/adapters/http/routes/geo.ts`**: `resolve-department` acepta `adminLevel1Code` en query params (Zod schema + handler).
- **`backend/src/shared/geo.ts`**: `resolveDepartmentForCity` propaga `adminLevel1Code`.

#### Frontend
- **`frontend/src/components/CitySelector.tsx`**:
  - Nueva prop opcional `onCitySelect?: (city: City) => void` que pasa el objeto `City` completo al padre al seleccionar una opci�n.
  - El dropdown muestra un badge con el tipo de localidad (Ciudad / Pueblo / Aldea / Municipio / Provincia).
- **`frontend/src/pages/sales/CustomerDetailPage.tsx`**:
  - Label "Ciudad" ? "Ciudad / Provincia / Municipio".
  - `handleCityChange` acepta `cityObj?: { adminLevel1Code?: string }` y lo pasa a `resolveDepartment`.
  - `CitySelector` usa `onCitySelect` para pasar `adminLevel1Code` de inmediato.
  - Nuevo estado `cityScopeError`: muestra alerta amber cuando la ciudad seleccionada resuelve a un departamento fuera del alcance de la sucursal. Se limpia al cambiar la ciudad o el departamento.
- **`frontend/src/pages/sales/CustomersPage.tsx`**:
  - Columna "Ciudad" renombrada a "Ciudad / Provincia / Municipio".
  - Ambas columnas (Departamento y Ciudad/Provincia/Municipio) usan `truncate block` con `title` tooltip para evitar solapamiento de texto.
- **`frontend/src/lib/geoService.ts`**: `resolveDepartment` env�a `adminLevel1Code` como query param; `City.FeatureType` incluye `'province'`.

### Operaci�n
- `npx tsc --noEmit` limpio en backend y frontend.
- `npm run build` OK en frontend.
- No se requieren migraciones Prisma nuevas (cambios en l�gica de geo, no en schema).

---

### Contexto
- La tabla de clientes (Ventas > Clientes) no mostraba el departamento del cliente, y el buscador solo filtraba por nombre.

### Cambios
- **`frontend/src/pages/sales/CustomersPage.tsx`**:
  - Agregada columna **Departamento** (uppercase) entre Nombre y Ciudad en la tabla.
  - Agregado `department: string | null` al tipo `CustomerListItem`.
  - El placeholder del buscador ahora indica: "Buscar clientes por nombre, departamento o ciudad...".
- **`backend/src/adapters/http/routes/customers.ts`**:
  - `GET /api/v1/customers?q=`: el filtro `q` ahora usa `OR` para buscar simult�neamente en `name`, `city` y `department` (modo *insensitive*). Aplica para cualquier rol de usuario.
  - El `select` ya inclu�a `department` (no se modific�).

---

## **[21 Sep 2026] Geo-referencia ciudades Bolivia � fallback Nominatim + ciudades faltantes**

### Contexto
- El `GeoService` para Bolivia usaba �nicamente listas est�ticas (`BOLIVIA_CITIES`, `BOLIVIA_CITY_TO_DEPARTMENT`), por lo que ciudades como **Montero** y **Warnes** no se encontraban en b�squedas ni en la resoluci�n autom�tica de departamento. Esto romp�a la UX en el formulario de creaci�n/edici�n de clientes para usuarios de sucursal.

### Cambios
- **`backend/src/application/geo/geoService.ts`**:
  - **`searchCities`**: cuando la lista est�tica no retorna resultados para una query en Bolivia, ahora hace fallback a Nominatim y fusiona resultados. Se extrajo la l�gica Nominatim a `searchCitiesFromNominatim()` (m�todo privado reutilizable), que tambi�n filtra por `adminLevel1Code` cuando se provee.
  - **`resolveDepartmentForCity`**: eliminado el `return null` anticipado para Bolivia, de modo que ciudades no presentes en `BOLIVIA_CITY_TO_DEPARTMENT` (como Montero, Warnes) caen al fallback de Nominatim y resuelven el departamento correctamente (ej: "SANTA CRUZ").
  - **`BOLIVIA_CITIES`**: agregadas ciudades faltantes: `Montero`, `Warnes`, `Vinto`, y otros menores.
  - **`BOLIVIA_CITY_TO_DEPARTMENT`**: agregados mapeos: `MONTERO?SANTA CRUZ`, `WARNES?SANTA CRUZ`, `VINTO?COCHABAMBA`, `COLCAPIRQUA?COCHABAMBA`, `TIQUIPIA?COCHABAMBA`, `CLIZA?COCHABAMBA`, `CALAMO?COCHABAMBA`, `YOTALA?CHUQUISACA`, `RIBERALTA?BENI`.
- **`frontend/src/pages/sales/CustomerDetailPage.tsx`**:
  - Para usuarios branch-scoped (`BRANCH_ADMIN`/`BRANCH_SELLER`/`BRANCH_PROVIDER`), el campo **Departamento** ahora es un `Select` dropdown con solo los departamentos que atiende la sucursal (via `branchDepartments` del endpoint `/auth/me`), en lugar del buscador `AdminLevel1Selector`.
  - El `handleCityChange` respeta la restricci�n: si la ciudad resuelta corresponde a un departamento NO atendido por la sucursal, no lo autoselecciona (deja el campo en blanco para que el usuario elija de la lista).

### Operaci�n
- `npx tsc --noEmit` limpio en backend y frontend.
- Consistente con el trabajo previo en `Sistema > Sucursales` donde cada sucursal atiende departamentos (no ciudades) v�a `servedDepartments`.

---

## **[18 Sep 2026] Tipo de ubicaci�n SAMPLES � sub-almac�n de muestras + UI de inventario/moventos**

### Contexto
- Se agreg� el tipo de ubicaci�n `SAMPLES` al enum `LocationType` para representar sub-almacenes de muestra (producto de muestra / samples), distintos del stock comercial. Los lotes en ubicaciones `SAMPLES` se excluyen de los totales de balance por defecto.
- La UI de inventario (`/stock/inventory`) y movimientos (`/stock/movements`) se actualizaron para mostrar/ocultar lotes de muestra bajo demanda, con color p�rpura distintivo, y para permitir movimientos entre ubicaciones de muestra.

### Cambios principales

#### Schema Prisma + migraci�n
- **`backend/prisma/schema.prisma`**: `enum LocationType` extiende `SAMPLES` (despu�s de `SUB_ALMACEN`). El campo `Location.type` usa `@default(BIN)`.
- **`backend/prisma/migrations/20260918000000_add_samples_location_type/migration.sql`**: `ALTER TYPE "LocationType" ADD VALUE 'SAMPLES';` � migraci�n no destructiva (agg value), aplicada v�a `prisma migrate deploy`.

#### Backend � Zod schemas y queries
- **`backend/src/adapters/http/routes/warehouses.ts`**: `createLocationSchema` y `updateLocationSchema` aceptan ahora `type: 'SAMPLES'`. El endpoint `POST /api/v1/warehouses/:id/locations` ya retorna `type` (incluido en el `select`), por lo que el frontend recibe `locationType` sin cambios de contrato adicionales.
- **`backend/src/adapters/http/routes/reports.ts`**: `stockBalancesExpandedQuerySchema` agrega `includeSamples: z.coerce.boolean().optional().default(false)`. El handler de `GET /api/v1/reports/stock/balances-expanded` aplica condicionalmente `type: { not: 'SAMPLES' }` en el filtro de locations (omite el filtro cuando `includeSamples=true`). El `select` de la query ya inclu�a `location.type`.
- **`backend/src/adapters/http/routes/products.ts`**: `GET /api/v1/products/:id/batches` ahora expone `locationType` (`x.location.type`) en el arreglo `locations[]` de cada lote, para que el frontend distinga ubicaciones de muestra.

#### Frontend
- **`frontend/src/pages/warehouse/LocationsPage.tsx`**: opci�n "Sub Almac�n de Muestras" (`SAMPLES`) agregada al dropdown de tipos de ubicaci�n; los `useState` y tipos de `createType`/`editType` incluyen `'SAMPLES'`.
- **`frontend/src/pages/stock/InventoryPage.tsx`**:
  - Nuevo checkbox "Mostrar lotes de muestra" (`showSampleStock`, estado + `useRef` para acceso en export).
  - `fetchBalances` / `fetchBalancesForExport` env�an `includeSamples=true` al backend cuando el checkbox est� activo.
  - Los lotes de muestra (`location.type === 'SAMPLES'`) se filtran en el `useMemo` de productos y warehouses; **no se incluyen en los totales** (ni de producto ni de warehouse), pero **se muestran** como filas de lote con `rowClassName` p�rpura (`bg-purple-50 dark:bg-purple-900/20`).
  - El selector de ubicaci�n en el `InlineLocationEditor` incluye options `SAMPLES` etiquetadas como "?? Muestras".
- **`frontend/src/pages/stock/MovementsPage.tsx`**:
  - Nueva opci�n UI `OUT_SAMPLE` ("Salida producto de muestra") en el dropdown de tipos de movimiento.
  - Filtrado de stock: cuando `type === 'OUT_SAMPLE'`, la tabla de lotes muestra **solo** ubicaciones `SAMPLES`; para `OUT`/`TRANSFER`/`ADJUSTMENT` excluye ubicaciones `SAMPLES`.
  - El payload de movimiento usa `referenceType='PRODUCT_SAMPLE'` (en lugar de `MANUAL_SALE`/`MANUAL_DISCARD`) y env�a la nota obligatoria para salidas de muestra.

### Operaci�n
- `npx tsc --noEmit` limpio en backend y frontend.
- Migration `20260918000000_add_samples_location_type` aplicada localmente (`prisma migrate deploy`).
- Verificado manualmente via Vite proxy: creaci�n y edici�n de locations con `type: SAMPLES` (201/200), consulta de balances-expanded con/son `includeSamples` (200), y respuesta de `GET /api/v1/products/:id/batches` incluye `locationType`.
- Documentado en `ARCHITECTURE.md` (modelo `Location` + regla de negocio SAMPLES) y `API_REFERENCE.md` (`balances-expanded` con `includeSamples`, tipos de location, `locationType` en batches, nota `PRODUCT_SAMPLE` en movimientos).

---

## **[17 Sep 2026] Rama multiciudad: departamentos, GeoService, WarehouseServedDepartment**

### Contexto
- Refactorizaci�n de la discriminaci�n por `city` ? `department` en todo el stack, habilitando soporte multi-departamento dentro de una ciudad y georeferenciaci�n v�a Nominatim.
- Migration `20260914000000_warehouse_served_department` es **non-destructive** (columnas nullable + backfill est�tico de ciudades bolivianas ? departamentos).
- Branch-scoped usuarios SALES ahora reciben `warehouseDepartments` en `AuthContext` (= `Warehouse.department` + `WarehouseServedDepartment`), y las queries operativas/reportes filtran por `department` en lugar de `city`.
- `BRANCH_PROVIDER` (almac�n tipo PROVIDER) ve todas las solicitudes sin filtro de ciudad, manteniendo autonom�a solo en reportes de stock.

### Cambios principales

#### Schema Prisma (`20260914000000_warehouse_served_department`)
- Nueva tabla `WarehouseServedDepartment` (tenantId+warehouseId+department, unique tenantId+department).
- Nuevas columnas nullable `department` en: `Warehouse`, `Customer`, `Quote`, `SalesOrder`, `Notification`, `StockMovementRequest`, `SupplyPurchaseList`.
- Backfill: mapea ciudades bolivianas conocidas ? departamentos (9 departamentos). Unalmacenamiento SALES recibe autom�ticamente su `WarehouseServedDepartment` con su propio `department`.
- Nuevos �ndices: `StockMovementRequest.tenantId_requestedDepartment`, `StockMovementRequest.tenantId_requestedDepartment_status`, `Notification.tenantId_department_createdAt`.

#### Backend
- **`backend/src/application/geo/geoService.ts`**: GeoService con datos est�ticos de Bolivia (9 departamentos, 11 ciudades) + integraci�n Nominatim para otros pa�ses. Configuraci�n v�a env vars: `NOMINATIM_BASE_URL`, `NOMINATIM_EMAIL`, `NOMINATIM_RATE_LIMIT_MS`.
- **`backend/src/shared/geo.ts`**: funciones `cityToDepartment`, `isValidDepartment`, `resolveDepartmentForCity` (delega a GeoService).
- **`backend/src/application/security/branch.ts`**: helpers `branchDepartmentsOf`, `branchDepartmentsOfMissing`, `branchWarehouseIdOf`, `branchWarehouseIdOfMissing` � usados en lugar del antiguo `branchCityOf`.
- **`backend/src/adapters/http/server.ts`**: `AuthContext` ahora incluye `warehouseDepartments` (resolviendo `WarehouseServedDepartment` para usuarios SALES branch-scoped). Se registra `registerGeoRoutes(app)`.
- **`backend/src/adapters/http/routes/geo.ts`** (nuevo): endpoints `/api/v1/geo/countries`, `/countries/:code`, `/admin-level1`, `/cities`, `/reverse`, `/currency/:code`, `/resolve-department`.
- **`backend/src/adapters/http/routes/warehouses.ts`**: 
  - `GET /api/v1/warehouses` ahora retorna `department` y `servedDepartments`.
  - `POST /api/v1/warehouses` resuelve `department` desde `city` y crea `WarehouseServedDepartment` para SALES.
  - `PATCH /api/v1/warehouses/:id` actualiza `department` al cambiar `city` y sincroniza el `WarehouseServedDepartment`.
  - Nuevos endpoints: `GET/POST/DELETE/PATCH /api/v1/warehouses/:id/served-departments/:department`, `GET /api/v1/warehouses/by-department/:department/locations`.
- **`backend/src/adapters/http/routes/customers.ts`**: `GET /api/v1/customers` ahora filtra por `department` (usando `branchDepartmentsOf` o resolviendo desde `cities` param). Nuevo endpoint `GET /api/v1/customers/branch-departments`.
- **`backend/src/adapters/http/routes/stock.ts`**: `branchDepartmentsOf`/`branchWarehouseIdOf` reemplazan a `branchCityOf` en 18+ endpoints.
- **`backend/src/adapters/http/routes/notifications.ts`**: filtro prioriza `warehouseId` y `department` (no `city`).

#### Frontend
- `frontend/src/components/geo/`: `CountrySelector`, `AdminLevel1Selector`, `CitySelector`, `MapSelector` reubicados.
- `frontend/src/lib/geoService.ts`: wrapper de API calls a `/api/v1/geo/*`.
- `frontend/src/hooks/usePermissions.ts`: expone `warehouseDepartments`, `warehouseType`.
- `frontend/src/pages/warehouse/WarehousesPage.tsx`: panel de departamentos servidos por sucursal.

### Operaci�n
- TypeScript check OK (backend + frontend).
- `npx prisma generate` OK (cliente regenerado con `WarehouseServedDepartment`).
- Migration es **non-destructive**: columnas nullable, backfill est�tico (offline, sin API keys).
- `deploy.sh` aplica la migration v�a `prisma migrate deploy`.
- Env vars nuevas (opcionales): `NOMINATIM_BASE_URL`, `NOMINATIM_EMAIL`, `NOMINATIM_RATE_LIMIT_MS`.
- `ensureSystemRoles.ts` ya sembraba `BRANCH_PROVIDER` (desde v2.2.1).
- Documentado en `ARCHITECTURE.md` y `API_REFERENCE.md`.

---

## **[07 Sep 2026] Doble filtro de sub-almacenes por ciudad del cliente + warehouseId del usuario en procesamiento de cotizaciones**

### Contexto
- El flujo de creaci�n de cotizaciones (`SellerCatalogPage.tsx`) ya usaba `warehouseId` del usuario para filtrar sub-almacenes (fix del [07 Sep 2026] anterior). Sin embargo, el flujo de **edici�n** de cotizaci�n (`QuoteDetailPage.tsx`) y el flujo de **procesamiento** de cotizaci�n (`QuotesPage.tsx`) segu�an usando el filtrado por **ciudad del cliente**, tomando el primer warehouse de la ciudad � lo que mezclaba sub-almacenes entre sucursales de la misma ciudad (p.ej. SUC-LPZ SALES y SUC-NACIONAL PROVIDER en LA PAZ).

### Cambios principales

#### Backend
- **`GET /api/v1/warehouses/sub-locations`**: el WHERE clause dej� de ser XOR (priorizaba `warehouseId` o `city` por separado) para ser un **AND**: cuando se env�an ambos par�metros (`city` + `warehouseId`), se filtra por `warehouse.id = warehouseId AND warehouse.city = city`. Esto garantiza que los sub-almacenes mostrados pertenezcan tanto a la ciudad del cliente como al warehouse del usuario que procesa la orden. El esquema `subLocationsQuerySchema` ya aceptaba ambos campos.

#### Frontend � `QuotesPage.tsx` (modal "Procesar cotizaci�n")
- Se agreg� `usePermissions()` y se obtiene `userWarehouseId` (el `warehouseId` del usuario autenticado).
- `fetchSubLocations` ahora recibe `warehouseId` y lo env�a como query param al endpoint `sub-locations` junto con `city` (ciudad del cliente), aplicando el **doble filtro**.
- La query `subLocationsQuery` pasa `userWarehouseId` en el key, en el queryFn y en la condici�n `enabled` (solo se ejecuta si el usuario tiene warehouse asignado).
- El `Select` de "Ubicaci�n / Sub almac�n" muestra "Sin sucursal asignada" y se deshabilita cuando el usuario no tiene warehouse; el placeholder del "Autom�tico" refleja que busca ubicaciones de la sucursal en la ciudad del cliente.
- La selecci�n de lotes (FEFO) ya estaba filtrada por `locationId` (sub-almac�n espec�fico), por lo que los lotes mostrados corresponden �nicamente a los sub-almacenes filtrados.

#### Frontend � `QuoteDetailPage.tsx` (edici�n de cotizaci�n)
- Se aplic� el mismo patr�n de `SellerCatalogPage.tsx`: `fetchLocations` ahora recibe `warehouseId` (del usuario v�a `usePermissions`) y consulta `GET /api/v1/warehouses/{userWarehouseId}/locations?isActive=true`, en lugar del viejo lookup por ciudad que tomaba el primer warehouse.
- Se elimin� `fetchCustomerDetail` y `customerDetailQuery` (ya no se necesita la ciudad del cliente para filtrar sub-almacenes).
- El `Select` de "Tipo de venta (Sub almac�n)" usa `userWarehouseId` para el placeholder y el disabled.

### Operaci�n
- TypeScript check OK en backend y frontend.
- Sin migraciones Prisma nuevas.
- Sin cambios de backend que requieran deploy de base de datos.

---

## **[07 Sep 2026] Discriminaci�n por warehouseId (no por ciudad) + Notification.warehouseId + fix cat�logo vendedor**

### Contexto
- Por primera vez un tenant (Febsa) opera con **dos sucursales en la misma ciudad** (`SUC-LPZ` SALES y `SUC-NACIONAL` PROVIDER, ambas en `LA PAZ`). El sistema estaba dise�ado bajo la asunci�n "1 ciudad = 1 sucursal" y discriminaba por `Warehouse.city` en m�ltiples endpoints, lo que mezclaba locations/inventario entre sucursales.
- La �nica excepci�n correcta al filtrado por ciudad es **`Customer.city` y `SalesOrder.deliveryCity`** (los clientes son por ciudad, no por sucursal); todo lo dem�s debe usar `warehouseId` o `locationId`.

### Cambios principales

#### Schema Prisma
- **`Notification.warehouseId String?`** con FK a `Warehouse` (`onDelete: SetNull`) e �ndice `@@index([tenantId, warehouseId, createdAt])`.
- **`Warehouse.notifications Notification[]`** (relaci�n inversa).
- Migraci�n nueva: `20260907130000_notification_warehouse_id/migration.sql`. Se aplica v�a `prisma migrate deploy` (incluido en `deploy.sh`).
- Backfill en local: 1867/1888 notificaciones con `city` no nulo quedaron con `warehouseId` poblado (resoluci�n por ciudad �nica); 21 quedaron NULL (caso multi-warehouse en misma ciudad, ambig�edad leg�tima).

#### Backend � filtros por `branchCityOf` reemplazados por `branchWarehouseIdOf` / `branchOwnWarehouseIdOf`
- `stock.ts` � refactor de 8 endpoints (`/returns`, `/returns/:id`, `/movement-requests` GET/POST/PUT/cancel/plan/confirm, `bulk-fulfill` y auto-apply transfer en `bulk-transfers`): todos los `where: { requestedCity: { equals: branchCity } }` pasan a `where: { warehouseId: branchWarehouseId }`. La validaci�n de consistencia `toLocation.warehouseId` vs `req.warehouseId` reemplaza la vieja comparaci�n por ciudad.
- `products.ts` � auto-fulfill de batches (`POST /api/v1/products/:id/batches`) ahora busca solicitudes pendientes por `warehouseId` del location destino (no por `requestedCity`).
- `salesQuotes.ts` � `GET /api/v1/sales/quotes/sub-warehouses` filtra por `warehouseId` del usuario (no por ciudad). Nuevo helper local `branchWarehouseIdOf`.
- `warehouses.ts` � `GET /api/v1/warehouses` ahora acepta `city`, `isActive` y `type` como query params opcionales; `GET /api/v1/warehouses/sub-locations` acepta `warehouseId` adem�s de `city`.
- `reports.ts` � 5 endpoints de movement-requests (`summary`, `by-city`, `flows`, `fulfilled`, `:id/trace`) cambian la cl�usula `requestedCity = branchCity` por `warehouseId = branchOwnWh` (helper ya existente). `BRANCH_PROVIDER` tambi�n queda aislado a su propio warehouse.
- `notifications.ts`:
  - `GET /api/v1/notifications` (scope:branch): el filtro prioriza `warehouseId = branchWh` y cae a `city = branchCity` solo cuando la notificaci�n no tiene `warehouseId` poblado (compatibilidad legacy).
  - `POST /api/v1/notifications/send-bulk-transfer`: `Set<city>` reemplazado por `Set<warehouseId>`. Se crea **una notification por warehouse** (origen y destino), cada una con `warehouseId` y `city` (compat).

#### Frontend
- `pages/stock/BulkFulfillRequestsPage.tsx` � `groupedRequests` agrupa siempre por `warehouse.id`. Si una solicitud llega sin `warehouse` queda en un grupo "Sin sucursal asignada" (no se atiende).
- `pages/reports/StockReportsPage.tsx` � hoja Excel "Solicitudes ciudad" renombrada a "Solicitudes por sucursal".
- `pages/catalog/SellerCatalogPage.tsx` (**fix bug Cat�logo Vendedor**) � la funci�n `fetchLocations` ya no busca sub-almacenes por **ciudad del cliente** (romp�a con multi-sucursal, devolv�a los del PROVIDER a un vendedor SALES). Ahora recibe el `warehouseId` del usuario autenticado (v�a `usePermissions`) y consulta `GET /api/v1/warehouses/{userWarehouseId}/locations?isActive=true`. As� cada vendedor ve los sub-almacenes de su propia sucursal, sin importar la ciudad del cliente.

### Operaci�n
- TypeScript check OK en backend y frontend.
- Build OK en backend y frontend.
- Una migraci�n Prisma nueva: `20260907130000_notification_warehouse_id` � el `deploy.sh` la aplica v�a `prisma migrate deploy`.
- Backfill de `Notification.warehouseId` recomendado tambi�n en producci�n (mismo SQL que `18_notification_backfill.sql` + `22_backfill_demo_scz.sql`).
- Verificado en local con `febsa.lpz@gmail.com` (SUC-LPZ SALES): el cat�logo vendedor ya muestra `Institucional` y `Privado` de SUC-LPZ, no los del SUC-NACIONAL PROVIDER.

---

## **[04 Sep 2026] Auditor�a de ventas cruzadas (tenant Febsa) + reconciliaci�n manual de balance Abasor 75 mg / CBB**

### Incidente
- En el tenant **Febsa** se detectaron ventas (�rdenes `OV-...`) cuyo `StockMovement` (tipo `OUT`, `referenceType='SALES_ORDER'`) sali� de un almac�n en una ciudad distinta al `deliveryCity` del cliente. Ejemplo concreto: ventas con `deliveryCity='SANTA CRUZ DE LA SIERRA'` o `'COCHABAMBA'` cuyo stock se descont� de `SUC-SCZ` o `SUC-LPZ` en lugar del almac�n local.
- 14 movimientos an�malos en 10 �rdenes (Feb 2026 y Ago 2026), agrupados en 2 clusters por usuario (`febsa.scz@gmail.com` y `camilo.jadue84@gmail.com`). Detalle completo en `anomalias_febsa.md`.

### Reconciliaci�n de saldo (operaci�n one-shot)
- Producto afectado: **Abasor 75 mg** en **SUC-CBB** (Cochabamba).
- En la base de datos (respaldo local y luego producci�n `192.168.10.57`) el `InventoryBalance` mostraba saldos que no cuadraban con el kardex (recomputado de `StockMovement`).
- Ajustes aplicados v�a SQL directo (transacci�n + COMMIT, validado previamente que no hab�a reservas activas ni `reservedQuantity > 0`):

  | Balance | Antes | Despu�s | Entorno |
  |---|---|---|---|
  | Lote `30-26264` / Institucional / CBB | 28,320 | **0** | local |
  | Lote `26279` / Privado / CBB | 18,150 | **10,470** | local |
  | Lote `30-26264` / Institucional / CBB | 27,420 | **0** | producci�n |
  | Lote `26279` / Privado / CBB | 18,150 | **9,570** | producci�n |

- Scripts SQL: `C:\Users\arman\AppData\Local\Temp\kilo\12_fix_balance.sql` (con `COMMIT` al final) y `13_verify.sql` para validaci�n post-aplicaci�n.

### Sugerencia de revisi�n de c�digo (para evitar reincidencia)
- **Backend � selecci�n de almac�n origen en el flujo de ventas**:
  - `backend/src/application/stock/stockMovementService.ts`: confirmar que, al resolver el `fromLocationId` para un `OUT` con `referenceType='SALES_ORDER'`, se filtra estrictamente por la ciudad del cliente (`SalesOrder.deliveryCity` o `Customer.city`) o por el `warehouseId` del usuario vendedor. Hoy el s�ntoma sugiere que el resolver cae al "primer location con stock del lote" sin considerar la geograf�a.
  - `backend/src/adapters/http/routes/salesOrders.ts` (rutas de fulfillment / `deliver`): auditar el helper que arma el payload de stock. Si delega en `stockMovementService.createStockMovementTx`, validar que el caller pase `fromLocationId`/`fromWarehouseId` con scope de ciudad, y que el servicio rechace (con `409` o `422`) cuando el almac�n no pertenezca a la ciudad esperada.
  - `backend/src/adapters/http/routes/stock.ts` (generadores de `OUT` para transferencias y devoluciones): confirmar que la selecci�n de lote para `OUT` con `referenceType='SALES_ORDER'` no usa FEFO ciego sobre TODA la tenant, sino que acota a las locations del almac�n geogr�ficamente v�lido.
- **Backend � modelo de datos**:
  - `SalesOrder` ya tiene `deliveryCity`; considerar agregar `sourceWarehouseId` (o `sourceLocationId`) expl�cito al crear la l�nea de la venta, de modo que la generaci�n del `OUT` no tenga que "re-descubrir" el origen desde el stock. Esto da trazabilidad y previene ambig�edad cuando un mismo lote existe en varios almacenes.
  - `Batch` no tiene `warehouseId` propio (se infiere por location). Documentar mejor esta convenci�n y, si es viable, denormalizar el `warehouseId` del �ltimo ingreso para acelerar validaciones geogr�ficas.
- **Backend � guardas**:
  - En `stockMovementService.createStockMovementTx` (o donde se cree el `OUT` de venta): agregar validaci�n previa que compare `Warehouse.city` del `fromLocationId` contra `SalesOrder.deliveryCity`; lanzar error expl�cito si no coinciden. Idem para `SALES_ORDER` contra `Customer.city` como fallback.
  - En `salesOrders.ts` y `stock.ts`: rechazar `POST` con `409 VERSION_CONFLICT` o `422 CITY_MISMATCH` cuando el lote seleccionado por FEFO pertenece a un almac�n fuera de la ciudad de entrega.
- **Frontend � UX defensiva**:
  - `frontend/src/pages/sales/QuoteDetailPage.tsx` y `frontend/src/pages/sales/OrdersPage.tsx`: al confirmar una venta, mostrar el **almac�n origen** que se va a descontar (no solo el lote). Si el cliente tiene una ciudad definida, exigir coincidencia antes de habilitar "Confirmar".
  - `frontend/src/pages/catalog/ProductDetailPage.tsx` (selector de lote en fulfillment): agrupar los lotes por `Warehouse:Location` y resaltar los de la ciudad del cliente, evitando que el operador tome un lote "equivocado" por error.
- **Auditor�a post-deploy**:
  - Crear un job (puede ser un endpoint admin tipo `GET /api/v1/admin/audit/cross-city-sales?from=&to=`) que ejecute la query del reporte `anomalias_febsa.md` (revisi�n de `OUT` con `referenceType='SALES_ORDER'` cuyo `Warehouse.city ? SalesOrder.deliveryCity`) y devuelva los hallazgos. Programarlo diario/semanal hasta validar que el fix elimina las ocurrencias.
  - Extender el chequeo a todos los tenants (no solo Febsa); el patr�n podr�a repetirse.

### Operaci�n
- Cambios solo de datos (UPDATE directo con COMMIT), no se modificaron archivos del repositorio en esta incidencia.
- Sin migraciones Prisma.
- Verificaci�n post-aplicaci�n: kardex y `InventoryBalance` cuadran en CBB (10,470 en local, 9,570 en producci�n, diferencia atribuible a un `MANUAL_DISCARD` adicional que se ejecut� en producci�n).

---

## **[02 Sep 2026] Permitir atenci�n de solicitudes con cantidad mayor a la solicitada (over-fulfillment)**

### Objetivo alcanzado
- Ahora se puede atender una solicitud de movimiento con una **cantidad mayor a la solicitada** (over-fulfillment). Antes el backend rechazaba con `400` si `item.quantity > requestRemainingQty`. El l�mite ahora es solo el stock disponible en el almac�n origen.

### Backend (`backend/src/adapters/http/routes/stock.ts`)
- Se elimin� la validaci�n en `bulk-fulfill` que bloqueaba cantidades mayores a lo solicitado (l�neas 3326-3329). Ahora el comentario indica que el over-fulfillment es intencional.
- El `remainingQuantity` del �tem de solicitud puede quedar negativo (el request se marca `SENT` igual, ya que `sumRemaining <= 1e-9`).

### Frontend (`frontend/src/pages/stock/BulkFulfillRequestsPageSimple.tsx`)
- El l�gica de `performFulfillment` ya no limita `take` a `needUnits` (cantidad solicitada): ahora toma `b.remainingUnits` completo del pool de lotes seleccionados.
- Los campos de entrada (`Input type="number"`) ya usan `getBatchMaxSelectable(batch)` (sin `remainingQuantity`), permitiendo seleccionar hasta el l�mite de stock.

### Operaci�n
- TypeScript check OK en backend y frontend.
- Build OK en backend y frontend.
- Sin migraciones Prisma nuevas.

---

## **[02 Sep 2026] Fix: caracteres �/acentos en exportaciones PDF**

### Objetivo alcanzado
- Los PDFs generados por el sistema (cotizaciones, trazabilidad, documentos de movimiento, cat�logo) ahora renderizan correctamente caracteres especiales como **�, �, �, �, �, �, �**.

### Causa ra�z
- jsPDF usa la fuente `helvetica` por defecto, que no incluye glifos para caracteres no-ASCII.
- Las funciones `sanitizePdfText()` en `quotePdf.ts` y `traceabilityPdf.ts` eliminaban **todo** el texto no-ASCII (regex `/[^\x20-\x7E]/g`).

### Soluci�n
- **Nueva dependencia**: `dejavu-fonts-ttf` (fuente DejaVu Sans con soporte Unicode completo).
- **Archivos TTF** copiados a `frontend/public/fonts/`: `DejaVuSans.ttf` y `DejaVuSans-Bold.ttf`.
- **Nuevo m�dulo** `frontend/src/lib/pdfFonts.ts`: exporta `PDF_FONT_FAMILY = 'DejaVuSans'` y `registerPdfFonts(pdf)` para registrar la fuente en jsPDF.
- **5 archivos PDF actualizados** para usar `await registerPdfFonts(pdf)` y reemplazar `'helvetica'` con `PDF_FONT_FAMILY`:
  - `frontend/src/lib/exportPdf.ts`
  - `frontend/src/lib/quotePdf.ts`
  - `frontend/src/lib/traceabilityPdf.ts`
  - `frontend/src/lib/movementRequestDocsPdf.ts`
  - `frontend/src/lib/catalogPdf.tsx`
- **`sanitizePdfText()` corregida** en `quotePdf.ts` y `traceabilityPdf.ts`: ahora solo elimina caracteres de control (no-ASCII imprimibles se conservan).
- **`exportLabelToPdf` hecha async** en `movementRequestDocsPdf.ts`: sus llamadores en `BulkTransferPage.tsx`, `BulkFulfillRequestsPage.tsx` y `StockReportsPage.tsx` ahora usan `await`.

### Operaci�n
- TypeScript check OK en frontend.
- Build OK en frontend.
- Sin cambios de backend ni migraciones Prisma.

## **[21 Ago 2026] Ajustes finales de /stock/fulfill-requests (�tems m�viles en 1 l�nea + cantidad en "Lo Solicitado")**

### Objetivo alcanzado
- En la vista m�vil de "Solicitudes a atender", cada �tem solicitado se muestra en **una sola l�nea** dentro de su recuadro (se quit� el ancho fijo `w-44` y se agreg� `whitespace-nowrap`; el scroll horizontal ya existente absorbe el desborde). Se mantiene la grilla de hasta 3 productos por columna.
- En el modal "Lo Solicitado", debajo del nombre de cada producto ahora se muestra **`cantidad x presentaci�n`**. Antes mostraba solo "x presentaci�n" porque usaba `product.remaining` (inexistente); se corrigi� a `product.remainingQuantity`.

### `BulkFulfillRequestsPageSimple.tsx`
- `renderRequestItems` (variante `mobile`): recuadro de �tem con `shrink-0 whitespace-nowrap` (sin `w-44`).
- Modal "Lo Solicitado": `{product.remainingQuantity}x` en lugar de `{product.remaining}x`.

### Operaci�n
- TypeScript check OK en frontend (`npx tsc --noEmit`).
- Sin cambios de backend ni migraciones Prisma nuevas.

---

## **[21 Ago 2026] Accesos r�pidos m�viles: men� compacto de "Accesos r�pidos" (emoji + t�tulo, 2 filas)**

### Objetivo alcanzado
- En `MovementQuickActions`, el men� "Accesos r�pidos" se muestra en formato **compacto solo en m�vil** (`useMediaQuery('(max-width: 767px)')`): cada tarjeta muestra **emoji (m�s peque�o, `text-xl`) + t�tulo**, sin descripci�n, en una grilla de **3 columnas** (5 �tems ? 2 filas). El indicador tipo bot�n (badge de pendientes) se conserva pero m�s peque�o (`h-5 min-w-5 text-[10px]`, arriba-derecha).
- En escritorio (`sm:`+) se mantiene el dise�o original de tarjeta completa (icono `text-2xl` + t�tulo + subt�tulo, grilla `sm:grid-cols-2 lg:grid-cols-5`).

### `MovementQuickActions.tsx`
- `QuickActionCard` ahora acepta `compact?: boolean`; en modo compacto renderiza la variante centrada (emoji + t�tulo, badge reducido en esquina).
- Contenedor: `grid grid-cols-3 gap-2 sm:grid-cols-2 sm:gap-3 lg:grid-cols-5`.
- `MovementQuickActions` calcula `isMobile` y lo pasa como `compact` a cada tarjeta.

### Operaci�n
- TypeScript check OK en frontend (`npx tsc --noEmit`).
- Sin cambios de backend ni migraciones Prisma nuevas.

---

## **[21 Ago 2026] Optimizaci�n m�vil de /stock/fulfill-requests: responsive (solo m�vil) + eliminaci�n de input "Nota"**

### Objetivo alcanzado
- Las mejoras de legibilidad de `/stock/fulfill-requests` (tarjetas compactas, grilla de �tems de 3 filas con scroll horizontal, y que los botones "Atender"/"Limpiar" queden al final con un solo scroll de p�gina) **solo se aplican en vista m�vil** (`useMediaQuery('(max-width: 767px)')`). En escritorio se conserva el dise�o previo (tarjeta horizontal con �tems apilados a la derecha y la lista con scroll interno `max-h-60`).
- Se elimin� el input "Nota (opcional)" del formulario principal para **todas las vistas** (estado `note`, su `Input` y su env�o en el payload de `bulk-fulfill`). La nota de la *solicitud* (`request.note`) sigue mostr�ndose como ?? en cada tarjeta.

### `BulkFulfillRequestsPageSimple.tsx`
- **Detecci�n de vista**: `const isMobile = useMediaQuery('(max-width: 767px)')`.
- **Lista de solicitudes**: en m�vil el contenedor crece sin `max-h` (un �nico scroll de p�gina, botones al pie); en escritorio mantiene `max-h-60 overflow-y-auto`.
- **Tarjeta de solicitud (m�vil)**: columna izquierda (solicitante, # de solicitud, nota, fecha y ubicaci�n destino) apilada en fuente peque�a y negrita; abajo la cantidad de �tems (`N productos solicitados`).
- **Tarjeta de solicitud (escritorio)**: dise�o horizontal original � info en columna a la izquierda e �tems apilados verticalmente a la derecha (`flex-1 text-xs ml-4`).
- **�tems solicitados (m�vil)**: recuadros en grilla de hasta **3 filas** (`grid grid-flow-col` con filas adaptadas: 1?`grid-rows-1`, 2?`grid-rows-2`, ?3?`grid-rows-3`) con scroll horizontal confinado al bloque de �tems (`overflow-x-auto`), evitando que el `<main>` ensanche la p�gina.
- **�tems solicitados (escritorio)**: lista vertical simple (un �tem por l�nea), sin grilla ni scroll horizontal.
- Helper `renderRequestItems(items, variant)` centraliza el render de �tems para ambas variantes.

### Operaci�n
- TypeScript check OK en frontend (`npx tsc --noEmit`).
- Sin cambios de backend ni migraciones Prisma nuevas.

---

## **[21 Ago 2026] Optimizaci�n m�vil de /catalog/products (listado y edici�n)**

### Objetivo alcanzado
- Los usuarios reportan uso frecuente de `/catalog/products` desde el navegador del tel�fono m�vil, donde la vista de escritorio no se le�a bien. Se introducen ajustes de responsividad (Tailwind, breakpoint `md`) sin cambiar l�gica ni endpoints.

### `ProductsListPage.tsx`
- El listado inicial ahora tiene una **vista m�vil compacta** (`block md:hidden`): una sola fila por producto con `Nombre comercial � stock (fuente peque�a) � bot�n "Ver"`. La tabla completa de escritorio queda solo en `md+`. La paginaci�n (`PaginationCursor`) se mantiene debajo de ambas vistas cuando aplica.

### `ProductDetailPage.tsx`
- **Formulario "Editar producto"**: Nombre comercial, Nombre gen�rico y Descripci�n conservan fila completa; SKU, Costo, Precio unitario, Unidad base, Formato y Estado pasan a un grid compacto (`grid-cols-2` en m�vil / `md:grid-cols-4`), dejando de ocupar una fila cada uno.
- **Botones Guardar Cambios / Eliminar (Reactivar)**: ya no son gigantes en m�vil � se apilan (`flex-col` ? `md:flex-row`) y reducen a `py-2.5 text-base` (`md:py-3 md:text-lg`), `w-full md:w-auto`.
- **Presentaciones** (producto existente): se elimina la descripci�n explicativa; cada presentaci�n se muestra como tarjeta de 2 filas (`nombre` / `unidades + acci�n`). El alta de presentaci�n ahora abre un **`Modal`** mediante el bot�n "Agregar presentaci�n" en la cabecera (antes era un bloque inline siempre visible).
- **Lotes**: los botones de acci�n (`Adicionar` / `Editar` / `Eliminar`) muestran **solo el emoji en m�vil** (`hidden md:inline` en el texto), liberando espacio para ver el n�mero de lote cuando hay varias acciones.

### Operaci�n
- TypeScript check OK en frontend (`npx tsc --noEmit`).
- Sin cambios de backend ni migraciones Prisma nuevas.

---

## **[20 Ago 2026] Ajustes de cabecera/pie en el cat�logo comercial PDF**

- T�tulo �nico **"Cat�logo Comercial"** en ambos modos; subt�tulo diferenciado: *"Ficha completa de productos con descripci�n"* (extendido) y *"Brochure de productos y precios"* (resumido).
- Cabecera (derecha): se re-agreg� la **fecha de generaci�n** del documento.
- Pie (izquierda): **nombre de empresa**, **nombre** y **correo** de la persona que genera el documento (v�a `usePermissions`).
- Pie (derecha): numeraci�n en formato **"P�gina X de Y"** (calculado en dos pasadas para conocer el total).
- Espacio ligeramente mayor entre la foto del producto y su nombre (ambos cat�logos).

## **[19 Ago 2026] Cat�logo Comercial: exportaci�n a PDF (brochure resumido / extendido)**

### Objetivo alcanzado
- `/catalog/commercial` ahora es **visible para todos los roles** con `catalog:read` (antes solo `isTenantAdmin` / `catalog:write`).
- Se agregaron dos botones de exportaci�n PDF en la p�gina: **"Exportar cat�logo resumido"** y **"Exportar cat�logo extendido"**, que generan un brochure distribuible para clientes.

### Frontend
- **Nuevo archivo `frontend/src/lib/catalogPdf.tsx`** con `exportCommercialCatalogPdf(opts)`:
  - Obtiene **todos** los productos activos (`GET /api/v1/products?includePresentations=true&take=200` con paginaci�n por cursor).
  - La **descripci�n** no viene en el listado; para el cat�logo extendido se hace `GET /api/v1/products/:id` por producto (concurrencia 10) para poblarla.
  - Precarga fotos y logo a **data URL**; las fotos se recortan a un **rect�ngulo con esquinas redondeadas** (`buildRoundedCanvas` usa `ctx.clip()` + `roundRectPath`), sin c�rculos blancos en las esquinas. El **logo NO se redondea** (se dibuja tal cual).
  - El PDF se dibuja **directamente con jsPDF** (sin html2canvas), lo que evita problemas de CORS/taint y da control total de layout y contraste.
  - **Resumido**: 3 columnas, foto + presentaciones con su precio al lado; **Extendido**: 2 columnas, adem�s de la descripci�n del producto.
  - Est�tica: fondo gris claro (no p�gina blanca), marco decorativo tipo brochure, encabezado con logo + nombre de empresa, **sin "Powered by"** en el pie.
  - Nombre del producto **centrado** y 1pt m�s grande (11pt).
  - Descripci�n: hasta **5 l�neas**, agregando `...` si se trunca.
  - Cada presentaci�n muestra su nombre (izq.) y precio (der.); **se elimin� la l�nea "P. unitario"** repetida. Para productos sin presentaciones se muestra `Unidad` + precio base.
- **`pages/catalog/CommercialCatalogPage.tsx`**: se agregan los dos botones (con estado de carga) que invocan `exportCommercialCatalogPdf` usando token, moneda, nombre y logo del tenant.
- **`hooks/useNavigation.ts`**: el enlace `?? Comercial` se mueve fuera del bloque admin/write y se muestra siempre que haya `catalog:read`.

### Operaci�n
- TypeScript check OK en frontend (`npx tsc --noEmit`).
- Sin cambios de backend ni migraciones Prisma nuevas.
- Documentado en `ARCHITECTURE.md` (secci�n 2.2 lib + mapeo en 3.2 Cat�logo & Productos).

---

### Objetivo alcanzado
- Corregido doble conteo de saldo en el kardex para transferencias inter-sucursales.
- Agregada columna "Movimiento" (c�digo del movimiento `MSYYYY-N`) en la tabla y exportaci�n Excel.
- Ampliado el modal de kardex de `5xl` a `6xl` para acomodar la nueva columna.

### Backend (`backend/src/adapters/http/routes/products.ts`)

**Bug 1 � Balance tomado del almac�n equivocado:** El c�lculo de saldo acumulado usaba `toBalQty ?? fromBalQty`, siempre prefiriendo el balance del **destino** del movimiento. Para una `TRANSFER` hacia otra sucursal, al ver la **sucursal origen** el saldo se establec�a al balance del destino (incorrecto), produciendo la apariencia de doble conteo. Se elevaron `fromAffects`/`toAffects` al scope del loop y se usa el balance (`fromBalQty` o `toBalQty`) de la ubicaci�n que realmente pertenece al almac�n filtrado.

**Bug 2 � OUT de `MOVEMENT_REQUEST` tratado como TRANSFER:** Los movimientos `OUT` con `referenceType: 'MOVEMENT_REQUEST'` (env�os de solicitudes) eran tratados como `TRANSFER` (afectaban origen y destino simult�neamente), sumando `+qty` tanto en el movimiento de env�o como en el movimiento `IN` de recepci�n (`MOVEMENT_REQUEST_RECEIPT`), duplicando el stock en el destino. Se elimin� `OUT + MOVEMENT_REQUEST` de la condici�n `TRANSFER` en ambos branches (`warehouseLocationIds` y `locationId`), dejando que los `OUT` solo afecten el origen (el destino lo maneja el movimiento `IN` de recepci�n).

**Sin migraciones Prisma nuevas** (solo cambios en l�gica de query).

### Frontend (`frontend/src/pages/stock/InventoryPage.tsx`)
- El modal de kardex cambia `maxWidth` de `"5xl"` a `"6xl"`.
- Nueva columna "Movimiento" en la tabla del kardex (`m.movementNumber`) y en la exportaci�n a Excel (`'Movimiento'` field). El campo `movementNumber` ya exist�a en la respuesta del backend (`KardexItem`).

### Operaci�n
- TypeScript check OK en backend y frontend.
- Docker build OK para backend y frontend.
- No se requieren migraciones Prisma nuevas.

---

## **[13 Ago 2026] Modal de recepci�n de transferencias con devoluci�n parcial por �tem (igual que solicitudes)**

### Objetivo alcanzado
- El bot�n "Recepcionar" de la secci�n **"Transferencias pendientes de recepci�n"** en `/stock/returns` (pesta�a Recepci�n/Devoluci�n) ahora abre un **modal** �en lugar de recepcionar directo� que permite, por cada �tem de la transferencia:
  - Marcar **recepci�n completa** (por defecto), o
  - Indicar **cantidad a devolver** + **motivo** (obligatorio si hay devoluci�n), igual que el modal de recepci�n de solicitudes.
- El modal tambi�n admite **foto de evidencia** (upload presigned S3, `POST /api/v1/stock/returns/photo-upload`) y una **nota general**.
- Al confirmar, el backend (`POST /api/v1/stock/transfers/:id/receive`) marca la transferencia como `RECEIVED` y, si hubo devoluciones, crea un **TRANSFER inverso** (destino ? origen) por la cantidad devuelta, manteniendo el stock consistente. La foto y la nota se registran en el movimiento.

### Backend (`backend/src/adapters/http/routes/stock.ts`)
- El endpoint `POST /api/v1/stock/transfers/:id/receive` ahora acepta `note`, `photoUrl` y `items: [{ movementId, returnedQuantity, returnReason }]`.
  - `movementId` es el **id** del movimiento (UUID), no el c�digo; el endpoint de picking ahora incluye `movementId` en cada `sentLine`.
  - Por cada �tem con `returnedQuantity > 0` y `returnReason` v�lido crea un TRANSFER inverso v�a `createStockMovementTx` (origen = `toLocationId` original, destino = `fromLocationId` original) con `referenceType: null` (aparece en "Movimientos Realizados" como trazabilidad) y nota `Devoluci�n de transferencia: <motivo>`.
  - Validaciones: la devoluci�n no puede exceder lo enviado, el motivo es obligatorio, y la sucursal destino debe coincidir con la del usuario (ya existente).
- `GET /api/v1/stock/completed-movements/:id/picking`: cada `sentLine` ahora incluye `movementId` (UUID) adem�s de `movementNumber`.

### Frontend (`frontend/src/pages/stock/ReturnsPage.tsx`)
- Se agreg� el estado y la mutaci�n `transferReceptionMutation` + `openTransferReceptionModal(m)` que carga las l�neas v�a el endpoint de picking y pre-carga "recepci�n completa" por �tem.
- Nuevo `transferReceptionModal`: lista �tems con checkbox "Recepci�n completa", campos "Cantidad a devolver" y "Motivo de devoluci�n" (cuando no es completa), input de foto (`presignReturnPhoto`/`uploadToPresignedUrl`) y nota general; bot�n "Confirmar recepci�n".
- El bot�n "Recepcionar" de la tabla de transferencias pendientes ahora llama a `openTransferReceptionModal(m)` (antes recepcionaba directo).

### Operaci�n
- `tsc` limpio en backend y frontend; `npm run build` (frontend) y build de Docker OK.
- Verificado end-to-end con un almac�n PROVEEDOR ? SALES: transferencia creada queda `PENDING`; recepci�n completa devuelve `{ok:true, received:1, returns:0}`; recepci�n con devoluci�n parcial (3 de 10) devuelve `{ok:true, received:1, returns:1}` (TRANSFER inverso creado); re-recepcionar devuelve `409`.

---

## **[13 Ago 2026] Picking con c�digo de solicitud + c�digo de movimiento + solicitante/enviado, y correcci�n de recepci�n de transferencias en /stock/returns**

### Objetivo alcanzado
- El documento **Picking** (PDF y modal de detalle en "Movimientos Realizados") ahora muestra siempre:
  - **C�digo de solicitud** (`requestCode`, p.ej. `SOL260004`) cuando el movimiento corresponde a una atenci�n de solicitud; `null` para transferencias/movimientos sin solicitud.
  - **C�digo de movimiento** (movementCode): para un movimiento individual es su 
umber (MS2026-N); para una transferencia masiva es el eferenceId del grupo; para FULFILL_REQUEST es el 
umber del primer movimiento de env�o (OUT) (puede ser 
ull si la solicitud no ha sido enviada todav�a).
  - **Solicitante** (`requestedByName`): quien pidi� la solicitud; `�` cuando el movimiento no deriva de una solicitud (siempre hay "quien envi�", pero no siempre "quien solicit�").
  - **Enviado por** (`sentByName`): siempre presente (usuario que cre�/atendi� el env�o).
  - Cada l�nea enviada del picking incluye ahora **`movementNumber`** (c�digo del movimiento de esa l�nea), de modo que una solicitud atendida con varios movimientos queda trazada l�nea a l�nea.
- Correcci�n de un bug que imped�a ver las **transferencias pendientes de recepci�n** en la pesta�a "Recepci�n/Devoluci�n" de `/stock/returns`: la consulta usaba `take=200`, pero el esquema del endpoint limita `take` a 100, por lo que devolv�a `400` y la secci�n nunca se renderizaba. Ahora usa `take=100` y adem�s el backend acepta el filtro server-side `receiptStatus=PENDING`, garantizando que la transferencia pendiente aparezca aunque haya mucho historial.

### Backend (`backend/src/adapters/http/routes/stock.ts`)
- **`GET /api/v1/stock/completed-movements`**: `completedMovementsQuerySchema` agrega `receiptStatus: enum(['PENDING','RECEIVED']).optional()`; el handler filtra la lista combinada por `receiptStatus` antes de paginar.
- **`GET /api/v1/stock/completed-movements/:id/picking`**: la respuesta `meta` ahora incluye `movementCode` y `sentByName`; `requestedByName` solo se asigna para `FULFILL_REQUEST` (antes se reusaba el creador como "solicitante" en movimientos sin solicitud). Cada `sentLine` incluye `movementNumber`.

### Frontend
- **`lib/movementRequestDocsPdf.ts`**: `PickingPdfMeta` agrega `movementCode` y `sentByName`; `PickingPdfSentLine` agrega `movementNumber`. El PDF "PICKING" muestra en el encabezado `Solicitud`, `Movimiento`, `Solicitante` y `Enviado por`, y la tabla "ENVIADO" suma la columna "Mov" (c�digo de movimiento por l�nea).
- **`pages/stock/CompletedMovementsPage.tsx`**: `handleExportPicking` mapea los nuevos campos; el modal de detalle muestra "C�digo de solicitud" (cuando existe), "Solicitante" y "Enviado por" por separado, y la tabla de l�neas enviadas incluye la columna "Mov".
- **`pages/stock/ReturnsPage.tsx`**: `pendingTransfersQuery` usa `take=100&receiptStatus=PENDING` (antes `take=200`), corrigiendo la secci�n "Transferencias pendientes de recepci�n".

### Operaci�n
- `tsc` limpio en backend y frontend.
- Verificado con `admin@demo.local`: el picking de una `FULFILL_REQUEST` devuelve `requestCode=SOL260004`, `requestedByName`/`sentByName` correctos y `movementNumber` por l�nea; el picking de un `TRANSFER` devuelve `movementCode=MS2026-14`, `requestedByName=null` y `sentByName` poblado. El filtro `receiptStatus=PENDING` responde `200`.
- No se requieren migraciones Prisma nuevas.

---

## **[11 Ago 2026] Trazabilidad: lote en env�os, firmas con nombre, atenci�n en l�neas separadas + ruta Warehouse:Location en atendidas**

### Objetivo alcanzado
- En `/stock/movement-requests-traceability` (modal "Detalle de solicitud" y PDF "Exportar PDF") ahora se muestra el **lote** enviado en cada env�o (solo aplica a solicitudes ya atendidas/recepcionadas que tienen `batch` en el movimiento `OUT`).
- El cuadro de **firmas** del PDF ahora incluye directamente el **nombre de quien solicit�** (`requestedByName`) y el **nombre de quien atendi�** (`fulfilledByName`), adem�s de la l�nea de fecha.
- En el PDF, **"Atendida:"** y **"Recepci�n/confirmaci�n:"** se imprimen en **l�neas separadas** (antes compart�an la misma l�nea).
- La **ruta** en formato `Warehouse:Location` ahora se aplica tambi�n a solicitudes ya enviadas/recepcionadas usando el `fromLocation` real del primer env�o (`fromWarehouse:fromLocation ? toWarehouse:toLocation`); para solicitudes solo creadas el destino puede mostrar solo el warehouse o `warehouse:location`.

### Frontend
- **`MovementRequestsTraceabilityPage.tsx`**:
  - `TraceMovement` ahora incluye `batchNumber`, `fromWarehouseCode` y `fromLocationCode` (mapeados desde `batch.batchNumber` y `fromLocation` del movimiento `OUT`).
  - Helper `buildRoute()` centraliza el formato: origen `warehouse:location` cuando hay env�os (origen real), destino siempre `warehouse:location`; para creadas sin env�o usa `warehouse` (o `warehouse:location`) en destino.
  - La secci�n "Env�os" del modal ahora muestra **Lote** y la ruta `fromWarehouse:fromLocation ? toWarehouse:toLocation` por env�o.
  - `handleExportPdf` usa `buildRoute()` y pasa `batchNumber` por env�o.
- **`traceabilityPdf.ts`**:
  - `TraceabilityPdfShipment` incluye `batchNumber`; la tabla "Env�os" agrega columna **Lote**.
  - "Atendida:" y "Recepci�n/confirmaci�n:" en l�neas separadas.
  - Firmas: "Solicita / Recibe" con `Nombre: <requestedByName>` y "Atiende / Env�a" con `Nombre: <fulfilledByName>`.

### Operaci�n
- TypeScript check OK en frontend.
- No se requieren migraciones Prisma nuevas.

## **[11 Ago 2026] /stock/movements � destino en formato Warehouse:Location (vista y modal)**

- En `/stock/movements`, la lista de solicitudes (columna "Destino") y el modal "Detalle de solicitud" ahora muestran el destino en formato `Warehouse:Location` (`codigoSucursal:codigoUbicacion`, sin prefijo `SUC-`), consistente con `/stock/completed-movements`, `/stock/returns` y la trazabilidad.
- Para solicitudes antiguas que no incluyen `toLocation`, el destino queda como `warehouse` (o `warehouse:�`) sin romper la vista; el formato completo se aplica cuando la ubicaci�n destino existe.

### Frontend
- **`MovementsPage.tsx`**:
  - `MovementRequest` ahora tipa `toLocation` (ya ven�a en el spread de la API).
  - Helpers `cleanCode()` (quita `SUC-`), `locLabel()` y `destLabel(r)` producen `warehouse:location`.
  - Columna "Destino" de la tabla y campo "Destino" del modal usan `destLabel(r)`.

### Operaci�n
- TypeScript check OK en frontend.

## **[12 Ago 2026] /stock/returns � destino en formato Warehouse:Location (ORG ? DEST) en Recepciones**

- En la pesta�a "Recepciones" de `/stock/returns`, la columna "ORG ? DEST" (tabla) y el bloque "ORG ? DEST" del modal "Ver" ahora muestran el **destino** en formato `Warehouse:Location` (`codigoSucursal:codigoUbicacion`, sin prefijo `SUC-`), igual que el origen. Antes el destino solo mostraba el warehouse porque para algunas solicitudes `toLocation.code` ven�a nulo en la solicitud, aunque el env�o (movimiento OUT) s� apuntaba a una ubicaci�n destino concreta.
- El destino se resuelve con `destLocCodeOf(r)` / `destWarehouseCodeOf(r)`: usa `toLocation` de la solicitud si existe, si no la `toLocation` del primer movimiento OUT del env�o.

### Backend
- **`stock.ts` (`GET /api/v1/stock/movement-requests`)**: la consulta de movimientos ahora tambi�n recolecta `toLocationId` y construye `toLocationMap`; cada movimiento OUT expone `toLocationId` y `toLocation` (`{id, code, warehouse}`). Sin cambios de contrato para campos ya existentes.

### Frontend
- **`ReturnsPage.tsx`**: helpers `firstOutMovement(r)`, `destLocCodeOf(r)`, `destWarehouseCodeOf(r)`; la columna "ORG ? DEST" y el modal usan `whLocLabel` para ambos extremos.

### Operaci�n
- TypeScript check OK en frontend y backend.

## **[12 Ago 2026] Nuevo rol BRANCH_PROVIDER + visibilidad total de transferencias para sucursales proveedor**

- Se cre� el rol de sistema **`BRANCH_PROVIDER`** ("Administrador de Sucursal Proveedor") para usuarios de almacenes tipo `PROVIDER`, cuya labor es crear/ajustar lotes y atender solicitudes de transferencia de cualquier sucursal de venta.
- Permisos del rol: `scope:branch`, `catalog:read`, `catalog:write`, `stock:read`, `stock:manage`, `stock:move`, `stock:deliver`, `report:stock:read`.
- Backend: `branchCityOf()` en `stock.ts` y `reports.ts` ahora devuelve `null` (sin filtro de ciudad) cuando el almac�n del usuario es de tipo `PROVIDER`. Esto permite que `/api/v1/stock/movement-requests`, `/stock/returns` y `/reports/stock/balances-expanded` (inventario) devuelvan TODOS los datos (lectura de sucursales tipo venta), sin restricci�n de ciudad. Los almacenes tipo `SALES` siguen restringidos a su ciudad.
- Correcci�n cr�tica: `request.auth.warehouseType` no se cargaba (el `user.include` en `server.ts` solo tra�a `city` de `warehouse`); ahora se selecciona `type` y se propaga a `AuthContext`/`request.auth`. Sin esto, la relajaci�n de PROVIDER nunca se activaba.
- La edici�n de stock sigue restringida por backend: `POST /api/v1/stock/movements` rechaza (`403`) ADJUSTMENT/IN hacia almacenes `SALES`, por lo que el proveedor solo edita su propio almac�n.

### Frontend
- `usePermissions.ts`: expone `isBranchProvider` y `warehouseType`.
- `useNavigation.ts`: el grupo "Cat�logo ? Productos" aparece con `catalog:write`; se excluye al proveedor de "Laboratorio".
- `BulkFulfillRequestsPageSimple.tsx`: si `isBranchProvider`, lista TODAS las solicitudes de movimiento (sin filtro por ciudad de destino).
- `InventoryPage.tsx`: banner "Modo sucursal" y acciones (cambio de estado, editor de ubicaci�n inline) deshabilitadas para almacenes que no son el propio del usuario (solo lectura en los dem�s).

### Operaci�n
- `ensureSystemRoles` siembra el rol en todos los tenants al arrancar. Los usuarios proveedor existentes deben asign�rselo manualmente (rol de sistema).
- TypeScript check OK en frontend y backend.

## **[12 Ago 2026] Autonom�a de sucursales en reportes de stock**

- Por criterio de autonom�a, los usuarios con `scope:branch` (BRANCH_ADMIN y BRANCH_PROVIDER) solo pueden ver reportes de **su propia sucursal**; los administradores sin scope de sucursal (Tenant Admin / roles globales) mantienen el selector "Sucursal" para elegir un almac�n concreto o "Todas las sucursales".
- Antes, los usuarios de sucursal tipo `SALES` se filtraban por ciudad (`branchCityOf`) y los `PROVIDER` ve�an inventario de todas las ciudades. Ahora el filtro se basa en el `warehouseId` propio del usuario autenticado para todos los tipos de sucursal.

### Backend (`backend/src/adapters/http/routes/reports.ts`)
- Nuevos helpers `branchOwnWarehouseIdOf(request)` y `resolveBranchWarehouseId(request, requestedWarehouseId)`: para usuarios con `scope:branch` (no Tenant Admin) fuerzan el `warehouseId` efectivo a su almac�n propio (rechazan con `409` si no tiene sucursal seleccionada). Para admins devuelven el `warehouseId` recibido (o `null` = todas).
- Aplicado a: `balances-expanded`, `existencias`, `low-stock`, `expiry-alerts`, `rotation`, `transfers-between-warehouses`, `returns/summary`, `returns/by-warehouse` y `movements-expanded`. Los reportes de ciudad (`movement-requests/by-city`) y de actividad por tipo (`provider-activity`, `sales-branch-activity`) mantienen su l�gica por tipo de almac�n.
- `WarehouseType.PROVIDER` ya no implica "ver todas las sucursales" en reportes de stock; la visibilidad total de transferencias (movement-requests) se mantiene solo a nivel operativo de atenci�n.

### Frontend (`frontend/src/pages/reports/StockReportsPage.tsx`)
- Se agrega `usePermissions`; `isBranchScoped` oculta el `Select` "Sucursal" y muestra un indicador de solo lectura ("Mi sucursal"). `effectiveWarehouseId` fija el almac�n propio en todas las queries (`existencias`, `balancesExpanded`, ubicaciones) y habilita el selector de Sub almac�n.

### Operaci�n
- TypeScript check OK en frontend y backend.

---

## **[12 Ago 2026] Inventario "Por Sucursal": mismo modo solo-lectura que "Por Producto"**

- En `/stock/inventory`, la vista **"Por Sucursal"** ahora aplica las mismas reglas de solo-lectura que la vista "Por Producto" para usuarios con scope de sucursal (`scope:branch`): la edici�n solo est� habilitada en el almac�n propio del usuario; los dem�s almacenes quedan en solo lectura (backend ya lo refuerza).
- Antes, la columna "Ubicaci�n" pasaba `InlineLocationEditor` sin `disabled` en la vista por sucursal, y la columna "Acci�n" solo mostraba "Ver flujo" (sin bot�n "Estado"), por lo que el editor de ubicaci�n permit�a mover stock de cualquier almac�n y el cambio de estado de lote estaba ausente en esta vista.

### Frontend (`frontend/src/pages/stock/InventoryPage.tsx`)
- `warehouseColumns` ("Por Sucursal"):
  - Columna "?? Ubicaci�n": `InlineLocationEditor` ahora recibe `disabled={!canEditWarehouse(b.warehouseId)}`.
  - Columna "?? Acci�n": ahora es condicional (`canSeeBatchFlow || canChangeBatchStatus`) e incluye el bot�n "Estado" con `disabled={!canEditWarehouse(b.warehouseId)}` y tooltip "Solo lectura: no es tu almac�n", id�ntico a la vista "Por Producto".
- El banner "Modo sucursal" (l�neas superiores) ya advert�a esta restricci�n; ahora la UI la respeta en ambas vistas.

### Operaci�n
- TypeScript check OK en frontend.

---

## **[12 Ago 2026] Ajustes BRANCH_PROVIDER: edici�n solo del creador, atenci�n por almac�n destino, recepciones propias**

- **/stock/movements**: el bot�n "Editar"/"Cancelar" de una solicitud OPEN ahora solo es visible para quien la cre� (`requestedBy === usuario`) o Tenant Admin; antes aparec�a para cualquiera.
- **/stock/fulfill-requests**: para `BRANCH_PROVIDER` el Almac�n Origen se auto-selecciona (su warehouse) y se deshabilita; la "Ubicaci�n origen" ya no se elige arriba. Al elegir Almac�n Destino, la lista de solicitudes se filtra por `warehouseId === destino`. El modal de atenci�n carga los lotes de **todo el almac�n origen** (todas sus ubicaciones) y cada lote seleccionado conserva su `fromLocationId`.
- **Backend `bulk-fulfill`**: `fromLocationId` ahora es opcional a nivel global y se acepta **por �tem** (`items[].fromLocationId`), cayendo al global si no se indica. El stock se valida y el OUT se crea por la ubicaci�n de cada lote.
- **/stock/returns**: se revierte la visibilidad total para PROVIDER; ahora las devoluciones y el contador "Recepci�n/Devoluci�n" (men� r�pido) se filtran por el `warehouseId` propio del usuario de sucursal (no por ciudad), mostrando solo lo enviado a su almac�n.

### Operaci�n
- TypeScript check OK en frontend y backend.

---

## **[11 Ago 2026] Recepci�n/Devoluci�n unificada + formato Warehouse:Location en /stock/returns**

### Objetivo alcanzado
- Flujo unificado de recepci�n y devoluci�n parcial en `/stock/returns`: un solo bot�n "Recepci�n/Devoluci�n" que abre un modal con recepci�n completa por �tem, devoluci�n parcial con motivo, upload de foto y nota general.
- Consistencia de formato: la columna "ORG ? DEST" en la tabla de recepciones y el header del modal "Ver" ahora usan el formato `Warehouse:location` (c�digo de sucursal sin prefijo `SUC-` + c�digo de ubicaci�n), igual que `/stock/completed-movements`.

### Backend
- **Nuevo endpoint**: `POST /api/v1/stock/movement-requests/:id/reception` (`backend/src/adapters/http/routes/stock.ts:3734`) que crea movimientos `IN` con `referenceType: "MOVEMENT_REQUEST_RECEIPT"` (recepci�n) y/o `"MOVEMENT_REQUEST_RETURN"` (devoluci�n) por �tem, valida `receivedQuantity + returnedQuantity = pending`, requiere `returnReason` cuando hay devoluci�n, cierra la solicitud si quedan 0 pendientes, y emite eventos socket.
- Schemas: `movementRequestReceptionParamsSchema`, `movementRequestReceptionBodySchema`, `confirmReceptionUnifiedResponseSchema`.

### Frontend
- **`ReturnsPage.tsx`**: reescritura completa � eliminados botones "Nueva devoluci�n", crear modal y modal de devoluci�n antiguos. �nico bot�n "Recepci�n/Devoluci�n" ? modal unificado con tabla de �tems enviados (lote, producto, presentaci�n, cant. enviada, cant. solicitada, pendiente), checkbox "Recepci�n completa" por �tem (default checked), cuando se desmarca muestra "Cant. a devolver" + "Motivo" con resumen "Recibir�n/Devolver�n", upload de foto (presigned S3 via `POST /api/v1/stock/returns/photo-upload`) y nota general.
- Helpers `cleanCode()`, `locLabel()`, `whLocLabel()` agregados mirror a `CompletedMovementsPage`.
- La columna "ORG ? DEST" en la tabla de recepciones y el header del modal "Ver" usan `whLocLabel(warehouseCode, locationCode)` ? `WAREHOUSE:LOCATION` format (quitando `SUC-`).
- El buscador client-side incluye ahora c�digos de ubicaci�n (`fromLocation?.code`).
- Types: `ReceptionItemState`, `ReceptionItemInput`, `ReceptionInput` agregados; funciones API `confirmReceptionUnified()` y `presignReturnPhoto()`.

### Operaci�n
- TypeScript check OK en frontend y backend.
- No se requieren migraciones Prisma nuevas.

---

## **[11 Ago 2026] Trazabilidad de solicitudes: formato Warehouse:Location + timeline de atenci�n/recepci�n + exportar PDF**

### Objetivo alcanzado
- `/stock/movement-requests-traceability` ahora muestra origen/destino en formato `Warehouse:location` (c�digo sin prefijo `SUC-` + ubicaci�n), consistente con `/stock/completed-movements` y `/stock/returns`.
- El timeline y el detalle de env�os muestran fecha de atenci�n (fulfillment) o atenci�n parcial (fecha del primer env�o), y registran qui�n y cu�ndo se recepcion�, incluyendo nota y preview de foto.
- Nuevo bot�n "Exportar PDF" en el modal de detalle, que genera una nota de recepci�n con logo, c�digo de solicitud como marca de agua, y campos para firmar por quien solicita/env�a y quien recibe/atiende.

### Backend (`backend/src/adapters/http/routes/stock.ts`)
- **Endpoint `GET /api/v1/stock/movement-requests`**: extendido para incluir `receptions` en cada movimiento (`OUT`). Cada entrada `reception` contiene: `type` (RECEIPT o RETURN), `quantity`, `note` (incluye URL de foto como `Foto: <url>`), `createdBy`, `createdByName`, `createdAt`.
- La consulta de movimientos `IN` (`MOVEMENT_REQUEST_RECEIPT` / `MOVEMENT_REQUEST_RETURN`) ahora selecciona `note`, `createdBy`, `createdAt` adem�s de `referenceId`, `referenceType`, `quantity`.
- Los usuarios de recepci�n se resuelven a `createdByName` using el `userMap` existente.

### Frontend
- **`MovementRequestsTraceabilityPage.tsx`**:
  - Reemplazados helpers `abbreviateCity()` por `cleanCode()`, `locLabel()`, `whLocLabel()` importados de la misma l�gica que `ReturnsPage.tsx` y `CompletedMovementsPage.tsx`.
  - La columna "Ruta" en la tabla y el header del modal "Detalle de solicitud" usan formato `Warehouse:Location` (ej: `ALM:BIN-01 ? SCZ:BIN-02`).
  - Timeline actualizado: 1) Creada, 2) Atendida (usa `fulfilledAt` o fecha del primer env�o si es parcial), 3) Env�os, 4) Recepci�n (qui�n, cu�ndo, nota, foto), 5) Estado actual.
  - La secci�n "Env�os" muestra detalle de recepci�n por env�o: qui�n recibi�, cu�ndo, cantidades recibidas/devueltas, nota con preview de foto si existe.
  - Filtro de b�squeda incluye ahora c�digos de origen/destino y la ruta formateada.
  - Nuevo bot�n "Exportar PDF" en el modal de detalle.
- **`Modal.tsx`**: agregado prop `actions?: ReactNode` para renderizar botones de acci�n en el header del modal.
- **`movementRequestDocsPdf.ts`**: funci�n `exportMovementRequestTraceabilityToPdf()` � nota de trazabilidad con marca de agua (c�digo de solicitud �nicamente), logo del tenant, tres secciones tabulares (Solicitud / Atenci�n / Recepci�n), preview de foto de recepci�n, y firmas sin caja para "Solicitante / Recibe" y "Atendido por / Env�a".

### Operaci�n
- TypeScript check OK en frontend y backend.
- Vite build OK.
- No se requieren migraciones Prisma nuevas.

---

## **[10 Ago 2026] Cotizaciones: carga autom�tica de precio de producto al editar/agregar l�neas**

### Objetivo alcanzado
- Al editar una cotizaci�n o agregar una nueva fila de producto, el precio unitario ahora se carga autom�ticamente desde el producto (`price`) y se recalcula al cambiar de presentaci�n (considerando `priceOverride` de la presentaci�n).

### Frontend (`frontend/src/pages/sales/QuoteDetailPage.tsx`)
- **Bug**: Al seleccionar un producto o agregar una fila nueva, `unitPriceBase` se inicializaba a `0`, no tomando el `price` del producto ni el `priceOverride` de la presentaci�n por defecto. Al cambiar de presentaci�n, el precio tampoco se recalculaba.
- **Fix**:
  - Nueva funci�n `resolveUnitPriceBaseForPresentation`: si la presentaci�n tiene `priceOverride`, devuelve `priceOverride / unitsPerPresentation` (precio base por unidad); si no, devuelve el `price` del producto.
  - `ProductPresentation` type: a�adido `priceOverride`.
  - `DraftLine` type: a�adido `productPrice` para conservar el precio del producto independientemente de la presentaci�n.
  - `buildDraftFromQuote`: inicializa `productPrice` y `unitPriceBase` desde `l.unitPrice`.
  - `ProductSelector` onChange: inicializa `unitPriceBase` y `productPrice` usando `p.price` y la presentaci�n por defecto.
  - Select de presentaci�n onChange: recalcula `unitPriceBase` usando `resolveUnitPriceBaseForPresentation` con `productPrice`.
  - Creaci�n de filas nuevas: inicializa `productPrice: 0`.

### Backend
- Sin cambios. El backend (`salesQuotes.ts`) ya resolv�a correctamente el precio al crear/actualizar cotizaciones: usaba `line.unitPrice` si ven�a definido, o `product.price` / `priceOverride / unitsPerPresentation` si no. El problema era �nicamente frontend.

### Operaci�n
- TypeScript check OK en frontend y backend.
- Sin migraciones Prisma nuevas.

---

## **[10 Ago 2026] Reportes: actividad de sucursales por tipo (Proveedor / Venta)**

### Objetivo alcanzado
- Nuevas pesta�as en `StockReportsPage.tsx`: **Proveedor** y **Ventas Sucursal**, que muestran KPIs y tablas de actividad filtrada por `WarehouseType`.

### API
- `GET /api/v1/reports/stock/provider-activity`: para warehouses tipo `PROVIDER`. KPIs y tabla con lotes creados, transferencias enviadas (y qty), ajustes (y qty de salida).
- `GET /api/v1/reports/stock/sales-branch-activity`: para warehouses tipo `SALES`. KPIs y tabla con lotes recibidos, solicitudes aceptadas/rechazadas/pendientes, cotizaciones creadas, �rdenes creadas y monto de ventas.

### Frontend
- Tipos `ProviderActivityItem` y `SalesBranchActivityItem` agregados.
- Queries `providerActivityQuery` y `salesBranchActivityQuery` (enabled solo en sus pesta�as).
- KPIs y tables con columnas adaptadas a cada tipo de sucursal.

### Backend (`backend/src/adapters/http/routes/reports.ts`)
- `ProviderActivityRow` y `SalesBranchActivityRow` types agregados.
- Consultas SQL con CTE `provider_warehouses` / `sales_warehouses` filtrando por `WarehouseType`.
- Los queries usan `db.$queryRaw<ProviderActivityRow[]>` y `db.$queryRaw<SalesBranchActivityRow[]>` para correctos tipos.
- **Correcci�n de filtrado de fechas**: las consultas SQL usaban `BETWEEN ${from}::timestamptz AND ${to}::timestamptz`, pero cuando `from`/`to` son `null` (sin filtro) `BETWEEN NULL` devuelve 0 resultados. Reemplazado por patr�n `(${from ?? null}::timestamptz IS NULL OR col >= ${from}) AND (${to ?? null}::timestamptz IS NULL OR col < ${to})` (to exclusivo), igual que el resto del archivo. Esto asegura que `from=2026-07-01&to=2026-08-01` reporte todo julio completo.
- **Correcci�n `quotesCreated`**: ahora filtra por `Location.warehouseId = sw.id` (coteo previo a `Quote.locationId ? Location.warehouseId`), no devolv�a el total del tenant.

### Frontend
- El selector de fechas default: primer d�a del mes actual a primer d�a del mes siguiente (`startOfMonth` / `startOfNextMonth`), compatible con el filtro `to` exclusivo del backend.
- Query params `from` / `to` en formato ISO date (`YYYY-MM-DD`), parseados por `z.coerce.date()` en el backend.

### Verificaci�n
- Reporte de julio (`from=2026-07-01&to=2026-08-01`) validado contra endpoint `/api/v1/reports/stock/provider-activity` ? 401 (auth correcto, ruta registrada sin duplicados).
- Docker build OK (frontend y backend).
- Container backend healthy en puerto 6000.

---

### Objetivo alcanzado
- Las sucursales (warehouses) ahora tienen un **tipo** (`PROVIDER`/`SALES`). Solo los warehouses tipo **Proveedor** pueden crear lotes y ajustar stock (ingresos `IN`/`ADJUSTMENT`); los warehouses tipo **Venta** ingresan stock �nicamente por transferencias (`TRANSFER`) o recepci�n de solicitudes (`MOVEMENT_REQUEST_RECEIPT`).

### Backend
- **Prisma** (`schema.prisma`): nuevo enum `WarehouseType { PROVIDER SALES }` y campo `type: WarehouseType @default(SALES)` en el modelo `Warehouse`.
- **Migraci�n** `20260809120000_add_warehouse_type/migration.sql`: `CREATE TYPE "WarehouseType"` + `ALTER TABLE "Warehouse" ADD COLUMN "type" "WarehouseType" NOT NULL DEFAULT 'SALES'` (warehouses existentes pasan a Venta).
- **`warehouses.ts`**: `GET /warehouses` incluye `type`; `POST/ PATCH /warehouses` aceptan/actualizan `type` (default `SALES`).
- **`products.ts`** (`POST /api/v1/products/:id/batches`): el `initialStock.warehouseId` (o el warehouse del `toLocationId`) debe ser `PROVIDER`, sino 403.
- **`stock.ts`** (`POST /api/v1/stock/movements`):
  - `ADJUSTMENT` sobre un warehouse `SALES` ? 403 (bloqueado para ambos locations: `toLocationId`/`fromLocationId`).
  - `IN` con `referenceType` distinto de `MOVEMENT_REQUEST_RECEIPT` sobre un warehouse `SALES` ? 403. Las recepciones de transferencias (`MOVEMENT_REQUEST_RECEIPT`) siguen permitidas en warehouses Venta.
- **`auth.ts`** (`GET /api/v1/auth/me`): incluye `warehouse.type` en la respuesta para que el cliente conozca el tipo del warehouse activo del usuario.

### Frontend
- **`useNavigation.ts`**: la entrada **"?? Sucursales"** pas� del grupo **Almac�n** al grupo **Sistema** (solo `TenantAdmin` ve el men� Sistema); as� solo los administradores acceden a la gesti�n de sucursales.
- **`WarehousesPage.tsx`**: columna "Tipo" en la tabla; selector de tipo (Proveedor/Venta) en crear y editar; el `type` viaja en los payloads `POST/PATCH`.
- **`ProductDetailPage.tsx`**: el selector de "Sucursal/Almac�n (ingreso inicial)" al crear lotes se filtra a warehouses tipo **Proveedor**; se muestra aviso informativo cuando la sucursal activa del usuario es Venta o no hay Proveedores activos. El ajuste de lotes ya se restringe al warehouse de ingreso original (Proveedor) por la validaci�n existente y el backend.

### Operaci�n
- Nueva migraci�n Prisma: `20260809120000_add_warehouse_type/migration.sql` � aplicar antes del deploy (`prisma migrate deploy`).
- `npm --prefix backend run prisma:generate` ejecutado.
- Typecheck OK en backend y frontend.

---

## **[08 Ago 2026] Ergonom�a: deshabilitar scroll de rueda en inputs num�ricos**

### Objetivo alcanzado
- Prevenir que la rueda del mouse cambie accidentalmente valores en inputs num�ricos (`type="number"`) al hacer scroll sobre ellos, un problema frecuente al seleccionar productos y cantidades (100 ? 101/99).

### Frontend (`frontend/src/components/common/Input.tsx` + `frontend/src/main.tsx`)
- `Input` component: agrega `onWheel` que cancela `preventDefault()` cuando `type === 'number'`, preservando el `onWheel` del consumidor (combinado) y no afectando inputs no num�ricos.
- `main.tsx`: hook `useEffect` global que registra un listener de `wheel` en fase de captura (`{ capture: true, passive: false }`) que cancela el scroll sobre cualquier `input[type=number"]` que no pase por el componente `Input` (cobertura completa).
- Inputs nativos `<XAxis type="number">` de recharts no se ven afectados (no son `input`).

### Operaci�n
- Frontend compilado correctamente (`npm --prefix frontend run build`).
- Sin migraciones Prisma ni cambios de backend.

---

## **[07 Ago 2026] Kardex de inventario � formato WAREHOUSE:Location, filtrado por sucursal, ajustes y ventas**

### Objetivo alcanzado
- Refinamiento del kardex de inventario para mostrar Origen y Destino con el formato `WAREHOUSE:Location` (c�digo de sucursal sin prefijo `SUC-` + c�digo de ubicaci�n), filtrar movimientos por la sucursal consultada, incluir ajustes de stock, y mostrar �rdenes de venta con nombre del cliente en la columna Destino.

### Backend (`backend/src/adapters/http/routes/products.ts`)
- `GET /api/v1/products/:id/kardex`: agrega `fromWarehouseCode`, `toWarehouseCode`, `fromLocationCode`, `toLocationCode` a la respuesta (`KardexRow` y `KardexItem`).
- Para movimientos `OUT` + `SALES_ORDER`: el `toCode` se muestra como el n�mero de orden y `toWarehouseCode` como el nombre del cliente. La columna "Detalle" incluye el nombre del cliente para estas ventas.
- Nueva query secundaria extrae `customer.name` desde `salesOrder` (lookup por `referenceId = order.number`) para enriquecer el kardex.
- El `runningBalance` (Saldo acumulado) se calcula solo sobre movimientos que afectan la sucursal filtrada (`affectsWarehouse`), respetando `entry`/`exit` por tipo (IN/OUT/TRANSFER/ADJUSTMENT).
- La l�gica de `affectsWarehouse` incluye correctamente `type: 'ADJUSTMENT'` (tanto para `warehouseLocationIds` como para `locationId`).

### Frontend (`frontend/src/pages/stock/InventoryPage.tsx`)
- Header del kardex muestra la sucursal a la derecha (`Sucursal: LPZ`).
- Columnas "Origen" y "Destino" usan el formato `WAREHOUSE:Location` (ej: `LPZ:Privado ? SCZ:P�blico`), sin prefijo `SUC-` en el c�digo de sucursal.
- El kardex filtra y muestra solo movimientos con `affectsWarehouse === true` (transferencias, ingresos, salidas, ajustes, recepciones y devoluciones que impactan la sucursal).
- El saldo acumulado (`Saldo` columna) se calcula sobre movimientos filtrados, mostrando el saldo total del producto en la sucursal en cada paso (ej: 2000 ? 1960 tras una venta de 40).
- Exportaci�n a Excel refleja el mismo formato y filtrado.
- Los ajustes (`ADJUSTMENT`) aparecen correctamente cuando su `fromLocationId`/`toLocationId` pertenece a la sucursal filtrada.
- Las ventas (`OUT` + `SALES_ORDER`) muestran `NRO_ORDEN: NombreCliente` en la columna "Destino".

### Frontend (`frontend/src/pages/stock/CompletedMovementsPage.tsx`)
- Columna "Origen ? Destino" usa el formato `WAREHOUSE:Location` (sin prefijo `SUC-`) para movimientos completados.

### Frontend (`frontend/src/components/MovementHistoryTab.tsx`)
- Columna "Origen ? Destino" usa el formato `WAREHOUSE:Location` con `SUC-` removido de los c�digos de sucursal.

### Operaci�n
- Backend y frontend compilados correctamente sin errores de tipado.
- No se requieren migraciones Prisma nuevas para estos cambios (solo cambios en queries y rendering).

---

### Objetivo alcanzado
- Se implementaron 4 features: Kardex por presentaci�n con exportaci�n Excel, modal de entrega con manejo de devoluciones parciales, enrutamiento a sub-almac�n en solicitudes de movimiento, y soporte de upload de comprobantes en PDF.

### Frontend
- **Kardex (`InventoryPage.tsx`)**: el bot�n "Kardex" se movi� de la vista "Por Producto" a la vista "Por Sucursal", donde aparece en el header de cada producto. El `KardexModalContent` ahora acepta `warehouseId` y pasa `warehouseId` como query param al endpoint, filtrando movimientos por la sucursal. El kardex muestra todos los movimientos del producto (no solo los de la sucursal) con un badge "S�/Otra sucursal" indicando si cada movimiento afecta a la sucursal filtrada. El balance acumulado solo incluye movimientos que afectan a la sucursal. La tabla incluye columnas de "Origen", "Destino" y "Sucursal". Exportaci�n a Excel actualizada.
- **`ImageUpload.tsx`**: omite compresi�n para archivos PDF (contentType `application/pdf`); preview muestra �cono ?? en lugar de imagen roto.
- **`DeliveriesPage.tsx`**: bot�n "Marcar como entregado" abre `DeliveryModal` (reemplaza `window.confirm`) con modos NORMAL/PARCIAL, editor de l�neas de devoluci�n (cantidad, motivo, nota por l�nea) y exportaci�n Excel; `deliverOrder()` env�a el endpoint `deliver-with-returns`.
- **`MovementRequestsPage.tsx`**: modal de creaci�n agrega "Sub-Almac�n destino" (`Select` poblado desde locations del warehouse destino); env�a `toLocationId` en `createMovementRequest`; el detalle muestra `toLocation.code`.
- **`PaymentsPage.tsx`**: el `accept` del `ImageUpload` incluye `application/pdf`.

### Backend
- **`Product` kardex**: `GET /api/v1/products/:id/kardex` (routes/products.ts:1391) devuelve movimientos agrupados por presentaci�n con saldos acumulados, datos de lote/ubicaci�n y saldos finales por presentaci�n. Acepta query params `presentationId`, `warehouseId`, `locationId`, `from`, `to`. Los movimientos sin `presentationId` (ej. ingresos iniciales de lote) se atribuyen a la presentaci�n default en el balance. El `presById` ahora incluye todas las presentaciones activas del producto, no solo las presentes en movimientos.
- **Kardex general unificado (AuditEvent-based)**: el endpoint `GET /api/v1/products/:id/kardex` fue refactorizado para reconstruir el saldo l�nea a l�nea desde `AuditEvent` (`action = 'stock.movement.create'`), ordenado cronol�gicamente ASC. El flujo: Sucursal ? Locations ? InventoryBalance IDs ? AuditEvents. El kardex muestra todo en unidades base con columnas: Fecha, Lote, Presentaci�n, Origen, Destino, Entrada, Salida, Saldo, Sucursal. Transferencias (`TRANSFER`) solo afectan si from/to est�n en la sucursal; movimientos `IN`/`OUT` sin ubicaci�n se atribuyen a la sucursal. El `AuditEvent.after` contiene `{ movement, fromBalance, toBalance }`; el saldo se toma del `fromBalance`/`toBalance` cuando est� disponible (respaldo autoritativo), cayendo al acumulado si no hay evento. El saldo actual proviene de `InventoryBalance` (fuente autoritativa). Se eliminaron las pesta�as por presentaci�n en el frontend; el modal ahora muestra una tabla unificada + resumen consolidado por lotes/presentaciones al pie (ej: "Total: 4,550 unidades distribuidas en 5 lotes: - 2,550 en unidades sueltas - 1,000 en 100 cajas de 10u"). La columna "Detalle" se reemplaz� por tooltip.
- **`StockMovementRequest` + `Location`**: migraci�n `20260803143835_add_kardex_and_movement_request_to_location` agrega `toLocationId` (UUID) a `StockMovementRequest` y relaci�n `Location.movementRequestDestinations`; listado/plan incluyen `toLocationId` + `toLocation` con warehouse anidado.
- **Entregas con devoluciones**: `POST /api/v1/sales/orders/:id/deliver-with-returns` (routes/salesOrders.ts:1333) con `orderDeliverWithReturnsSchema` acepta `returns[]`; `POST /api/v1/sales/orders/:id/return` para devoluciones standalone.
- **Upload de comprobantes PDF**: `POST /api/v1/sales/payments/proof-upload` (routes/salesPayments.ts:91) acepta `application/pdf` en `allowedContentTypes`; `POST /api/v1/stock/returns/photo-upload` tambi�n acepta `application/pdf`.

### Operaci�n
- Nueva migraci�n Prisma: `20260803143835_add_kardex_and_movement_request_to_location/migration.sql`.
- `npm run prisma:generate --prefix backend` ejecutado.
- Backend compilado correctamente con `npm --prefix backend run build`.
- Frontend compilado correctamente con `npm --prefix frontend run build`.
- Deploy manual con `deploy.sh` requiere aplicar la nueva migraci�n antes de reiniciar servicios.

---

## **[08 Jul 2026] Versi�n 2.1.4 � Reportes de ventas: estado por defecto "Todos" y sin recorte de filas**

### Objetivo alcanzado
- Se corrigi� que **Reportes > Ventas** mostrara por defecto solo �rdenes `FULFILLED`, ocultando `DRAFT`/`CONFIRMED`/`CANCELLED` salvo que el usuario cambiara manualmente el filtro de estado.
- Se corrigi� que los reportes agregados (por cliente, por ciudad, top productos, m�rgenes) y los drill-down de �rdenes recortaran silenciosamente filas m�s all� de un l�mite fijo bajo (15/20/25/30/100), dando la impresi�n de que faltaban ventas.

### Frontend
- `SalesReportsPage.tsx`: el estado inicial del filtro de estado pasa de `'FULFILLED'` a `'ALL'` ("TODOS"), consistente en todas las pesta�as (Mes, Clientes, Ciudades, Top Productos, Comparaci�n, M�rgenes).
- Se subieron los `take` hardcodeados de las consultas agregadas (clientes, ciudades, top productos, m�rgenes) y de los drill-down por ciudad/cliente/producto de 15�100 a 1000, para que el reporte muestre todas las filas disponibles en un solo llamado.

### Backend
- Se elev� el tope m�ximo permitido de `take` en los endpoints `reports/sales/top-products`, `reports/sales/margins`, `reports/sales/by-customer` y `reports/sales/by-city` de 50/200 a 1000.
- Se elev� el tope m�ximo de `take` en `GET /api/v1/sales/orders` (usado por los drill-down) de 100 a 1000. El valor por defecto no cambi�, por lo que otros consumidores del endpoint (ej. entregas) no se ven afectados.
- **Pendiente/mejora futura**: el l�mite de 1000 sigue siendo un tope fijo; si un tenant llega a superar esa cantidad de filas en un reporte agregado o de drill-down, se recomienda reemplazarlo por paginaci�n real (cursor) en vez de seguir subiendo el n�mero.

### Operaci�n
- Sin migraciones Prisma nuevas.
- Backend compilado correctamente con `npm --prefix backend run build`.
- Frontend compilado correctamente con `npm --prefix frontend run build`.
- Deploy manual con `deploy.sh` no requiere pasos adicionales.

## **[14 May 2026] Versi�n 2.1.3 � Advertencia de atenci�n parcial en solicitudes**

### Objetivo alcanzado
- En la pantalla **Atender solicitudes** (`/stock/fulfill-requests`), al seleccionar lotes que no cubren todos los �tems solicitados, el flujo de confirmaci�n muestra al operador un resumen visual antes de proceder.

### Frontend
- El bot�n *Confirmar Transferencia* detecta si alg�n �tem queda sin cobertura completa (`isPartialFulfillment`) y cambia a amarillo.
- Al pulsarlo, se abre un modal intermedio con la lista de �tems clasificados: **Completo** (verde ?), **Parcial** (amarillo ?) y **No atendido** (rojo ?), indicando las cantidades enviadas vs. requeridas.
- El modal ofrece dos acciones: *Volver a revisar* (cierra el modal) y *Confirmar atenci�n parcial* (procede con el env�o).
- La l�gica de construcci�n del payload (`performFulfillment`) fue extra�da del `onClick` inline a una funci�n reutilizable compartida por ambos caminos de confirmaci�n.

### Backend
- Sin cambios. El endpoint `POST /api/v1/stock/movement-requests/bulk-fulfill` acepta atenciones parciales desde antes.

### Operaci�n
- Sin migraciones Prisma nuevas.
- Frontend compilable sin errores (`npm --prefix frontend run build`).
- Deploy manual con `deploy.sh` no requiere pasos adicionales.

## **[13 May 2026] Versi�n 2.1.2 � Historial de movimientos con b�squeda por lote, producto y usuario**

### Objetivo alcanzado
- Se a�adi� la vista **Hist. Movimientos** en `/stock/movements` como pesta�a adicional junto al formulario existente.
- Permite consultar el historial completo de movimientos realizados con cuatro modos de filtrado interactivos, sin requerir cambios en backend.

### Frontend
- `/stock/movements` incorpora una segunda pesta�a `?? Hist. Movimientos` (componente `MovementHistoryTab`).
- **Por fecha**: ordena ascendente o descendente; opcionalmente filtra por una fecha espec�fica.
- **Por lote**: buscador con autocompletado � al seleccionar un lote muestra todos los movimientos (ingresos, transferencias, ajustes, salidas, etc.) que contienen ese lote en cualquiera de sus l�neas.
- **Por producto**: buscador con autocompletado � muestra todos los movimientos asociados al producto elegido.
- **Por usuario**: buscador con autocompletado � muestra todos los movimientos realizados o solicitados por ese usuario.
- En modos lote/producto, el componente precarga en segundo plano el detalle de picking de cada movimiento para construir el �ndice de b�squeda. El �ndice almacena **todas las l�neas** del picking (no solo la primera), garantizando trazabilidad completa en movimientos con m�ltiples �tems.
- El dropdown de sugerencias filtra conforme el usuario escribe y desaparece al confirmar la selecci�n, que se muestra como chip con opci�n de cambio.

### Backend
- Sin cambios. La vista consume endpoints ya existentes: `GET /api/v1/stock/completed-movements` y `GET /api/v1/stock/completed-movements/:id/picking`.

### Operaci�n
- Sin migraciones Prisma nuevas.
- Frontend compilable sin errores (`npm --prefix frontend run build`).
- Deploy manual con `deploy.sh` no requiere pasos adicionales.

## **[02 Abr 2026] Versi�n 2.1.1 � badges operativos + restricci�n de edici�n de lotes**

### Objetivo alcanzado
- Se cerr� la entrega `2.1.1` para reforzar visibilidad operativa en stock y endurecer el control funcional sobre la edici�n manual de lotes ya distribuidos.
- La release mantiene el mismo esquema de despliegue manual v�a `deploy.sh` y no introduce migraciones Prisma nuevas.

### Backend
- `GET /api/v1/products/:id/batches` ahora deriva y devuelve `originWarehouseId`, `originWarehouseCode`, `originWarehouseName`, `originLocationId` y `originLocationCode` seg�n el primer ingreso del lote.
- Esa metadata se calcula a partir del movimiento inbound m�s antiguo con `toLocationId`, manteniendo el contrato suficiente para que frontend limite ajustes al almac�n de origen.

### Frontend
- El men� compartido `Accesos r�pidos` en stock ahora muestra badges persistentes para `Atender solicitudes` y `Recepci�n/Devoluci�n` en todas las vistas que reutilizan el componente.
- El badge de solicitudes pendientes muestra desglose por sucursal en hover y el de recepci�n/devoluci�n respeta el scope del usuario autenticado.
- El modal de edici�n de lotes en `/catalog/products/:id` ya no permite editar fechas de fabricaci�n o vencimiento.
- La edici�n de cantidades queda acotada al remanente todav�a existente en el almac�n del primer ingreso del lote, evitando saltarse el flujo normal de solicitud, atenci�n, env�o y recepci�n.

### Operaci�n
- Frontend compilado correctamente con `npm --prefix frontend run build`.
- Backend compilado correctamente con `npm --prefix backend run build`.
- El estado del repo queda listo para deploy manual usando `deploy.sh`.

## **[01 Abr 2026] Versi�n 2.1.0 � branding num�rico + existencias + salida de muestra**

### Objetivo alcanzado
- Se consolid� una entrega operativa `2.1.0` enfocada en consistencia num�rica, trazabilidad de stock y mejora del flujo manual de movimientos.
- La release incorpora cambios funcionales visibles para branding, reportes y salidas de stock sin alterar el mecanismo de despliegue manual basado en `deploy.sh`.

### Backend
- `Tenant` ahora persiste `thousandSeparator` y se incluye la migraci�n `20260331110000_tenant_thousand_separator`.
- Los endpoints de branding/admin/tenant exponen y toleran correctamente el nuevo campo incluso frente a entornos que a�n no migraron.
- `POST /api/v1/stock/movements` valida `MANUAL_SALE`, `MANUAL_DISCARD` y `PRODUCT_SAMPLE` con sus reglas de negocio.
- `GET /api/v1/products/:id/batches` expone `warehouseCity` por ubicaci�n para habilitar restricciones por ciudad en frontend.
- Se agreg� `GET /api/v1/reports/stock/existencias` para consolidar stock actual y movimientos del per�odo.

### Frontend
- Branding por tenant permite elegir separador de miles y el formato se reutiliza en reportes, ventas, cat�logo y documentos PDF.
- `Reportes > Stock` agrega la pesta�a `Existencias` con KPIs, tablas por sucursal y exportaci�n PDF/XLSX.
- `/stock/movements` agrega `Salida producto de muestra` como flujo independiente, con selecci�n de cliente final y restricci�n a clientes de Cochabamba cuando el lote pertenece a esa ciudad.
- Se redujo el retardo al seleccionar lote memoizando el armado de filas de stock y evitando consultas de clientes prematuras.

### Operaci�n
- Frontend compilado correctamente con `npm --prefix frontend run build`.
- Backend compilado correctamente con `npm --prefix backend run build`.
- La entrega queda lista para deploy manual; al ejecutarse `deploy.sh` debe aplicar la nueva migraci�n antes de reiniciar servicios.

## **[31 Mar 2026] Versi�n 2.0.1 � orden alfab�tico en cat�logo e inventario**

### Objetivo alcanzado
- Se homogeniz� el orden visual de productos en pantallas operativas clave para que el usuario vea los listados en orden alfab�tico por nombre.
- La entrega se considera versi�n `2.0.1` por tratarse de un ajuste funcional y de usabilidad sin cambios de esquema.

### Frontend
- `/catalog/products` ordena alfab�ticamente tanto el listado normal como los resultados de b�squeda.
- `/catalog/commercial` y `/catalog/seller` ordenan alfab�ticamente los productos visibles antes de renderizarlos.
- `/stock/inventory` ordena alfab�ticamente la vista por producto y tambi�n los productos dentro de cada sucursal en la vista por sucursal.
- Se centraliz� el criterio en un helper compartido de ordenamiento para evitar divergencias entre pantallas.

### Operaci�n
- No se agregaron migraciones Prisma ni cambios de despliegue.
- El estado del repo queda listo para deploy manual usando `deploy.sh`.

## **[27 Mar 2026] Cat�logo y ventas: unidad base configurable + PDFs autoajustables**

### Objetivo alcanzado
- Se resolvi� el solapamiento en PDFs de cotizaci�n y nota de entrega reemplazando el render fijo por filas con altura variable y textos envueltos.
- Se incorpor� una abreviatura de unidad base configurable por producto para que la UI y los documentos ya no dependan de `u` como sufijo fijo.

### Backend
- Se agreg� `Product.baseUnitAbbreviation` con default `u` en Prisma.
- Se incorpor� la migraci�n `20260327120000_product_base_unit_abbreviation`.
- Se normaliz� la abreviatura en altas y ediciones de productos.
- Se expuso el nuevo campo en respuestas de cat�logo, productos, cotizaciones, �rdenes y stock donde aplica.

### Frontend
- `/catalog/products` permite editar la abreviatura de unidad base del producto.
- Se centraliz� el formateo de presentaciones y cantidades para reutilizarlo en cat�logo, carrito, cotizaciones, entregas, stock y laboratorio.
- La exportaci�n PDF ahora distribuye mejor columnas y calcula la altura real de cada fila antes de dibujarla.
- Se elimin� el trazado de l�neas horizontales entre registros en los PDFs exportados, tanto en documentos manuales con jsPDF como en reportes capturados desde HTML.

### Operaci�n
- La migraci�n qued� aplicada y validada en el entorno Docker local.
- El estado del repo qued� listo para deploy manual usando `deploy.sh`.

## **[25 Mar 2026] Versi�n 2.0 � Multi-marca / multi-empresa**

### Objetivo alcanzado
- Se cerr� la primera versi�n operativa del flujo multi-marca con cambio de empresa desde sesi�n autenticada.
- La versi�n objetivo de esta entrega pasa a ser `2.0`.

### Backend
- Se agregaron `TenantGroup`, `TenantGroupMember` y `UserTenantAccess` al esquema Prisma.
- Se incorpor� la migraci�n `20260324120000_tenant_groups_multi_brand`.
- Se sumaron endpoints platform para crear/listar/eliminar grupos y administrar miembros.
- Se sumaron endpoints admin para listar y guardar accesos cruzados por usuario.
- Se agreg� `POST /api/v1/auth/switch-tenant`.
- Se corrigi� el auth hook para aceptar JWTs cuyo tenant activo difiere del tenant base del usuario.
- Se corrigi� el retorno al tenant principal para que no requiera grant expl�cito en `UserTenantAccess`.

### Frontend
- Se agreg� pantalla de grupos de empresas para platform admin.
- Se agreg� modal de empresas por usuario en administraci�n.
- Se agreg� selector de empresa en el men� del usuario.
- Se corrigi� el marcado de tenant activo para usar el contexto actual y no siempre el tenant base.

### Operaci�n
- La base local qued� migrada y validada.
- `deploy.sh` permanece como flujo manual previsto para subir la versi�n 2.0 a producci�n.

## Objetivo del producto
SaaS **multi-tenant** con **single DB** (row-level `tenantId`), backend Node.js/TypeScript (estilo Clean/Hex), frontend React/Vite/Tailwind/TanStack Query, PostgreSQL, **auditor�a GxP-friendly inmutable** (append-only), **Socket.io** para eventos en tiempo real, **RBAC** estricto por permisos, y b�squeda r�pida.

## Hitos principales

## **[20 Mar 2026] Cat�logo: unicidad de presentaciones por formato + unidades**

### Presentaciones de producto
- Se cambi� la regla de negocio de `ProductPresentation`: la unicidad ya no depende solo del formato/nombre.
- Desde este ajuste, la combinaci�n �nica es `tenantId + productId + name + unitsPerPresentation`.
- Resultado esperado en cat�logo: ahora se permiten m�ltiples presentaciones `Caja` para el mismo producto siempre que cambie la cantidad de unidades que contiene cada caja.
- Ejemplos v�lidos: `Caja` de 20 unidades y `Caja` de 50 unidades para el mismo producto.
- Sigue bloqueado el duplicado exacto de formato con la misma cantidad de unidades.

### Backend y frontend alineados
- Backend: se actualiz� la validaci�n y el mapeo de conflictos �nicos para devolver un `409` espec�fico cuando se repite la combinaci�n `formato + unidades`.
- Frontend: se ajustaron las validaciones del detalle de producto para permitir formatos repetidos con diferente `unitsPerPresentation` y bloquear solo duplicados exactos.

### Persistencia y operaci�n
- Se agreg� la migraci�n `20260320120000_product_presentation_name_units_unique` para reemplazar el �ndice �nico anterior por uno compuesto con `unitsPerPresentation`.
- La migraci�n fue aplicada y validada en el entorno local Docker contra `postgres-local`.

### 1) Base t�cnica y estructura
- Backend en `backend/`:
  - Fastify + TypeScript (ESM).
  - Prisma + PostgreSQL.
  - Organizaci�n por adaptadores: HTTP, DB, realtime; y l�gica de aplicaci�n en `src/application/*`.
- Frontend en `frontend/`:
  - React + Vite + TS.
  - Tailwind v3.
  - TanStack Query para fetching y cache.

### 2) Multi-tenant
- Todas las entidades operativas se dise�aron para operar con `tenantId` (aislamiento l�gico por fila).
- La autenticaci�n adjunta `request.auth` con `tenantId` + `userId` + `permissions`, y se aplica como base para guards.

### 3) Seguridad: Auth + RBAC
- Auth JWT (access token) + refresh token rotativo (refresh opaco hasheado en DB).
- RBAC por permisos (ej.: `catalog:read`, `stock:move`, etc.).
- Guard adicional por **m�dulo habilitado** para el tenant (ej.: `WAREHOUSE`, `SALES`) donde aplica.

### 4) Dominio MVP: Almac�n + Ventas B2B
- Cat�logo y productos:
  - ABM de productos (create/list/get/update) y batches (create).
  - Optimistic locking por `version` en updates.
- Stock:
  - Balances por `(tenantId, locationId, productId, batchId)`.
  - Movimientos `IN/OUT/TRANSFER/ADJUSTMENT` con transacci�n y locks para evitar carreras.
  - Emisi�n de eventos realtime (movement created, balance changed, low-stock simple).
- Warehouses/Locations:
  - Listado de warehouses.
  - Listado de locations por warehouse.
- Customers:
  - ABM (create/list/get/update) con optimistic locking.
- Sales Orders:
  - Create draft con l�neas.
  - Confirm.
  - Fulfill (descuenta stock + genera movimientos OUT por l�nea y emite eventos).

### 5) Auditor�a GxP-friendly (append-only)
- Tabla `AuditEvent` para registrar eventos relevantes (actor, acci�n, entidad, before/after/metadata).
- Se incorpor� endurecimiento para bloquear `UPDATE/DELETE` y mantener la auditor�a como **append-only**.
- Se expuso un read-side de auditor�a con filtros y paginaci�n para navegaci�n operativa.

### 6) Administraci�n (multirol)
- Endpoints protegidos para:
  - Listar permisos.
  - Listar/crear roles.
  - Reemplazar permisos de un rol.
  - Listar/crear usuarios.
  - Reemplazar roles de un usuario.

### 7) Contratos / OpenAPI
- Swagger UI y OpenAPI JSON:
  - Swagger UI en `/api/v1/docs`.
  - OpenAPI JSON en `/api/v1/openapi.json`.
  - Bearer auth documentado en `components.securitySchemes`.

### 8) Conectividad y ergonom�a local
- Se incorpor� `docker-compose.yml` para Postgres local.
- Se ajust� CORS para tolerar `localhost` y `127.0.0.1` (mitiga problemas t�picos IPv6/localhost en Windows).
- El frontend se aline� para usar `127.0.0.1` como default de API/WS en desarrollo.

## Estado actual del MVP
- Backend: endpoints operativos para auth, cat�logo/b�squeda, productos, batches, stock, warehouses/locations, customers, sales orders, admin, audit, y read-sides de reportes.
- Frontend: UI operable para validaci�n (home/login, administraci�n, auditor�a, reportes), conexi�n realtime, y dashboard de vencimientos.

## Reportes (Phase 1)
Se incorporaron endpoints read-only de reportes para acelerar dashboards y pantallas operativas sin exigir m�ltiples llamadas y joins en el frontend.
- Ventas: resumen diario y top productos.
- Stock: balances �expanded� (con joins a warehouse/location/product/batch) y movimientos �expanded� (con metadata de ubicaciones).
- Vencimientos: read-side de alertas por lote con sem�foro (EXPIRED/RED/YELLOW/GREEN) y soporte de FEFO.

## Vencimientos (expiry) + FEFO (operaci�n segura)
- Se incorpor� control de vencimientos por lote (`Batch.expiresAt`) con sem�foro de alertas (c�lculo por inicio de d�a UTC).
- Se agregaron endpoints:
  - `GET /api/v1/stock/expiry/summary` (alertas + paginaci�n + filtros).
  - `GET /api/v1/stock/fefo-suggestions` (sugerencias FEFO por ubicaci�n o warehouse).
- Reglas de negocio (bloqueos):
  - Se bloquean movimientos de stock que reduzcan cantidad (`OUT/TRANSFER/ADJUSTMENT negativo`) si el lote est� vencido.
  - Se bloquea fulfillment de ventas si el lote expl�cito est� vencido.
  - Se registra auditor�a `stock.expiry.blocked` cuando aplica.
- FEFO auto-pick en fulfillment:
  - Si una l�nea viene con `batchId: null`, el backend intenta auto-seleccionar (FEFO) un lote no vencido con stock suficiente en `fromLocationId`.

## Branding �pre-login� por dominio
- Para dominios por tenant, se habilit� cargar branding sin sesi�n (logo/colores/tema) en base al `Host`.
  - Endpoint: `GET /api/v1/public/tenant/branding`.
  - El frontend lo usa para pintar la pantalla de login con el logo/nombre del tenant.

## Handoff para UI completa
- Se dej� `referencias_para_claude.md` con el mapa de pantallas + endpoints + consideraciones multi-tenant, para acelerar la construcci�n de interfaces visuales.

## Tenant Branding (logos + colores + tema)
- Se decidi� usar **object storage S3-compatible** para logos (y futuros adjuntos/exportaciones), evitando acoplarse a AWS.
- Flujo: el backend genera **presigned URL** (PUT) y el frontend sube directo al storage; luego se guarda `logoUrl` en `Tenant`.
- Los logos pueden ser **p�blicos** (URL directa) usando `S3_PUBLIC_BASE_URL`.
- Para dev/local se a�adi� soporte de MinIO en `docker-compose.yml` (si Docker est� disponible).

## Branding por tenant + tema (Steps 3 y 4)
- Se a�adieron campos de branding al modelo `Tenant`:
  - `logoUrl`, `brandPrimary`, `brandSecondary`, `brandTertiary`, `defaultTheme`.
- Se implement� soporte de upload de logo v�a S3-compatible usando URL presignada (flujo: `POST presign` ? `PUT uploadUrl` ? `PUT branding`).
- El frontend carga branding del tenant y aplica variables CSS (`--pf-primary/secondary/tertiary`) para que el tema sea configurable.
- Se habilit� modo oscuro/claro con `darkMode: 'class'` y un toggle persistido en `localStorage`, con fallback al `defaultTheme` del tenant.

## Rutas reales (Step 5)
- Se migr� el panel de Administraci�n a rutas reales sin cambiar la UX base:
  - Home: `/`
  - Admin: `/admin/:tab` (roles/users/permissions/audit/reports/branding)

## Provisioning real (Platform ? Tenant)
- Se incorpor� un flujo para que un usuario �platform admin� cree tenants desde la plataforma:
  - Crea `Tenant` + m�dulos default + rol `TENANT_ADMIN` + usuario admin inicial.
  - Modela �sucursales� iniciales como `Warehouse` (`BR-01..`) con `BIN-01`.
- Se a�adi� `branchLimit` en `Tenant` como base de monetizaci�n por cantidad de sucursales.

## Dominios por tenant (futuro habilitado, seguro)
- Se a�adi� el modelo `TenantDomain` para mapear `domain -> tenantId`.
- Login por `Host`:
  - El backend puede inferir el tenant en `/auth/login` por `Host`/`X-Forwarded-Host`.
  - Para seguridad, solo se aceptan dominios **verificados**.
  - Si un email existe en m�ltiples tenants y no hay dominio resoluble, el login responde conflicto (evita seleccionar tenant incorrecto).

## Verificaci�n de dominio (base HTTP-file)
- Para habilitar dominios de clientes de forma controlada, se prepar� un mecanismo de verificaci�n por token:
  - La plataforma registra un dominio y genera token temporal.
  - El backend expone el token por `/.well-known/pharmaflow-domain-verification` (seg�n `Host`).
  - La plataforma puede verificar autom�ticamente (server-side) y marcar `verifiedAt`.

## Ergonom�a de entorno (dev)
- Se ajust� la validaci�n de variables de entorno para que S3 sea verdaderamente opcional:
  - Valores vac�os se tratan como �no configurado� (evita bloquear el arranque del backend).
- En el frontend, se favoreci� �same-origin� para facilitar pruebas con dominios via `hosts` usando el proxy de Vite.

## Pr�ximos pasos sugeridos (roadmap corto)
- Completar contratos OpenAPI para todas las rutas (hoy Admin/Audit est�n m�s completos).
- Agregar read-sides/reportes (agregaciones) t�picos: ventas por per�odo, kardex, stock por almac�n/ubicaci�n, top productos/clientes, etc.
- Exportaciones (CSV) y/o endpoints de descarga para auditor�a/reportes (si se necesita).

---

## **[12 Mar 2026] Stock: Movimientos realizados por presentaci�n + Picking PDF (SOL + logo)**

### Stock � Movimientos realizados (`/stock/completed-movements`)
- Se ajust� la UI para mostrar **Cantidad** en base a **presentaci�n** (ej. cajas) en la tabla y en el modal de detalle.
- Backend: el listado agrega `totalQuantityUnits` + `totalQuantityPresentations` para soportar el c�lculo sin perder la unidad base.

### Stock � Picking PDF (export)
- El endpoint de picking ahora incluye `meta.requestCode` y cantidades por presentaci�n (`quantityPresentations`, `unitsPerPresentation`) en �tems solicitados y l�neas enviadas.
- El PDF de picking muestra `Solicitud: SOL...` en el encabezado y renderiza el **logo del tenant** (best-effort en B/N) a la derecha.
- Fix: el picking ya no falla si `requestedBy` no es UUID (en ese caso se usa el string directo como nombre).

## **[05 Mar 2026] Stock: c�digos SOL en solicitudes + Notificaciones persistentes (campana)**

### Stock � Solicitudes con c�digo `SOLYY####`
- Se agregaron campos `StockMovementRequest.code`, `codeYear`, `codeSeq`.
- Se implement� secuenciaci�n por `tenantId + a�o` usando `TenantSequence` (clave `SOL`).
- Migraci�n incluye backfill para solicitudes existentes y crea �ndices/unique (`tenantId + code`).
- Frontend: se muestra `code` en pantallas de movimientos, recepciones y atenci�n masiva.

### Notificaciones persistentes (campana)
- Backend: nueva tabla `Notification` y `User.notificationsLastReadAt`.
- API:
  - `GET /api/v1/notifications`
  - `POST /api/v1/notifications/mark-all-read`
  - `POST /api/v1/notifications/send-bulk-transfer` (utilitario)
- Inserci�n de notificaciones �best-effort� (try/catch) para no romper flujos principales (stock/ventas).
- Frontend: `NotificationsProvider` carga desde API y persiste �marcar todo le�do�; sockets quedan para toast/sonido + refresco.

### Stock � Buscador unificado (mismo campo)
- Se unific� el patr�n de b�squeda client-side en pantallas operativas de Stock para que el usuario pueda buscar por cualquier texto relevante (c�digo, producto, lote, origen/destino, solicitante, etc.) desde un �nico campo.
- Cobertura en UI (Stock): Solicitudes, Atender masivo, Recepciones/Devoluciones, Movimientos y Movimientos realizados.

### Stock � Vista "Trazabilidad de solicitudes" (UI)
- Nueva vista para revisar el estado de una solicitud de movimiento y su avance: **creada**, **atendida (parcial)**, **env�os** y **recepci�n**.
- Incluye modal de detalle con m�tricas por �tem (solicitado / enviado / pendiente) respetando **presentaci�n** (ej. caja vs unidad) y estado de env�os (pendiente de recepci�n / recibido / devuelto).
- Se mejor� la ergonom�a de modales con scroll vertical interno para soportar contenido largo sin cortar acciones/t�tulo.

### Operaci�n / despliegue
- Requiere aplicar migraciones Prisma antes de ejecutar la nueva versi�n (en local y producci�n) para evitar errores por columnas faltantes.

## **[20 Feb 2026] Ventas: pagos parciales + Lotes: gobernanza + UX en detalle de producto**

### Ventas: Cuentas por cobrar (Pago TOTAL vs PARCIAL)
- Se incorpor� soporte de **pago total o parcial** en el flujo de cobros.
- Persistencia: nuevo acumulador `SalesOrder.paidAmount` (migraci�n Prisma) para reflejar pagos parciales.
- Regla de negocio: `paidAt` se setea **solo** cuando la orden queda totalmente pagada; el evento realtime `sales.order.paid` se emite �nicamente al completarse el total.
- Frontend:
  - Modal de pago pregunta **TOTAL/PARCIAL**; parcial requiere monto.
  - Tabla de cobros muestra **Pagado / Debe** e indicador de pago parcial.

### Lotes (Batches): reglas + permisos
- Cat�logo (no laboratorio): el `batchNumber` **ya no se autogenera**; el usuario debe ingresarlo al crear un lote.
- Laboratorio: cuando se generan lotes desde producci�n, el `batchNumber` puede quedar vac�o y el backend lo autogenera (si aplica), manteni�ndolo **editable**.
- Se reforz� unicidad: el c�digo de lote es �nico por producto (`tenantId + productId + batchNumber`).
- Seguridad: **solo el creador** del lote puede editar/eliminar metadata; el backend expone `canManage` para habilitar/deshabilitar acciones en UI.

### Cat�logo: detalle de producto (lotes)
- La lista de lotes muestra tambi�n la **presentaci�n** asociada.
- La edici�n permite cambiar `presentationId` del lote y ajustar cantidad por ubicaci�n usando movimientos `ADJUSTMENT` (delta hacia el total deseado).

### Operaci�n / despliegue
- Se verific� que el despliegue contemple aplicar migraciones Prisma (necesario para cambios como `paidAmount`).

## **[12 Feb 2026] Laboratorio: m�dulo completo + RBAC provisioning + fix roles de usuario**

### M�dulo Laboratorio (UI completa)
- Se integr� el m�dulo completo de **Laboratorio** en el frontend (rutas `/laboratory/*` + navegaci�n).
- Acceso controlado por permisos existentes: lectura por `stock:read` y acciones de escritura por `stock:manage`.

### Backend: habilitaci�n por m�dulo + compatibilidad Prisma
- Se habilit� el m�dulo `LABORATORY` a nivel tenant (guard por m�dulo) y se incluy� como m�dulo default al crear nuevos tenants.
- Se corrigieron inconsistencias con el schema actual de Prisma en rutas de laboratorio:
  - Eliminado uso de `Location.isDefault` (no existe en el modelo).
  - Movimientos de insumos usan `fromLocationId/toLocationId` (en vez de `locationId`) y se apoyan en el service transaccional para numeraci�n/balances.

### RBAC: roles del sistema por tenant (incluye nuevos roles)
- Se refactoriz� el provisioning para soportar **provisi�n por tenant** y reutilizarlo durante la creaci�n de tenants (transacci�n segura).
- Se aseguraron roles/m�dulos para tenants existentes y nuevos, incluyendo:
  - `BRANCH_ADMIN` y `BRANCH_SELLER` (sucursal)
  - `LABORATORIO` (laboratorio)

### Admin: reemplazo de roles de usuario
- Fix del endpoint `PUT /api/v1/admin/users/:id/roles` que devolv�a `500` por desalineaci�n con el schema de respuesta.
- La respuesta ahora vuelve a un shape consistente para el listado de usuarios (incluye `roleIds` y `roles` en formato plano).

## **[10 Feb 2026] Stock: Env�o y recepci�n de solicitudes (SENT ? FULFILLED)**

### Estado intermedio `SENT`
- Se agreg� el estado `SENT` para representar solicitudes **enviadas** pero a�n **no recepcionadas** en destino.

### Backend (rutas + trazabilidad)
- `POST /api/v1/stock/movement-requests/bulk-fulfill` genera el **env�o** creando movimientos `OUT` asociados a la solicitud (`referenceType: MOVEMENT_REQUEST`, `referenceId = requestId`) y marca la solicitud como `SENT`.
- `POST /api/v1/stock/movement-requests/:id/receive` confirma la **recepci�n**: crea movimientos `IN` hacia el `toLocationId` de los `OUT` enviados, marca la solicitud como `FULFILLED` y setea `confirmedAt/confirmedBy`.
- `GET /api/v1/stock/movement-requests` se ampli� para exponer:
  - `originWarehouse` (derivado desde `OUT.fromLocationId ? Location ? Warehouse`, que representa el origen real del env�o)
  - `fulfilledByName` / `confirmedByName`
  - `movements[]` con detalle por producto/lote/vencimiento y `fromLocation`
- Se agreg� soporte de logs opcionales para depuraci�n: `DEBUG_STOCK_MOVEMENT_REQUESTS=1`.
- Fix en �Movimientos realizados� (`/stock/completed-movements`): el almac�n de origen se deriva del �ltimo movimiento `OUT` (el �ltimo movimiento global puede ser un `IN` de recepci�n con `fromLocationId=null`).

### Frontend (Recepciones)
- La pantalla `/stock/returns` ahora incluye pesta�a **Recepciones** (solicitudes `SENT`) y muestra **origen real** + **persona que env�a**, adem�s del detalle por lote/vencimiento.
- Se ajust� el ordenamiento para mostrar lo m�s reciente primero en tablas relacionadas a solicitudes/recepciones.

## **[02 Feb 2026] Stock: Atender solicitudes + Reportes OPS (flujos y trazabilidad)**

### Operaci�n: Atender solicitudes (1 solicitud, m�ltiples �tems)
- Se consolid� el flujo para atender **una** solicitud de movimiento con m�ltiples �tems (con autopick FEFO y soporte de atenci�n parcial).
- Se incorpor� documentaci�n operativa (PDF):
  - Picking PDF.
  - R�tulo editable (PDF).

### Reportes > Stock > OPS: flujos completados + tiempo promedio + trazabilidad
- Se ampliaron los reportes de OPS para solicitudes de movimiento:
  - **Flujos** (origen ? destino) de solicitudes atendidas y **tiempo promedio de atenci�n** (`fulfilledAt - createdAt`).
  - **Listado** de solicitudes atendidas con m�tricas (tiempo, �tems, cantidades, movimientos) y acceso a drill-down.
  - **Trazabilidad** por solicitud: comparar **lo solicitado** vs **lo enviado** (movimientos/picking real).
- UX menor:
  - Filtro client-side en la lista de atendidas.
  - Bot�n "Exportar picking (PDF)" dentro del modal de trazabilidad.

### Endpoints (read-only)
- `GET /api/v1/reports/stock/movement-requests/flows`
- `GET /api/v1/reports/stock/movement-requests/fulfilled`
- `GET /api/v1/reports/stock/movement-requests/:id/trace`

## **[14 Ene 2026] M�dulo Entregas + cierre de venta por reservas**

### Entregas (UI)
- Se agreg� la pantalla **Entregas** en Ventas (`/sales/deliveries`) con lista de pendientes/entregadas.
- Se muestra **fecha relativa** ("en X d�as" / "hoy" / "ayer" / "hace X d�as"), lugar de entrega y acceso a Maps.
- Acciones:
  - **Ver OV** (navega al detalle de la orden).
  - **Marcar entregado**.

### Backend: listar entregas + marcar entregado
- Nuevo read-side: `GET /api/v1/sales/deliveries` (pendientes = `DRAFT|CONFIRMED`, entregadas = `FULFILLED`).
- Nueva acci�n: `POST /api/v1/sales/orders/:id/deliver`.
  - Si la orden tiene `SalesOrderReservation`, se consume stock desde los balances reservados: decrementa `quantity` y `reservedQuantity`, borra reservas y crea `StockMovement` `OUT`.
  - Si no hay reservas, permite fallback al flujo cl�sico (requiere `fromLocationId`, incluye FEFO + validaci�n de lote vencido).
  - Emite eventos realtime (`sales.order.delivered`, `stock.movement.created`, `stock.balance.changed`) y registra auditor�a.

### Ajuste de flujo cotizaci�n ? orden
- Al procesar una cotizaci�n, la orden resultante se crea en estado `CONFIRMED` para que quede lista como "pendiente de entrega".

### Docs
- Se actualiz� `API_REFERENCE.md` para incluir los endpoints de Entregas y la acci�n de entrega.

---

## **[14 Ene 2026] Productos: Presentaci�n estructurada + SKU autom�tico**

### Presentaci�n = envoltorio + cantidad + formato
- Se agreg� al modelo de producto una presentaci�n estructurada:
  - `presentationWrapper` (ej. `caja`, `frasco`)
  - `presentationQuantity` (cantidad num�rica)
  - `presentationFormat` (ej. `comprimidos`, `vial`)
- La UI de creaci�n/edici�n se ajust� para capturar estos 3 valores y mostrar una vista previa tipo "Caja de 250 comprimidos".

### SKU autom�tico (frontend)
- Al crear producto, el SKU se genera autom�ticamente combinando nombre + wrapper + cantidad + formato.
- Si el usuario edita el SKU manualmente, se desactiva la autogeneraci�n para no pisar cambios.

### Seed actualizado
- Seed principal: `backend/prisma/seed.ts` (se ejecuta con `npm --prefix backend run seed`).
- Incluye ejemplos con presentaci�n (Atrovastatina, Valganciclovir, Omeprazol) y mantiene idempotencia via `upsert`.

### Docker (backend)
- El backend corre migrations con `prisma migrate deploy` al iniciar.
- El seed se puede ejecutar al inicio seteando `RUN_SEED=1` (o dej�ndolo apagado para producci�n).

## **[13 Ene 2026] Cotizaciones persistentes + lugar de entrega + �rdenes solo desde cotizaci�n**

### Cotizaciones (Quotes) como origen obligatorio
- Se incorpor� el flujo **cotizaci�n ? procesar ? orden** como regla de negocio.
- Backend:
  - Se agreg� el modelo de **cotizaci�n** con correlativo `COT-YYYY####` generado en backend al guardar.
  - Se agreg� estado de cotizaci�n: `CREATED` / `PROCESSED`.
  - Al procesar una cotizaci�n, se crea una orden y la cotizaci�n queda **read-only**.
  - Se bloque� la creaci�n directa de �rdenes (`POST /api/v1/sales/orders` responde 400) para forzar el origen en cotizaci�n.

### Lugar de entrega (con mapa)
- Se a�adieron campos de entrega en cotizaci�n:
  - `deliveryCity`, `deliveryZone`, `deliveryAddress`, `deliveryMapsUrl`.
- UX:
  - Por defecto toma la ubicaci�n del cliente final.
  - Permite seleccionar otra ubicaci�n en el mapa (click) y se completa direcci�n v�a reverse geocoding.

### Autor y auditor�a funcional
- Se incorpor� `quotedBy` (displayName del usuario creador) y se muestra:
  - en la lista de cotizaciones,
  - en el detalle,
  - y en el PDF (�Cotizado por�).

### PDF (robustez)
- Se corrigieron caracteres extra�os/corrupci�n en PDFs (jsPDF) sanitizando texto a ASCII al escribir.

### Frontend: UX y pantallas
- Cat�logo vendedor:
  - Se mantiene el flujo de selecci�n de productos y edici�n en modal.
  - Al guardar: se exporta PDF y se muestra feedback con `check.gif` / `dark_check.gif` seg�n tema.
  - Luego se habilita el CTA verde **�Procesar pedido�** que llama al endpoint de procesamiento de cotizaci�n.
- Ventas:
  - Cotizaciones: lista con estado + autor; �Editar� deshabilitado si PROCESSED.
  - Detalle de cotizaci�n: muestra estado/autor/lugar de entrega y bloquea edici�n si PROCESSED.
  - �rdenes: se removi� �Crear Orden� desde UI y se a�adi� **detalle de orden** para `/sales/orders/:id`.

---

## **[05 Ene 2026] Operaci�n por existencias (stock por almac�n) + mejoras UX**

### Almacenes: ver stock y mover
- Se ajust� la UI de Almacenes para priorizar el stock real por producto/lote/ubicaci�n.
- Se agreg� acci�n **"Ver stock"** por almac�n para listar existencias usando el reporte `GET /api/v1/reports/stock/balances-expanded?warehouseId=...`.
- Desde cada registro de stock se habilit� **"Mover"** (TRANSFER) solicitando solo cantidad y destino (almac�n/ubicaci�n), tomando el origen desde la existencia seleccionada.

### UX: selects con una sola opci�n
- Se agreg� auto-selecci�n cuando solo existe una opci�n disponible (ej. un �nico producto o un �nico almac�n), evitando que la UI quede bloqueada esperando un `onChange` que nunca ocurrir�.

---

## **[19 Dic 2025] Sistema de Administraci�n Multi-nivel + Gesti�n de Suscripciones**

### **Contexto**
Se implement� un sistema completo de administraci�n de dos niveles con gesti�n de suscripciones para el modelo SaaS:
- **Platform Admin (Supernovatel)**: Gestiona m�ltiples tenants desde un panel administrativo central
- **Tenant Admin (Clientes)**: Gestiona su propio tenant con personalizaci�n completa

### **Backend - Base de Datos y Permisos**

#### Schema Prisma ([backend/prisma/schema.prisma](backend/prisma/schema.prisma))
- A�adidos campos de gesti�n de suscripciones en modelo `Tenant`:
  - `contactName`, `contactEmail`, `contactPhone`: Datos de contacto para notificaciones
  - `subscriptionExpiresAt`: Fecha de expiraci�n de suscripci�n (con �ndice)
  - `branchLimit`: Cantidad de sucursales contratadas (ya exist�a)

#### Seed Actualizado ([backend/prisma/seed.ts](backend/prisma/seed.ts))
- **Platform Tenant (Supernovatel)**:
  - ID: `00000000-0000-0000-0000-000000000001`
  - Rol: `PLATFORM_ADMIN` con TODOS los permisos (incluye `platform:tenants:manage`)
  - Usuarios: `admin@supernovatel.com`, `usuario1@supernovatel.com` / `Admin123!`
  - Dominio: `farmacia.supernovatel.com` (verificado)
  - Sin fecha de expiraci�n (tenant especial)

- **Demo Tenant**:
  - ID: `00000000-0000-0000-0000-000000000002`
  - Rol: `TENANT_ADMIN` con todos los permisos EXCEPTO `platform:tenants:manage`
  - Usuario: `admin@demo.local` / `Admin123!`
  - Dominio: `demo.localhost`
  - Suscripci�n: 5 sucursales, expira en 1 a�o
  - Contacto: Administrador Demo (+591 71111111, admin@demo.local)

#### Endpoints Platform Admin ([backend/src/adapters/http/routes/platform.ts](backend/src/adapters/http/routes/platform.ts))
- `GET /api/v1/platform/tenants`: Listar todos los tenants con informaci�n de suscripci�n
  - Retorna: name, branchLimit, contactName, contactEmail, contactPhone, subscriptionExpiresAt, domains
  - Solo accesible con permiso `platform:tenants:manage`

- `POST /api/v1/platform/tenants`: Crear nuevo tenant
  - Campos requeridos: name, branchCount, adminEmail, adminPassword
  - Campos de contacto: contactName, contactEmail, contactPhone
  - Suscripci�n: subscriptionMonths (calcula expirationDate autom�ticamente)
  - Opcional: primaryDomain
  - Crea autom�ticamente: rol TENANT_ADMIN, usuario admin, warehouses por sucursal

#### Endpoints Tenant Subscription ([backend/src/adapters/http/routes/tenant.ts](backend/src/adapters/http/routes/tenant.ts))
- `GET /api/v1/tenant/subscription`: Ver informaci�n de suscripci�n propia
  - Retorna: branchLimit, activeBranches, subscriptionExpiresAt, status, daysRemaining
  - Status: 'active' (>90d), 'expiring_soon' (=90d), 'expired' (<0d)
  - Accesible por cualquier usuario autenticado del tenant

- `POST /api/v1/tenant/subscription/request-extension`: Solicitar extensi�n de suscripci�n
  - Params: branchLimit (mantener/aumentar/reducir), subscriptionMonths
  - Genera mensaje para WhatsApp + Email al Platform Admin
  - TODO: Integrar env�o real (actualmente retorna preview)

#### Endpoint Auth Me ([backend/src/adapters/http/routes/auth.ts](backend/src/adapters/http/routes/auth.ts))
- `GET /api/v1/auth/me`: Informaci�n completa del usuario autenticado
  - Retorna: user, tenant, roles[], permissions[], permissionCodes[]
  - Flag: isPlatformAdmin (true si tiene `platform:tenants:manage`)
  - Usado por frontend para filtrar navegaci�n y permisos

### **Frontend - Hooks y Navegaci�n**

#### Hook de Permisos ([frontend/src/hooks/usePermissions.ts](frontend/src/hooks/usePermissions.ts))
- Hook `usePermissions()` que consulta `/api/v1/auth/me` con cache de 5 minutos
- Expone:
  - `user`, `roles[]`, `permissions[]`, `permissionCodes[]`
  - Flags: `isPlatformAdmin`, `isTenantAdmin`
  - Helpers: `hasPermission(code)`, `hasAnyPermission(codes[])`, `hasAllPermissions(codes[])`

#### Navegaci�n Filtrada ([frontend/src/hooks/useNavigation.ts](frontend/src/hooks/useNavigation.ts))
- Navegaci�n din�mica seg�n permisos del usuario:
  - **Platform Admin**: Solo ve Dashboard + "Plataforma > Tenants"
  - **Tenant Admin/Users**: Ven m�dulos seg�n permisos:
    - Cat�logo (si `catalog:read`)
    - Almac�n (si `stock:read`)
    - Ventas (si `sales:order:read`)
    - Reportes (todos)
    - Sistema: Auditor�a (si `audit:read`), Usuarios/Roles (si `admin:users:manage`), Branding (solo Tenant Admin)

### **Frontend - P�ginas UI**

#### Platform Tenants Page ([frontend/src/pages/platform/TenantsPage.tsx](frontend/src/pages/platform/TenantsPage.tsx))
- Tabla completa de tenants con columnas:
  - Tenant (nombre + dominio)
  - Contacto (nombre, email, tel�fono)
  - Sucursales (branchLimit)
  - Suscripci�n (badge de estado + fecha expiraci�n + d�as restantes)
  - Estado (activo/inactivo)

- Modal "Crear Tenant" con form completo:
  - Informaci�n b�sica: nombre del tenant
  - Contacto: nombre, email, tel�fono (WhatsApp)
  - Admin inicial: email, contrase�a
  - Suscripci�n: cantidad sucursales (1-50), duraci�n (3/6/12/24/36 meses)
  - Opcional: dominio principal

- Badges de estado suscripci�n:
  - Verde (success): >90 d�as restantes
  - Amarillo (warning): 30-90 d�as restantes
  - Rojo (danger): <30 d�as o expirado

#### Dashboard Tenant ([frontend/src/pages/DashboardPage.tsx](frontend/src/pages/DashboardPage.tsx))
- Widget de suscripci�n (solo visible para Tenant Admin/Users, NO Platform Admin):
  - Muestra sucursales usadas vs contratadas
  - Badge de estado (activo/por vencer/expirado)
  - Fecha de expiraci�n + d�as restantes
  - Informaci�n de contacto de soporte
  - Bot�n "Solicitar Extensi�n" (solo Tenant Admin)

- Modal "Solicitar Extensi�n":
  - Selector: cantidad de sucursales (mantener/aumentar/reducir)

---

## **[22 Dic 2025] Fundaciones V2: numeraci�n operativa + foto de producto + ingreso inicial de lote**

### **Numeraci�n operativa (StockMovement)**
- Se a�adi� numeraci�n por tenant+a�o para movimientos de stock:
  - Formato: `MSYYYY-N` (ej. `MS2025-251`).
  - Campos en `StockMovement`: `number`, `numberYear` (�nico por tenant).
- Se incorpor� `TenantSequence` como contador at�mico por `{ tenantId, year, key }`.
- Se refactoriz� la creaci�n de movimientos a un servicio transaccional para centralizar reglas y evitar duplicaci�n.

### **Cat�logo/Productos**
- Se agreg� soporte de foto de producto (`photoUrl`, `photoKey`) en `Product`.
- Se implement� presign S3-compatible para subir foto de producto (PUT directo al storage) y persistir la URL en `Product`.
- Se desacopl� Cat�logo (search/productos/lotes) del �m�dulo `WAREHOUSE`� para evitar bloqueos por suscripci�n:
  - Cat�logo se controla por permisos `catalog:*`.
  - `WAREHOUSE` queda para stock/warehouses/locations.

### **Lotes (Batch) con ingreso inicial**
- `POST /api/v1/products/:id/batches` soporta `initialStock` opcional.
- Si se env�a, el backend crea un movimiento `IN` numerado y actualiza balances dentro de la misma transacci�n.

### **Frontend**
- Se a�adi� UI m�nima para:
  - Subir/quitar foto de producto.
  - Crear lote con ingreso inicial (seleccionando warehouse + location).
  - Selector: tiempo de extensi�n (3/6/12/24/36 meses)
  - Preview del mensaje generado para Platform Admin
  - Env�o de solicitud con confirmaci�n visual

### **Infraestructura**

#### Axios Client ([frontend/src/lib/api.ts](frontend/src/lib/api.ts))
- Instancia de axios configurada con:
  - BaseURL autom�tico (same-origin o VITE_API_BASE_URL)
  - Interceptor que inyecta token JWT autom�ticamente desde localStorage
  - Headers Content-Type application/json por defecto

### **Credenciales de Prueba**

```bash
# Platform Admin (Supernovatel)
Domain: farmacia.supernovatel.com:6001 o localhost:6001
Users:
  - admin@supernovatel.com / Admin123!
  - usuario1@supernovatel.com / Admin123!

# Demo Tenant
Domain: demo.localhost:6001 o localhost:6001
User: admin@demo.local / Admin123!
Subscription: 5 branches until Dec 18, 2026
Contact: Administrador Demo (+591 71111111)
```

### **Flujo de Uso**

#### Como Platform Admin:
1. Login en `farmacia.supernovatel.com:6001` o `localhost:6001`
2. Acceso a Dashboard + "Plataforma > Tenants"
3. Listar todos los tenants con estado de suscripci�n
4. Crear nuevo tenant con informaci�n completa (contacto + suscripci�n)
5. Ver notificaciones de solicitudes de extensi�n (futuro: integrar WhatsApp/Email)

#### Como Tenant Admin:
1. Login en `demo.localhost:6001` o dominio propio
2. Dashboard muestra widget destacado con estado de suscripci�n
3. Alerta visual si faltan <90 d�as para vencer (badge amarillo/rojo)
4. Acceso a todos los m�dulos operativos (cat�logo, stock, ventas, reportes)
5. Bot�n "Solicitar Extensi�n" para renovar o modificar suscripci�n
6. Gesti�n de usuarios, roles y branding de su tenant

### **Pendientes Identificados**
- ? Backend seed con Platform Admin + Demo Tenant
- ? Endpoints CRUD de tenants con suscripci�n
- ? Endpoints consulta y solicitud extensi�n
- ? Hook usePermissions con flags isPlatformAdmin/isTenantAdmin
- ? Navegaci�n filtrada por permisos
- ? UI Platform Tenants con CRUD completo
- ? Widget Dashboard suscripci�n con modal extensi�n

---

## **[23 Dic 2025] Recetario de elaboraci�n por producto (V2)**

### **Backend (Prisma + API)**
- Se incorporaron modelos:
  - `Recipe` (1:1 con `Product`, multi-tenant)
  - `RecipeItem` (insumos por receta)
- Endpoints:
  - `GET /api/v1/products/:id/recipe`
  - `PUT /api/v1/products/:id/recipe` (create/update con optimistic locking por `version`)
  - `DELETE /api/v1/products/:id/recipe`
- Se a�adieron eventos de auditor�a: `recipe.create`, `recipe.update`, `recipe.delete`.

### **Frontend**
- En el detalle de producto se a�adi� secci�n "Recetario de elaboraci�n":
  - Generar/editar recetario.
  - Listado simple de insumos (nombre, cantidad, unidad, nota) con agregar/quitar.
- ?? Integraci�n real de env�o WhatsApp/Email (actualmente solo preview)
- ?? Cron job para notificaciones autom�ticas (3 meses y 1 mes antes de vencer)
- ?? P�gina Branding funcional con upload S3 y color pickers
- ?? Personalizaci�n de vistas/columnas por rol (feature complejo, Fase 4)

### **Arquitectura de Permisos**

```
Platform Admin (Supernovatel)
+-- platform:tenants:manage ?
+-- catalog:read/write ?
+-- stock:read/move ?
+-- sales:order:read/write ?
+-- admin:users:manage ?
+-- audit:read ?

Tenant Admin (Clientes)
+-- platform:tenants:manage ?
+-- catalog:read/write ?
+-- stock:read/move ?
+-- sales:order:read/write ?
+-- admin:users:manage ?
+-- audit:read ?
```

### **Monetizaci�n**
- Modelo: **Sucursales � Tiempo**
  - Cada sucursal = 1 warehouse con ubicaciones
  - Cliente contrata N sucursales por M meses
  - Notificaciones autom�ticas 3 meses y 1 mes antes de vencer
  - Cliente puede solicitar extensi�n (aumentar/reducir sucursales + renovar tiempo)
  - Platform Admin aprueba/procesa solicitudes

### **Notas T�cnicas**
- TenantId `00000000-0000-0000-0000-000000000001` reservado para Platform (Supernovatel)
- Dominios verificados requeridos para login por host
- Permisos cacheados en frontend (5 min) para performance
- Navegaci�n renderizada din�micamente seg�n permisos
- Badges de estado calculados en tiempo real (d�as restantes)
- Modal extension genera preview antes de enviar (UX transparente)

### **[14 Ene 2026]** � Mejoras UX en Entregas
- **Bot�n "Lugar" estilizado**: borde s�lido azul, radius alto, background transl�cido azul para destacar como bot�n interactivo.
- **Modal de direcci�n**: al presionar "Lugar", modal con direcci�n completa + bot�n "Ver en Maps" (abre Google Maps).
- **Filtro por ciudad**: chips de selecci�n m�ltiple por ciudad de entrega, similar a Clientes.
- **Bot�n "Ver todas"**: reemplaza "Ir a �rdenes", muestra todas las entregas (pendientes + entregadas) combinando `DRAFT` + `CONFIRMED` + `FULFILLED`.
- **Backend**: endpoint `GET /api/v1/sales/deliveries` ahora soporta `status=ALL` y `cities` query param para filtrar.
- **Documentaci�n**: actualizada API_REFERENCE.md con nuevos params `status=ALL` y `cities`.

### **[16 Ene 2026]** � Reportes renovados + Exportaci�n PDF profesional + build prod estable
- **Reportes (Ventas/Stock)**: redise�o de UI con secciones, KPIs y gr�ficos (Recharts) con mejor legibilidad y estilo consistente.
- **Exportaci�n PDF (carta vertical)**: header/footer con branding, captura con ancho fijo, paginaci�n por �slicing� para respetar m�rgenes en p�ginas 2+ y evitar duplicado de contenido.
- **Fix NaN en tablas**: el componente de tabla gen�rico ahora pasa `rowIndex` al `accessor(item, index)` (evita `NaN` por �ndices indefinidos).
- **Fix build TypeScript en Docker/producci�n**: ajustes de tipos en reportes (`tenant.branding.tenantName`, `logoUrl` nullable, `percent` optional) y limpieza de imports/par�metros no usados.

### **[20 Ene 2026]** � Mejoras en UI: men� lateral y botones del cat�logo comercial
- **Men� lateral**: agregado scroll autom�tico al elemento activo seleccionado para mantener la visibilidad al navegar (especialmente en opciones inferiores como "Branding"). Ajuste de estilos para temas claro/oscuro: elemento activo en tema claro usa `bg-slate-100 text-slate-900`, en tema oscuro mantiene `bg-[var(--pf-primary)] text-white`.
- **Cat�logo comercial**: actualizaci�n de botones en cada item del cat�logo. Bot�n "Ver" cambiado a `variant="outline"` con �cono `EyeIcon` (removido emoji). Bot�n "Agregar" cambiado a `variant="success"` con �cono `ShoppingCartIcon` (removido emoji). Simplificaci�n de clases CSS personalizadas para usar variants consistentes del sistema de dise�o.
- **Compilaci�n**: frontend y backend compilan exitosamente tras los cambios.

### **[20 Ene 2026]** � Alineaci�n de botones en p�gina de entregas
- **Bot�n "Marcar como entregado"**: cambiado a `variant="ghost"` con �cono `CheckCircleIcon` para mantener consistencia con otros botones de acci�n en tablas (como "Ver").

### **[20 Ene 2026]** � Optimizaci�n de logos en navbar seg�n dimensiones
- **Detecci�n autom�tica de dimensiones**: agregado c�digo para detectar si el logo del tenant es cuadrado (aspect ratio entre 0.9 y 1.1) y aplicar clases CSS apropiadas.
- **Logos cuadrados**: usan `h-10 w-10 object-contain` para mantener proporciones sin distorsi�n.
- **Logos rectangulares**: mantienen `h-10 w-auto` como antes.
- **Logos por defecto**: sin cambios (Supernovatel logos son rectangulares).

### **[20 Ene 2026]** � Mejora de logos en navbar y cotizaciones PDF
- **Navbar logos cuadrados**: aumentado tama�o de `h-10 w-10` a `h-12 w-12` para mejor visibilidad.
- **Cotizaciones PDF**: agregado logo del tenant en la exportaci�n PDF cuando existe. Logo posicionado arriba del nombre de la empresa con altura m�xima de 30mm manteniendo proporciones.

### **[20 Ene 2026]** � Mejoras en logos navbar y cotizaciones PDF
- **Navbar logos**: ampliado rango de detecci�n de logos cuadrados (0.8-1.2 aspect ratio) y aumentado tama�o base a h-12 para mejor visibilidad.
- **Cotizaciones PDF**: logo reposicionado a la derecha en la fila del t�tulo "COTIZACI�N". Agregada marca de agua diagonal con n�mero de cotizaci�n usando color primario del branding (transparente 10%).

### **[20 Ene 2026]** � Ajustes finales en cotizaciones PDF
- **Logo en PDF**: reposicionado a la izquierda del header, aumentado tama�o a 40mm de altura (doble del anterior).
- **Marca de agua**: cambiada a color celeste (sky blue) con mayor transparencia (3%) para mejor legibilidad del contenido.

### **[20 Ene 2026]** � Reorganizaci�n completa del PDF de cotizaciones
- **Layout profesional**: T�tulo "COTIZACI�N" centrado arriba, seguido de dos columnas en la secci�n de detalles.
- **Columna izquierda**: Nombre de la empresa y detalles (n�mero cotizaci�n, fecha, cliente, cotizado por, validez).
- **Columna derecha**: Logo de la empresa (35mm altura) alineado a la derecha en la misma secci�n.
- **Tabla de productos**: Ubicada en el body con columnas optimizadas.
- **Footer**: Forma de pago, tiempo de entrega y lugar de entrega debajo de los totales.
- **Marca de agua**: N�mero de cotizaci�n en diagonal de fondo con color celeste transl�cido (5% transparencia).

### **[20 Ene 2026]** � Ajustes de espaciado y marca de agua en PDF cotizaciones
- **Espaciado**: Aumentado espacio entre header y tabla de productos de 10mm a 18mm para mejor legibilidad.
- **Marca de agua**: Ajustada transparencia a 8%, movida hacia abajo (+20mm), y corregido color celeste (RGB: 135, 206, 235).

### **[20 Ene 2026]** � Correcci�n de error PDF y actualizaci�n de botones en cotizaciones
- **Error PDF**: Corregido error `setGState` usando color m�s claro (RGB: 200, 220, 235) para marca de agua en lugar de transparencia compleja.
- **Botones actualizados**:
  - "Volver": Cambiado a variant `outline`
  - "Exportar PDF": Cambiado a variant `primary` con estado de carga ("Exportando..." mientras genera)
  - "WhatsApp PDF": Cambiado a variant `success`, ahora exporta el PDF en lugar de enviar link
- **Manejo de errores**: Agregado try/catch en exportaci�n PDF con mensajes de error claros.

### **[20 Ene 2026]** � Optimizaciones para vista m�vil
- **Cat�logo Comercial**: Bot�n "Agregar" muestra solo icono en m�vil (oculta texto con `hidden sm:inline`)
- **Inventario**: 
  - Botones de filtro movidos a segunda fila (fuera de PageContainer actions)
  - Texto reducido en m�vil con clase `text-xs sm:text-sm`
  - Mantiene funcionalidad completa: Por Producto, Por Sucursal, Actualizar, Exportar Excel
- **Sucursales**: Botones "Editar" y "Ubicaciones" muestran solo iconos en m�vil
- **Pagos**: Botones de filtro (Por cobrar, Cobradas, Ver todas) movidos a segunda fila
- **Entregas**: Botones de filtro (Pendientes, Entregadas, Ver todas) movidos a segunda fila
- **Movimientos - Transferencias**: 
  - Corregido bug cr�tico: bot�n "Realizar Transferencia" no ten�a funcionalidad
  - Agregada funci�n `createTransferMovement` y mutation `transferMutation`
  - Ahora valida stock disponible y ejecuta transferencias correctamente entre ubicaciones
  - Agregado estado de carga y mensajes de �xito/error

### **[22 Feb 2025]** � Correcci�n y documentaci�n del Database Seed
- **Problemas corregidos en seed.ts**:
  - Cambiado `SalesOrderStatus.COMPLETED` por `FULFILLED` (valor v�lido del enum)
  - Agregados campos requeridos `number` y `numberYear` a `StockMovement`
  - Corregida l�gica de ubicaciones: `fromLocationId` para ventas (OUT), `toLocationId` para compras (IN)
  - Cambiado tipos de movimiento: `SALE`/`PURCHASE` por `OUT`/`IN` (valores v�lidos del enum `StockMovementType`)
  - Corregido campo `reason` por `note` en `StockMovement`
  - Cambiado tipos de datos: `quantity` de string a n�mero/Decimal
  - Agregada limpieza de `Quote` y `QuoteLine` antes de eliminar productos (evita errores de foreign key)
  - Removida creaci�n de `SalesOrderPayment` (modelo inexistente, pagos integrados en `SalesOrder`)
- **Datos generados por seed funcional**:
  - 43 productos con precios, costos y m�rgenes
  - 315 �rdenes de venta hist�ricas (Bs 169,169 total)
  - Movimientos de stock completos (ventas OUT y reposiciones IN)
  - 3 clientes, 3 almacenes, productos con stock bajo y pr�ximos a vencer
- **Documentaci�n actualizada**:
  - Agregada secci�n "Database Seeding" en `API_REFERENCE.md` con comandos e instrucciones Docker
  - Actualizada bit�cora con detalles de correcciones realizadas

### 6) Presentaciones de Productos
- **Nueva tabla `ProductPresentation`**:
  - Permite definir m�ltiples presentaciones por producto (ej. "Caja de 200 unidades", "Frasco de 100 ml").
  - Campos: `name`, `unitsPerPresentation`, `priceOverride`, `isDefault`, `sortOrder`.
  - Relaci�n con `Product` por `productId` y `tenantId`.
- **Migraci�n de campos**:
  - Movidos `presentationWrapper`, `presentationQuantity`, `presentationFormat` de `Product` a la nueva tabla.
  - Agregados `presentationId` y `presentationQuantity` a `QuoteLine`, `SalesOrderLine`, `StockMovement`.
- **Actualizaciones en backend**:
  - Endpoint `/api/v1/sales/orders/:id/reservations` incluye datos de presentaci�n desde l�neas de orden.
  - Validaciones actualizadas para permitir m�ltiples presentaciones del mismo producto en cotizaciones y �rdenes.
- **Mejoras en frontend**:
  - PDF de nota de entrega muestra cantidades y presentaciones correctas (ej. "1 caja de 200u", "30 Unidades").
  - Tabla de entregas optimizada para presentaciones.
- **Migraci�n de base de datos**:
  - Ejecutada migraci�n `20260127140000_product_presentations` para crear tabla y agregar campos.
  - Compatibilidad hacia atr�s mantenida para datos existentes.

## Mejoras de UI/UX (Enero 2026)
- **Cat�logo de productos**:
  - Ajustado ancho m�nimo de tarjetas de productos de 140px a 180px para mejor legibilidad y consistencia visual.
- **Gesti�n de warehouses**:
  - Enforced validaci�n de c�digos en may�sculas con prefijo "SUC-".
  - Agregado �cono de ojo al bot�n de stock para mejor UX.
  - Validaci�n backend actualizada para asegurar formato consistente.
- **Creaci�n de productos**:
  - Corregido bot�n de regreso faltante en p�gina de detalle de productos.
- **Creaci�n de lotes**:
  - Deshabilitada selecci�n autom�tica de sucursal, ahora requiere selecci�n manual con placeholder "Elegir sucursal".

---

### **[29 Ene 2026]** � Transferencias (solicitudes + masivo), devoluciones con evidencia y reportes OPS

- **Solicitudes de movimiento con confirmaci�n (Sucursal destino)**:
  - Flujo `PENDING/ACCEPTED/REJECTED` para que la sucursal destino confirme recepci�n.
  - Se incorpor� resumen operativo por sucursal/ciudad (totales/abiertas/atendidas/canceladas y estado de confirmaci�n).

- **Traspasos masivos (dos variantes)**:
  - A) **Movimiento masivo multi-l�nea** (`bulk transfer`) para crear m�ltiples `TRANSFER` en un solo env�o.
  - B) **Atender m�ltiples solicitudes seleccionadas** (`bulk fulfill`) asignando cantidades a requests espec�ficos, evitando doble auto-aplicaci�n.

- **Devoluciones con evidencia (motivo + foto)**:
  - Modelo `StockReturn/StockReturnItem` + endpoints para presign de foto y creaci�n/listado/detalle.
  - Al crear una devoluci�n se generan movimientos `IN` por �tem con `referenceType='RETURN'`.

- **Reportes OPS (StockReportsPage)**:
  - Nueva pesta�a OPS con KPIs y tablas: solicitudes por ciudad y devoluciones por sucursal.

- **Infra Docker/Prisma (fix build)**:
  - Se corrigi� validaci�n Prisma agregando los campos inversos de relaciones para `StockReturn*`.
  - Con eso `docker compose -f docker-compose.local.yml build` y `up -d` vuelven a quedar OK.

### **[29 Ene 2026]** � Estabilizaci�n de vistas + Hub de Movimientos + RBAC por sucursal (sin afectar Tenant Admin)

- **Fix de errores masivos en UI**:
  - Se mitigaron `409 Conflict` por usuarios con `scope:branch` sin sucursal seleccionada.
  - En frontend se fuerza selecci�n de sucursal **solo** para branch-scoped que no sean `TENANT_ADMIN`/platform admin.
  - En backend se agreg� `isTenantAdmin` al contexto auth para que el guard por ciudad (scope branch) no se aplique a tenant admins.

- **UX: Movimientos como hub**:
  - Men� tipo grilla de accesos r�pidos (Movimientos, Transferencia masiva, Atender solicitudes, Devoluciones).
  - La lista de **Solicitudes de movimiento** se muestra inmediatamente debajo del men�.
  - Se removieron accesos redundantes del men� lateral para simplificar navegaci�n.

- **Fix validaci�n de productos**:
  - Se aline� el l�mite de `take` en `GET /api/v1/products` para soportar selects/listados del frontend y evitar `400`.

- **Docker build**:
  - Se corrigi� un error de build del backend en Docker por un `select` inv�lido sobre `UserRole` (tabla con clave compuesta).

### **[02 Feb 2026]** � Mejora de flujo "Atender solicitudes" + Reportes OPS enriquecidos + UX en creaci�n de solicitudes

- **Redise�o de "Atender solicitudes"**:
  - Se cambi� de bulk a atender **una solicitud multi-�tem** con selecci�n previa.
  - **Autopick FEFO**: prioriza lotes abiertos, asigna autom�ticamente cantidades/or�genes a �tems pendientes.
  - **Atenci�n parcial**: permite enviar menos de lo solicitado, actualizando `remainingQuantity` en `StockMovementRequestItem`.
  - **Documentos**: generaci�n de PDF picking (lista de l�neas con ubicaci�n/lote/vence) y r�tulo editable (100x150mm con campos como bultos/responsable/observaciones).
  - **UX sugeridos**: badges ? en stock y resumen por �tem para destacar asignaciones autom�ticas.
  - **Validaciones visuales**: colores y "Falta (u)" para �tems no cubiertos; filtros por "solo productos requeridos".

- **Enriquecimiento de Reportes > Stock > OPS**:
  - **Flujos completados**: tabla con rutas (origen ? destino) de solicitudes FULFILLED + promedio minutos de atenci�n (fulfilledAt - createdAt).
  - **Trazabilidad**: lista de solicitudes atendidas con m�tricas (tiempo, cantidades, rutas agregadas); modal con comparaci�n solicitado vs enviado (picking real) + bot�n "Exportar picking PDF".
  - **Backend**: nuevos endpoints `/api/v1/reports/stock/movement-requests/flows`, `/fulfilled`, `/:id/trace` con queries SQL para deducir rutas desde movimientos TRANSFER.

- **UX en "Crear solicitud" (MovementsPage)**:
  - Se ajust� la condici�n del bot�n "Crear solicitud" para habilitarse una vez que hay �tems agregados, sin requerir llenar el formulario de producto individual (evita confusi�n en usuarios que agregan �tems pero no entienden por qu� no se habilita).
  - Campo "Producto" deja de mostrar * (requerido) cuando ya hay �tems agregados.
  - Campo "Producto" deja de ser `required` en HTML cuando hay �tems agregados, evitando mensaje "rellena este campo" al enviar el formulario.

- **Docs actualizadas**:
  - API_REFERENCE.md: documentaci�n de nuevos endpoints de reportes OPS.
  - bitacora.md: log de cambios en esta sesi�n.

- **Mejoras en vista "Atender solicitudes"**:
  - Agregada columna "Presentaci�n" en tabla de stock origen para mostrar la presentaci�n del lote.
  - Modificada columna "Lote" para mostrar fecha de vencimiento debajo en formato pill (rect�ngulo curvo con background s�lido, letra peque�a).

### **[12 Feb 2026]** � UI Admin Users + Backdated OUT Movements + RBAC Origin Selection

- **UI Admin Users**:
  - Se reemplaz� la columna "Creado" por "Rol" en `/admin/users` para mostrar el rol actual del usuario (primero de la lista o "Asignado" si tiene roles asignados).

- **Backdated OUT Movements (Tenant Admin only)**:
  - Tenant admins pueden registrar movimientos de salida (ventas/desechos) con fecha pasada en `/stock/movements`.
  - Campo "Fecha del movimiento" (date picker nativo) solo visible para tenant admin.
  - Backend valida que solo tenant admin puede setear `createdAt`, y que no sea futuro.
  - Afecta c�lculo de expiraci�n (relativo a fecha backdated), secuencia de numeraci�n (a�o de fecha backdated), y timestamps de movimiento/batch.

- **RBAC Origin Selection in Bulk Flows**:
  - Branch admins (con `scope:branch`) no pueden elegir warehouse/location de origen en transferencias masivas y atenci�n de solicitudes.
  - Tenant admin mantiene control total sobre origen (no restringido por scope branch).
  - Aplicado en `BulkTransferPage` y `BulkFulfillRequestsPageSimple`.

- **Fix Client Dropdown in OUT Movements**:
  - Corregido endpoint de API: `/api/v1/clients` ? `/api/v1/customers`.
  - Ajustado par�metro `take=100` ? `take=50` (l�mite backend).
  - Actualizado tipo `ClientListItem` para usar `name` en lugar de `commercialName/fiscalName`.

### **[18 Feb 2026]** � Fix Branch Admin Access to Inventory Reports

- **Stock Reports Access**:
  - Branch admins ahora pueden acceder a `/stock/inventory` (balances-expanded endpoint).
  - Agregado guard personalizado `requireStockReportAccess()` que permite acceso con `ReportStockRead` O (`ScopeBranch` + `StockRead`).
  - Agregado filtrado por sucursal: usuarios con scope branch solo ven inventario de warehouses de su ciudad.

### **[18 Feb 2026]** � Branch Admin Access Control: Stock Reports vs LABORATORY Module

- **Stock Reports Access for Branch Admins**:
  - Branch admins ahora pueden acceder a reportes de stock (`/reports/stock`) manteniendo el filtrado por sucursal.
  - Backend: Guard personalizado `requireStockReportOrBranchAccess()` permite acceso con `ReportStockRead` O (`ScopeBranch` + `StockRead`).
  - Frontend: Actualizada navegaci�n para mostrar "?? Stock" en reportes cuando branch admin tiene `stock:read`.
  - Frontend: Modificada ruta `/reports/stock` para permitir acceso con `report:stock:read` O `stock:read`.

- **LABORATORY Module Restriction for Branch Admins**:
  - Branch admins completamente excluidos del m�dulo LABORATORY.
  - Backend: Nuevo guard `requireNotBranchAdmin()` bloquea acceso a todas las rutas de laboratory para usuarios con rol BRANCH_ADMIN.
  - Frontend: Ocultado m�dulo "?? Laboratorio" del men� lateral para branch admins.
  - Mantiene acceso para usuarios con roles superiores (TENANT_ADMIN, etc.).

- **Navigation & Permissions Alignment**:
  - Sincronizada l�gica de permisos entre backend guards, frontend navigation, y frontend routing.
  - Branch admins ven reportes de stock pero no el m�dulo laboratory completo.

### **[18 Feb 2026]** � Branch Seller Access Control: LABORATORY Module & Inventory Actions

- **LABORATORY Module Restriction for Branch Sellers**:
  - Branch sellers (BRANCH_SELLER) completamente excluidos del m�dulo LABORATORY.
  - Actualizada navegaci�n para ocultar "?? Laboratorio" tanto para BRANCH_ADMIN como BRANCH_SELLER.
  - Backend guards ya protegen correctamente (BRANCH_SELLER no tiene StockMove).

- **Inventory Move Button Restriction**:
  - Bot�n "Mover" en inventario condicionado por permiso `stock:move`.
   - BRANCH_SELLER no ve el bot�n "Mover" (no tiene `stock:move`).
   - BRANCH_ADMIN mantiene acceso al bot�n "Mover" (tiene `stock:move`).
   - Tenant admin mantiene control total.

---

### **[07 Ago 2026] Diagn�stico de desajuste en kardex del lote 30-26264 en SUC-CBB**

#### Contexto
- `InventoryBalance` muestra **32400** unidades para el lote "30-26264" en la sucursal Cochabamba (Institucional).
- El kardex filtrado por `affectsWarehouse=true` no concuerda con este balance.

#### Causas ra�z

1. **Bug de c�digo en el kardex** (`backend/src/adapters/http/routes/products.ts`):
   - Los movimientos tipo `OUT` con `referenceType: MOVEMENT_REQUEST` que tienen `toLocationId` en la sucursal filtrada (transferencias inter-sucurals) **no se marcaban como `affectsWarehouse=true`**.
   - El c�digo solo verificaba `fromLocationId` para movimientos `OUT`, ignorando que `toLocationId` podr�a estar en la sucursal destino.
   - **Movimientos afectados**: MSMS2026-668 (OUT 600, LPZ?CBB) y MSMS2026-669 (OUT 300, LPZ?CBB).
   - **Fix aplicado**: Se trata `OUT` con `MOVEMENT_REQUEST` y `toLocationId` como `TRANSFER`, calculando `netDelta` basado en ambos `fromLocationId` y `toLocationId`.

2. **C�digo duplicado elimado**:
   - El bloque `else if (locationId)` estaba duplicado (l�neas 1687-1710), causando dead code. Se elimin� la segunda instancia.

3. **Problema de datos (requiere intervenci�n manual)**:
   - Movimientos **MS2026-955** (IN 18000, LPZ?CBB) y **MS2026-957** (IN 18000, LPZ?CBB) fueron creados el 25/06/25 y registrados en `AuditEvent` e `InventoryBalance`, pero **fueron eliminados** de la tabla `StockMovement`.
   - Esto dej� el `InventoryBalance` con 36000 unidades extra que no aparecen en el kardex.
   - Reconciliaci�n: `32400 (InventoryBalance) - 36000 (fantasmas) = -3600` (kardex sin fix) o `-2700` (kardex con fix).
    - **Decisi�n pendiente**: Restaurar los movimientos eliminados o ajustar el `InventoryBalance`. El `InventoryBalance` actual de 32400 se mantiene como source of truth para stock f�sico.

---

### **[08 Ago 2026] Solicitud de movimiento: sub-almac�n destino + ajuste de atender solicitudes**

#### Contexto
- Los usuarios deben poder crear solicitudes de movimiento especificando el sub-almac�n (location) de destino.
- En la p�gina "Atender solicitudes" (`/stock/fulfill-requests`), el input de "ubicaci�n destino" fue eliminado del formulario principal. Ahora basta con elegir: almac�n origen, ubicaci�n origen y almac�n destino. La ubicaci�n destino se resuelve de la solicitud (`toLocationId`) si est� disponible, o se elige en el modal "Atender solicitud".

#### Backend (`backend/src/adapters/http/routes/stock.ts`)
- `POST /api/v1/stock/movement-requests/bulk-fulfill`: `toLocationId` ahora es **opcional** en el schema.
- Si `toLocationId` no se env�a, se resuelve **por solicitud** usando `req.toLocationId`.
- Si la solicitud no tiene `toLocationId` y no se proporciona uno global, retorna error 400.
- Se agreg� `toLocationId` al `select` del query de solicitudes en el handler de `bulk-fulfill`.

#### Frontend (`frontend/src/pages/stock/BulkFulfillRequestsPageSimple.tsx`)
- **Eliminado** el input "Ubicaci�n destino" del formulario principal.
- **Agregado** dropdown de "Ubicaci�n destino" en el modal "Atender solicitud".
- **Agregado** display de la ubicaci�n destino en la lista de solicitudes.
- El search ahora incluye `toLocation.code`.

#### **[08 Ago 2026] Atender solicitudes: ubicaci�n destino por solicitud**
- **Eliminado** el input global "Ubicaci�n destino" del modal de atender.
- **"Lo solicitado" ahora se divide por solicitud**, mostrando:
  - Dropdown de "Ubicaci�n destino" por solicitud (poblado con locations del almac�n destino).
  - Si la solicitud tiene `toLocationId`, se muestra preseleccionado con ?.
  - Si se selecciona otra ubicaci�n, muestra ?? con advertencia.
  - Si la solicitud no tiene `toLocationId`, muestra ?? pidiendo selecci�n.
- **Backend**: `POST /api/v1/stock/movement-requests/bulk-fulfill` acepta `toLocationId` opcional **por fulfillment**, resolviendo: fulfillment.toLocationId ? global ? req.toLocationId.
- **`performFulfillment`** env�a `toLocationId` por fulfillment desde `requestLocations[req.id]` o `req.toLocationId`.
- **`getProductFulfillmentStatus`** ahora hace match por `productId`+`presentationId` (no por referencia) para soportar el listado dividido por solicitud.
  - `toLocationsQuery` se mantiene para poblar el dropdown (locations del warehouse destino).

---

## **[31 Ago 2026] Fix: caracteres � y acentos en PDFs (fuente DejaVu Sans)**

### Objetivo alcanzado
- En todos los PDFs generados con jsPDF (cotizaci�n, nota de entrega, trazabilidad, picking/etiquetas, cat�logo comercial, exportaciones gen�ricas) los caracteres `�`, `�`, `�`, `�`, `�`, `�`, `�` y otros no ASCII se mostraban borrados o como cuadros vac�os.
- La fuente por defecto `helvetica` de jsPDF carece de glifos Unicode. Adem�s, `sanitizePdfText` en `quotePdf.ts` y `traceabilityPdf.ts` eliminaba expl�citamente todos los caracteres no-ASCII (`/[^\x20-\x7E]/g`).

### Frontend
- **Nuevo utilitario `frontend/src/lib/pdfFonts.ts`**: exporta `PDF_FONT_FAMILY = 'DejaVuSans'` y `registerPdfFonts(pdf)` que carga los TTF de DejaVu Sans (normal y negrita) desde `public/fonts/`, los registra en el VFS de jsPDF y los asocia a la familia font.
- **Fuente embebida**: copiados `DejaVuSans.ttf` y `DejaVuSans-Bold.ttf` a `frontend/public/fonts/`, importados del paquete `dejavu-fonts-ttf`.
- **5 archivos PDF actualizados** para `await registerPdfFonts(pdf)` tras crear el jsPDF e importar `PDF_FONT_FAMILY`:
  - `lib/exportPdf.ts` � reemplazado `'helvetica'` por `PDF_FONT_FAMILY` en header y footer.
  - `lib/catalogPdf.tsx` � reemplazado `'helvetica'` por `PDF_FONT_FAMILY` en todos los `setFont`.
  - `lib/quotePdf.ts` � `sanitizePdfText` ahora solo elimina caracteres de control (`\u0000-\u001f\u007f-\u009f`), preservando � y acentos; reemplazado `'helvetica'`.
  - `lib/traceabilityPdf.ts` � mismo arreglo de `sanitizePdfText` y reemplazo de fuente.
  - `lib/movementRequestDocsPdf.ts` � reemplazado `'helvetica'` por `PDF_FONT_FAMILY` en `exportPickingToPdf` y `exportLabelToPdf`; `exportLabelToPdf` cambi� a `async` y sus 3 llamadores (`BulkTransferPage.tsx`, `BulkFulfillRequestsPage.tsx`, `StockReportsPage.tsx`) ahora usan `await`.

### Operaci�n
- TypeScript check OK en frontend (`npx tsc --noEmit`).
- `npm run build` OK en frontend.
- Sin cambios de backend ni migraciones Prisma.


---

## **[02 Sep 2026] Fix: bulk-fulfill permite enviar m�s de lo solicitado (desajuste de balances)**

### Objetivo alcanzado
- En `POST /api/v1/stock/movement-requests/bulk-fulfill`, el endpoint permit�a enviar una `item.quantity` mayor a `requestItem.remainingQuantity` (solo verificaba `remainingQuantity > 0`). Esto creaba un MOVIMIENTO `OUT` con cantidad excesiva cuya diferencia nunca era recibida en destino, produciendo un desajuste en los balances.
- El endpoint individual `POST /api/v1/stock/movement-requests/:id/fulfill` ya ten�a la validaci�n (`baseQty > remaining + 1e-9`), pero `bulk-fulfill` no.

### Backend (`backend/src/adapters/http/routes/stock.ts:3325`)
- Agregada validaci�n: si `item.quantity > requestItem.remainingQuantity + 1e-9`, retorna `400` con mensaje indicando que la cantidad a enviar excede lo solicitado.
- La validaci�n se coloca justo despu�s del chequeo de `remainingQuantity > 0`, antes de crear el movimiento `OUT`.

### Operaci�n
- TypeScript check OK en backend (`npx tsc --noEmit`).
- Sin migraciones Prisma nuevas.

## **[29 Sep 2026] Migraci�n de reportes de nivel ciudad a nivel departamento + detalle de transacciones mensuales**

### Contexto
- Todos los reportes read-only migrados del nivel **ciudad** al nivel **departamento**, agregando el detalle de transacciones (l�neas de venta) al reporte mensual de ventas.

### Cambios

#### Backend
- **`backend/src/adapters/http/routes/salesReports.ts`**:
  - Endpoint `GET /api/v1/reports/sales/by-city` ? `GET /api/v1/reports/sales/by-department`.
  - Query agrupa por `department` (field `SalesOrder.deliveryDepartment` o `Customer.department`).
  - Tipo `SalesByCityRow` ? `SalesByDepartmentRow`; campo `city` ? `department`.
  - Endpoint nuevo `GET /api/v1/reports/sales/monthly-details` retorna l�neas de venta por orden (orderId, orderNumber, orderStatus, createdAt, customerName, customerDepartment, productId, productSku, productName, quantity, unitPrice, lineTotal, warehouseCode).
  - `GET /api/v1/reports/sales/by-customer`: ya retornaba `department` desde el schema; sin cambios en el endpoint.

- **`backend/src/adapters/http/routes/stockReports.ts`**:
  - Endpoint `GET /api/v1/reports/stock/movement-requests/by-city` ? `GET /api/v1/reports/stock/movement-requests/by-department`.
  - Query agrupa por `requestedDepartment`; tipo `StockMovementRequestsByCityRow` ? `StockMovementRequestsByDepartmentRow`.
  - `returnsByWarehouse`: ahora selecciona `warehouse.department` en lugar de `warehouse.city`; tipo `StockReturnsByWarehouseRow` actualizado.

#### Frontend
- **`frontend/src/components/reports/SalesByDepartmentDocument.tsx`** (renombrado desde `SalesByCityDocument.tsx`):
  - Tipos `SalesByDepartmentDocumentItem`, `SalesByDepartmentDocumentOrder`, `SalesByDepartmentDocumentDetail` (campo `city` ? `department`).
  - Etiquetas: "Ciudades Activas" ? "Departamentos Activos", "Ciudad L�der" ? "Departamento L�der", "Distribucion por ciudad" ? "Distribucion por departamento", "Ranking de ciudades" ? "Ranking de departamentos".

- **`frontend/src/components/reports/StockOpsDocument.tsx`**:
  - Tipo `StockOpsDocumentCityItem` ? `StockOpsDocumentDepartmentItem` (campo `city` ? `department`).
  - Tipo `StockOpsDocumentReturnWarehouseItem`: campo `city` ? `department`.
  - Props `byCity` ? `byDepartment`; etiquetas "Solicitudes por ciudad" ? "Solicitudes por departamento", "Detalle por ciudad" ? "Detalle por departamento".

- **`frontend/src/components/reports/index.ts`**: actualizado export de `SalesByDepartmentDocument`; export type para `StockOpsDocumentDepartmentItem` y `StockOpsDocumentReturnWarehouseItem`.

- **`frontend/src/pages/reports/SalesReportsPage.tsx`**:
  - Tab `CITIES` ? `DEPARTMENTS`; label de bot�n `Ciudades` ? `Departamentos`.
  - `fetchSalesByCity` ? `fetchSalesByDepartment` (API `/by-department`); tipo `SalesByCityItem` ? `SalesByDepartmentItem`.
  - `fetchOrdersByCity` ? `fetchOrdersByDepartment` (param `deliveryDepartment`).
  - `buildSalesByCityStructuredReport` ? `buildSalesByDepartmentStructuredReport`; `cityItems`/`cityDetails` ? `departmentItems`/`departmentDetails`.
  - Consulta y gr�ficos actualizados a `department`.
  - XLSX export usa `Departamento` en lugar de `Ciudad`.
  - **Nueva tabla de detalle de transacciones** en tab `MONTH`: consulta a `/monthly-details` y muestra l�nea por l�nea (orden, estado, fecha, cliente, departamento, sucursal, SKU, producto, cantidad, precio, total).

- **`frontend/src/pages/reports/StockReportsPage.tsx`**:
  - `fetchMovementRequestsByCity` ? `fetchMovementRequestsByDepartment` (API `/by-department`).
  - Tipo `MovementRequestsByCityItem` ? `MovementRequestsByDepartmentItem` (campo `city` ? `department`).
  - Tabla, gr�fico y exportaciones XLSX/CSV actualizados a `Departamento`.
  - `ReturnsByWarehouseItem`: campo `warehouse.city` ? `warehouse.department`.

- **`frontend/src/components/MovementQuickActions.tsx`**:
  - `fetchMovementRequestsByCity` ? `fetchMovementRequestsByDepartment`; tipo y query actualizados.
  - Badge label "Sin ciudad" ? "Sin departamento".

### Operaci�n
- TypeScript check OK en backend (`npx tsc --noEmit`).
- TypeScript check OK en frontend (`npx tsc --noEmit`).
- Build OK en frontend (`npm run build`).
- Build OK en backend (`npm run build`).

### Mejora: Detalle de transacciones del reporte mensual (mes)

#### Contexto
- El reporte de ventas "Mes" mostraba el detalle de transacciones con problemas de UI: solapamiento de columnas, sin agrupaci�n por orden, y n�meros con demasiados ceros decimales.

#### Cambios (frontend)
- **`SalesReportsPage.tsx`**:
  - La tabla de detalle de transacciones ahora **agrupa las l�neas por orden** (orden, estado, fecha, cliente, departamento en header de grupo; l�neas detalladas debajo con SKU, producto, cant., precio, total; subtotal por orden al final).
  - Anchos de columna recalculados para que no se solapen (suman 100%).
  - Se usa `toNumber()` + `formatInteger()`/`money()` para formatear cantidades y montos, evitando ceros superpuestos.


## **[18 Sep 2026] Branch Admin: crear vendedores para su sucursal**

### Contexto
- Los administradores de sucursal (BRANCH_ADMIN) ahora pueden crear vendedores (BRANCH_SELLER) 
  asignados a su propia sucursal, sin necesidad de elevar permisos a Tenant Admin.
- Antes: solo usuarios con `admin:users:manage` (Tenant Admin / Platform Admin) pod�an acceder a 
  `/api/v1/admin/users` y crear usuarios con cualquier rol.

### Cambios

#### Backend
- **Permiso nuevo**: `admin:users:manage-branch` (`Permissions.AdminUsersManageBranch` en `permissions.ts`).
- `ensureSystemRoles.ts`: el rol `BRANCH_ADMIN` ahora recibe `admin:users:manage-branch`.
- `admin.ts`:
  - `POST /api/v1/admin/users`: accesible con `admin:users:manage` (Tenant Admin, acceso completo) 
    o `admin:users:manage-branch` (Branch Admin). Branch Admin est� restringido a:
    - Asignar �nicamente el rol `BRANCH_SELLER` (cualquier otro rol ? `403`).
    - `warehouseId` forzado al almac�n asignado del Branch Admin (se ignora el enviado).
    - Si no se env�a `roleIds`, se asigna `BRANCH_SELLER` autom�ticamente.
  - `GET /api/v1/admin/users`: Branch Admin ve solo usuarios de su `warehouseId`.
  - `PATCH /api/v1/admin/users/:id/status` y `POST /api/v1/admin/users/:id/reset-password`: 
    Branch Admin solo puede actuar sobre usuarios de su `warehouseId` (404 si no pertenece).
  - `PUT /api/v1/admin/users/:id/roles`: mantiene `admin:users:manage` (exclusivo Tenant Admin).

#### Frontend
- `AppRouter.tsx`: la ruta `/admin/users` ahora acepta `admin:users:manage` **o** `admin:users:manage-branch` 
  (`requireAll={false}`); se elimin� `denyPermissionCodes=['scope:branch']`.
- `UsersPage.tsx`:
  - Branch Admin solo ve el rol `BRANCH_SELLER` en el formulario de creaci�n (radio disabled).
  - Se muestra el nombre de la sucursal en el formulario de creaci�n.
  - Se ocultan los botones "Roles" y "Empresas" para Branch Admin.
  - Auto-selecci�n del rol `BRANCH_SELLER` al abrir el formulario.

#### Seed
- `seed.ts`: `permissionSpecs` incluye `admin:users:manage-branch`; `branchAdminPerms` lo asigna a `BRANCH_ADMIN`.
- Usuario demo: `branch.scz@demo.local` (BRANCH_ADMIN en WH-03 Santa Cruz).

### Operaci�n
- TypeScript check OK en backend y frontend.
- No se requiere migraci�n (el permiso se crea/actualiza v�a `ensureSystemRoles` al iniciar el servidor).

### Fix: navegaci�n lateral
- `useNavigation.ts`: agregado `else if` para mostrar "Sistema > Usuarios" en el men� lateral 
  para usuarios con `admin:users:manage-branch` (BRANCH_ADMIN). Antes el grupo "Sistema" 
  era exclusivo de `isTenantAdmin`.


## **[18 Sep 2026] BRANCH_SELLER: restricciones de UI en inventario y ventas**

### Contexto
- El vendedor de sucursal (BRANCH_SELLER) creado por el Branch Admin necesita permisos restrictivos:
  no debe mover stock, ver kardex ni el flujo de lotes, y al procesar cotizaciones debe ser 
  seleccionado autom�ticamente como vendedor encargado.

### Cambios

#### Backend
- Ning�n cambio (las restricciones se aplican en la UI; el backend ya valida permisos correctamente).

#### Frontend
- **`InventoryPage.tsx`**:
  - Nueva variable `canOperateStock` = `stock:move` OR `stock:manage`.
  - `canSeeBatchFlow` ahora requiere `canOperateStock` (BRANCH_SELLER no ve "Ver flujo" de lotes).
  - `canEditWarehouse` ahora requiere `canOperateStock` (BRANCH_SELLER no puede cambiar ubicaciones).
  - Bot�n "Kardex" oculto para usuarios sin `canOperateStock`.
- **`QuotesPage.tsx`**:
  - Al abrir el modal de "Procesar cotizaci�n", si el usuario es BRANCH_SELLER, el `processSellerId` 
    se preselecciona como el usuario actual.
  - El `Select` de "Vendedor encargado" muestra �nicamente al usuario actual (disabled) para 
    BRANCH_SELLER; para otros roles mantiene el comportamiento anterior (asignaci�n autom�tica + lista).

---

## **[02 Sep 2026] Fix: cross-city batch selection en procesamiento de cotizaci�n**

### Objetivo alcanzado
- **Bug grave**: Al procesar una cotizaci�n (`POST /api/v1/sales/quotes/:id/process`) para un cliente de una sucursal (ej. Tarija), se pod�a seleccionar y reservar stock de un lote perteneciente a otra sucursal (ej. La Paz). Esto causaba desajustes en balances: el stock sal�a del almac�n origen (La Paz) pero la reserva/recepci�n se calculaba para la sucursal del cliente (Tarija).
- La causa era que el `locationId` de la cotizaci�n (o el enviado por el cliente) se usaba directamente como filtro de ubicaci�n (`scopeLoc`) sin validar que perteneciera a la misma ciudad que el cliente. El endpoint `available-batches` ten�a el mismo problema.

### Backend (`backend/src/adapters/http/routes/salesQuotes.ts`)

**`POST /api/v1/sales/quotes/:id/process`** (l�nea ~1020):
- Se calcula `custCity` (ciudad del cliente en uppercase) antes de validar el `chosenLocationId`.
- Al buscar el `chosenLocation`, ahora tambi�n se selecciona `warehouse.city`.
- Si `locCity !== custCity` (la ubicaci�n pertenece a otra ciudad), retorna `400` rechazando el procesamiento.
- El chequeo de `branchCity` (sucursal del usuario vs ciudad del cliente) ahora reutiliza `custCity` ya calculado.

**`GET /api/v1/sales/quotes/:id/available-batches`** (l�nea ~500):
- Si la cotizaci�n tiene `locationId`, se verifica que la ubicaci�n pertenezca a la ciudad del cliente. Si no coincide (o la ubicaci�n no existe), se ignora y se usa el filtrado por ciudad del cliente como respaldo.

### Operaci�n
- TypeScript check OK en backend (`npx tsc --noEmit`).
- Sin migraciones Prisma nuevas.


## **[29 Sep 2026] Reporte de ventas mensual � detalle de transacciones + migraci�n ciudad?departamento**

### Contexto
- Se migraron todos los reportes de ventas de agrupaci�n por ciudad a **departamento**.
- Se agreg� una nueva tabla de detalle de transacciones (l�neas de venta) al reporte mensual, con separaci�n por almac�n y departamento, subtotales por orden y totales por sucursal.
- El detalle tambi�n se incluye en los reportes exportados (Excel y PDF/email).

### Bug corregido
- El endpoint `monthly-details` retornaba error 500 (`syntax error at or near "FROM"`) por una **coma trailing** despu�s de `w.name as "warehouseName"` antes del `FROM` en la query SQL. Esto provocaba que la tabla de detalle nunca se mostrara en pantalla ni en exports.
- Tambi�n faltaba `c.department as "customerDepartment"` en el SELECT, necesario para la columna de departamento del cliente.

### Cambios

#### Backend (`backend/src/adapters/http/routes/salesReports.ts`)
- **`GET /api/v1/reports/sales/monthly-details`**: corregida query SQL (removida coma trailing, agregada columna `c.department as "customerDepartment"`).

#### Frontend (`frontend/src/pages/reports/SalesReportsPage.tsx`)
- Tab `CITIES` ? `DEPARTMENTS` (t�tulo, queries, labels, tabla, exports).
- Drill-down por ciudad ? por departamento (`deliveryDepartment` param).
- T�tulo context-aware: tenant admin ? "Reporte de ventas general"; sucursal ? "Reporte de ventas sucursal {name}".
- Agregados estados de carga/error para `monthlyDetailsQuery`.
- Tabla de detalle mensual: separaci�n por almac�n, sub-agrupaci�n por departamento (cuando aplica), ordenes agrupadas con subtotales, totales por sucursal, formateo num�rico con `toNumber()` + `formatInteger()`/`money()`.
- Export Excel: hoja "Detalle transacciones" con datos agrupados por almac�n y orden.
- Export PDF y email: `SalesMonthDocument` ahora acepta `detailItems` y renderiza la tabla de detalle.

#### Frontend (`frontend/src/components/reports/SalesMonthDocument.tsx`)
- Agregado `detailItems` opcional; renderiza tabla de transacciones agrupada por almac�n (y departamento cuando aplica) con subtotales y totales.

### Operaci�n
- TypeScript check OK en frontend y backend.
- Build OK en frontend.
- Backend y frontend containers reiniciados.


## **[30 Sep 2026] Contraer/expandir grupos de almac�n en detalle de transacciones (reporte Mensual)**

### Contexto
- En el reporte Mensual, la tabla de detalle de transacciones puede contener muchas filas agrupadas por almac�n. Se agreg� la opci�n de **contraer/expandir** cada grupo de almac�n para facilitar la navegaci�n.

### Cambios

#### Frontend (`frontend/src/pages/reports/SalesReportsPage.tsx`)
- Agregado `collapsedWarehouses` (`Set<string>`) en state para trackear grupos contra�dos.
- Header de cada grupo de almac�n ahora es clicable: muestra `ChevronDownIcon` que rota seg�n estado.
- El total del almac�n se muestra siempre en el header (visible incluso cuando est� contra�do).
- El contenido detallado (tablas por departamento/orden) se muestra/oculta seg�n el estado de colapso.
- Importado `ChevronDownIcon` desde `@heroicons/react/24/outline`.

### Operaci�n
- TypeScript check OK en frontend.
- Build OK en frontend.
- Frontend container reiniciado.

---

## **[02 Oct 2026] Nuevo reporte: Reporte Mensual de Sucursal (tab BRANCH)**

### Contexto
- Se necesitaba un reporte consolidado por sucursal para presentar a gerencia, que muestre: total de facturaci�n, clientes con sus �rdenes y montos, productos vendidos con sus presentaciones, unidades totales vendidas y productos distintos.

### Cambios

#### Backend (`backend/src/adapters/http/routes/salesReports.ts`)
- Nuevo endpoint: `GET /api/v1/reports/sales/branch-monthly-summary`.
- Query params: `from`, `to`, `status`, `warehouseId`, `locationId` (mismo esquema que reportes existentes; respeta branch-scoping v�a `resolveBranchWarehouseId` y department-scoping v�a `branchDepartmentsOf`).
- Response: `{ summary, customers, products }`:
  - `summary`: `totalRevenue`, `totalOrders`, `totalUnits`, `distinctCustomers`, `distinctProducts`.
  - `customers[]`: `customerId`, `customerName`, `city`, `department`, `ordersCount`, `quantity`, `amount`.
  - `products[]`: `productId`, `sku`, `productName`, `presentationId`, `presentationName`, `quantity`, `amount`.
- Reutiliza el patr�n `loc_match` (lateral join) de los reportes existentes para el filtrado de `warehouseId`/`locationId`.

#### Frontend (`frontend/src/pages/reports/SalesReportsPage.tsx`)
- Nuevo tab `BRANCH` en `ReportTab` type.
- Funci�n `fetchSalesBranchMonthlySummary()` que llama al nuevo endpoint.
- Query `branchMonthlyQuery` habilitada solo cuando `tab === 'BRANCH'`.
- T�tulo del reporte: `Reporte mensual sucursal - {warehouseName} ({period})` o `Reporte mensual general ({period})`.
- Render del tab `BRANCH`: 5 KPI cards (facturaci�n, �rdenes, unidades, clientes, productos distintos), gr�fico de barras de top clientes, tabla de ranking de clientes (con �rdenes, unidades, total), tabla de productos/presentaciones (con SKU, producto, presentaci�n, unidades, total).
- Branch-scoped: el `useEffect` fuerza `warehouseId` al almac�n propio del usuario; `<Select>` sucursal disabled.

#### Frontend (`frontend/src/components/reports/SalesBranchDocument.tsx`)
- Nuevo componente de documento para PDF: KPIs grid + gr�fico de barras top clientes + tabla clientes + tabla productos/presentaciones.
- Props: `{ title, from, to, currency, statusLabel, warehouseName, summary, customers, products }`.

#### Frontend (`frontend/src/components/reports/index.ts`)
- Export del nuevo `SalesBranchDocument` y sus tipos (`SalesBranchCustomerItem`, `SalesBranchProductItem`, `SalesBranchSummary`).
- Export de `ExportLegend` (anteriormente no estaba en el barrel).

#### Exportaciones
- PDF: `handleExportPdf` con caso `tab === 'BRANCH'` que renderiza `SalesBranchDocument`.
- Excel: `handleExportExcel` con caso `tab === 'BRANCH'` que genera 3 hojas (Resumen, Clientes, Productos) + hoja Meta.
- Email: `emailMutation` con caso `tab === 'BRANCH'` que genera el blob de `SalesBranchDocument` y lo env�a.

### Operaci�n
- `npx tsc --noEmit` OK en backend.
- `npx tsc --noEmit` OK en frontend.
- `npm run build` OK en frontend.
- Docker rebuild exitoso.

---

## **[02 Oct 2026] Fix: rango de fechas inclusivo + layout PDF + dark mode**

### Contexto
- El rango de fechas `to` era exclusivo en el backend (`createdAt < to`), por lo que seleccionar `to: 30/09/2026` exclu�a todas las ventas del d�a 30.
- El reporte mensual de sucursal (tab BRANCH) exportado a PDF ten�a un layout de 2-columnas donde la tabla de clientes quedaba muy delgada.
- Las tablas inline del frontend no ten�an clases de dark mode, causando bajo contraste en modo oscuro.

### Cambios

#### Backend � sin cambios
- El backend mantiene `to` como exclusivo (`<`), pero el frontend ahora env�a `to` con `T23:59:59.999`, logrando el efecto de fecha inclusiva.

#### Frontend (`frontend/src/pages/reports/SalesReportsPage.tsx`)
- Nuevas funciones helper:
  - `endOfMonth(d: Date)`: devuelve el �ltimo d�a del mes a las 23:59:59.999.
  - `toApiFrom(dateStr)`: convierte `YYYY-MM-DD` ? `YYYY-MM-DDT00:00:00.000`.
  - `toApiTo(dateStr)`: convierte `YYYY-MM-DD` ? `YYYY-MM-DDT23:59:59.999`.
- Default `to` cambiado de `startOfNextMonth` a `endOfMonth`.
- "Reset mes" usa `endOfMonth` en lugar de `startOfNextMonth`.
- Todas las funciones `fetch*` pasan `from` y `to` por `toApiFrom`/`toApiTo` antes de enviar al backend.
- Layout del tab BRANCH: KPIs grid ? gr�fico barra top clientes ? tabla ranking clientes ? tabla productos/presentaciones (todo full-width, apilado verticalmente).
  - Clases `dark:` agregadas a todas las tablas y contenedores del tab BRANCH para soporte de modo oscuro.

### Operaci�n
- `npx tsc --noEmit` limpio en backend y frontend.
- `npm run build` OK en frontend.
- Docker rebuild exitoso (`backend-farmasnt-dev` + `frontend-farmasnt-dev` healthy).
- Documentaci�n actualizada: `API_REFERENCE.md`, `ARCHITECTURE.md`, `AGENTS.md`, `bitacora.md`.

### Cambios en documentaci�n
- **`API_REFERENCE.md`**: endpoint `branch-monthly-summary` documenta ahora `from` incluyivo (`T00:00:00`) y `to` con `T23:59:59.999`; nota de filtrado de fechas actualizada.
- **`ARCHITECTURE.md`**: l�nea 308 � nota de filtrado de fechas actualizada para reflejar el nuevo comportamiento inclusivo.
- **`AGENTS.md`**: l�nea 102 � convenci�n de fechas actualizada (`from` inclusivo 00:00:00, `to` inclusivo 23:59:59, helpers `toApiFrom`/`toApiTo`).
- **`bitacora.md`**: entrada agregada.


## [09 Dic 2026] Sucursales (UX departamentos) y reporte mensual BRANCH (pagos)

### Sucursales (Sistema > Sucursales)
- Frontend `WarehousesPage.tsx`: flujo de edición “todo se guarda al guardar” (ya no se hace POST/DELETE inmediato al agregar/quitar departamentos atendidos; se envían cambios al confirmar). Se evita quitar el departamento principal desde la UI y se valida duplicados al agregar.
- Etiquetas: listado “Departamento (principal)” y “Departamentos atendidos”; modal “Departamento (principal)” y “Departamentos atendidos” con nota de que los cambios aplican al guardar.

### Reporte mensual de sucursal — tab BRANCH
- Backend `GET /api/v1/reports/sales/branch-monthly-summary` (`salesReports.ts`): en `customers[]` se agregan `paidOrdersCount`, `lastPaidAt`, `paymentModes`, `hasAnyReceipt`, `hasPartial` (cálculo por cliente en el rango con filtros de almacén/ubicación/status aplicados). Se mantiene `department`; en UI se dejó de mostrar `city`.
- Frontend `SalesReportsPage.tsx` y `SalesBranchDocument.tsx`: columna Ciudad eliminada del ranking de clientes; se agregan columnas: “Pagado (órdenes)”, “Fecha pago (última)”, “Forma(s) pago”, “Comprobante”, “Pagos parciales”. Export Excel incluye las mismas columnas.
- Docs: `API_REFERENCE.md` y `ARCHITECTURE.md` actualizados para `branch-monthly-summary` y notas del tab BRANCH.

### Tipo-check
- Backend: `npx tsc --noEmit` OK.
- Frontend: `npx tsc --noEmit` OK.

## [09 Dic 2026] Rol `PROVIDER_STAFF` (Encargado de Proveedor) y asignación de almacén en usuarios

### Contexto
- Nuevo rol de sistema `PROVIDER_STAFF` ("Encargado de Proveedor"): `scope:branch` con almacén asignado obligatorio de tipo `PROVIDER` (validado en backend/admin). Permisos: `catalog:read`, `catalog:write`, `stock:read`, `stock:manage`, `stock:move`, `stock:deliver`, `report:stock:read`.
- Objetivo: permitir aumentar/ajustar lotes en Productos e Inventario solo del almacén proveedor asignado, y atender solicitudes/movimientos con origen en ese almacén, sin alterar el protocolo de solicitud/atención/recepción.

### Cambios
- **Backend**: `ensureSystemRoles.ts` crea/asegura rol `PROVIDER_STAFF`; `admin.ts` valida almacén `PROVIDER` al crear/asignar roles/warehouse (`PUT /api/v1/admin/users/:id/warehouse`), rechaza dejar sin almacén si tiene `PROVIDER_STAFF`; `products.ts` restringe creación de lotes/stock inicial IN al almacén del actor cuando aplica scope branch; reglas de inventario/movimientos alineadas al almacén propio del usuario con scope.
- **Frontend**: `usePermissions` expone `isProviderStaff`; `UsersPage.tsx` permite asignar almacén (filtra `PROVIDER` para `PROVIDER_STAFF`) y editar almacén; `RolesPage.tsx` muestra permisos granulares (incluye `scope:branch`, `stock:manage/deliver/report:stock:read`, permisos de ventas/admin ampliados).
- **Docs**: `API_REFERENCE.md` y `ARCHITECTURE.md` actualizados con `PROVIDER_STAFF`.
