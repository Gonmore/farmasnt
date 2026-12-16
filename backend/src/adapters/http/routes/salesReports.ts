import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { prisma } from '../../db/prisma.js'
import { requireAuth, requireModuleEnabled, requirePermission } from '../../../application/security/rbac.js'
import { Permissions } from '../../../application/security/permissions.js'
import { getMailer } from '../../../shared/mailer.js'
import {
  dateRangeQuerySchema,
  locationFilterQuerySchema,
  reportEmailBodySchema,
  branchDepartmentsOf,
  branchDepartmentsOfMissing,
} from './reportsShared.js'

const salesSummaryQuerySchema = dateRangeQuerySchema.extend({
  status: z.enum(['DRAFT', 'CONFIRMED', 'FULFILLED', 'CANCELLED']).optional(),
}).merge(locationFilterQuerySchema)

const salesTopProductsQuerySchema = dateRangeQuerySchema.extend({
  take: z.coerce.number().int().min(1).max(1000).default(10),
  status: z.enum(['DRAFT', 'CONFIRMED', 'FULFILLED', 'CANCELLED']).optional(),
}).merge(locationFilterQuerySchema)

const salesByCustomerQuerySchema = dateRangeQuerySchema.extend({
  take: z.coerce.number().int().min(1).max(1000).default(25),
  status: z.enum(['DRAFT', 'CONFIRMED', 'FULFILLED', 'CANCELLED']).optional(),
}).merge(locationFilterQuerySchema)

const salesByDepartmentQuerySchema = dateRangeQuerySchema.extend({
  take: z.coerce.number().int().min(1).max(1000).default(25),
  status: z.enum(['DRAFT', 'CONFIRMED', 'FULFILLED', 'CANCELLED']).optional(),
}).merge(locationFilterQuerySchema)

const salesBySellerQuerySchema = dateRangeQuerySchema.extend({
  take: z.coerce.number().int().min(1).max(1000).default(25),
  status: z.enum(['DRAFT', 'CONFIRMED', 'FULFILLED', 'CANCELLED']).optional(),
}).merge(locationFilterQuerySchema)

type SalesSummaryRow = {
  day: string
  ordersCount: bigint
  linesCount: bigint
  quantity: string | null
  amount: string | null
}

type TopProductRow = {
  productId: string
  sku: string
  name: string
  orderCount: number
  quantity: string | null
  amount: string | null
}

type TopProductByPresentationRow = {
  productId: string
  sku: string
  name: string
  presentationId: string | null
  presentationName: string | null
  quantity: string | null
  amount: string | null
}

type SalesByCustomerRow = {
  customerId: string
  customerName: string
  city: string | null
  department: string | null
  ordersCount: bigint
  quantity: string | null
  amount: string | null
}

type SalesByDepartmentRow = {
  department: string | null
  ordersCount: bigint
  quantity: string | null
  amount: string | null
}

type SalesBySellerRow = {
  sellerId: string | null
  sellerName: string | null
  ordersCount: bigint
  quantity: string | null
  amount: string | null
  paidOrdersCount: bigint | number
  lastPaidAt: Date | null
  paymentModes: string | null
  hasAnyReceipt: boolean | null
  hasPartial: boolean | null
  lastReceiptPhotoUrl: string | null
}

type SalesFunnelRow = {
  quotesCreated: bigint
  quotesProcessed: bigint
  ordersCreated: bigint
  ordersFulfilled: bigint
  ordersPaid: bigint
  amountFulfilled: string | null
  amountPaid: string | null
}

type SalesByMonthRow = {
  month: string
  ordersCount: bigint
  linesCount: bigint
  quantity: string | null
  amount: string | null
}

type ProductMarginsRow = {
  productId: string
  sku: string
  name: string
  qtySold: string | null
  revenue: string | null
  costPrice: string | null
  costTotal: string | null
}

type SalesMonthlyDetailRow = {
  orderId: string
  orderNumber: string
  orderStatus: string
  createdAt: Date
  customerName: string
  customerDepartment: string | null
  deliveryDepartment: string | null
  customerId: string | null
  lineId: string
  productSku: string | null
  productName: string
  quantity: string | null
  unitPrice: string | null
  lineTotal: string | null
  warehouseId: string | null
  warehouseCode: string | null
  warehouseName: string | null
  sellerName: string | null
}

type SalesBranchSummaryRow = {
  totalRevenue: string | null
  totalOrders: bigint
  totalUnits: string | null
  distinctCustomers: bigint
  distinctProducts: bigint
}

type SalesBranchCustomerRow = {
  customerId: string
  customerName: string
  city: string | null
  department: string | null
  ordersCount: bigint
  quantity: string | null
  amount: string | null
}

type SalesBranchProductRow = {
  productId: string
  sku: string | null
  productName: string
  presentationId: string | null
  presentationName: string | null
  quantity: string | null
  amount: string | null
}

export async function registerSalesReportRoutes(app: FastifyInstance): Promise<void> {
  const db = prisma()
  const mailer = getMailer()

  app.get(
    '/api/v1/reports/sales/summary',
    {
      preHandler: [requireAuth(), requireModuleEnabled(db, 'SALES'), requirePermission(Permissions.ReportSalesRead)],
    },
    async (request, reply) => {
      const parsed = salesSummaryQuerySchema.safeParse(request.query)
      if (!parsed.success) return reply.status(400).send({ message: 'Invalid query', issues: parsed.error.issues })

      const tenantId = request.auth!.tenantId
      const { from, to, status, warehouseId, locationId } = parsed.data

      const rows = await db.$queryRaw<SalesSummaryRow[]>`
        SELECT
          to_char(date_trunc('day', so."createdAt"), 'YYYY-MM-DD') as "day",
          count(distinct so.id) as "ordersCount",
          count(sol.id) as "linesCount",
          sum(CASE WHEN ${warehouseId ?? null}::text IS NULL AND ${locationId ?? null}::text IS NULL THEN sol.quantity ELSE COALESCE(loc_match."matchedQty", 0) END)::text as "quantity",
          sum(CASE WHEN ${warehouseId ?? null}::text IS NULL AND ${locationId ?? null}::text IS NULL THEN sol.quantity * sol."unitPrice" ELSE COALESCE(loc_match."matchedQty", 0) * sol."unitPrice" END)::text as "amount"
        FROM "SalesOrder" so
        JOIN "SalesOrderLine" sol
          ON sol."salesOrderId" = so.id
          AND sol."tenantId" = so."tenantId"
        LEFT JOIN LATERAL (
          SELECT SUM(sm.quantity) as "matchedQty"
          FROM "StockMovement" sm
          JOIN "Location" l ON l.id = sm."fromLocationId"
          WHERE sm."tenantId" = so."tenantId"
            AND sm."referenceType" = 'SALES_ORDER'
            AND sm."referenceId" = so."number"
            AND sm."productId" = sol."productId"
            AND (${warehouseId ?? null}::text IS NULL OR l."warehouseId" = ${warehouseId ?? null})
            AND (${locationId ?? null}::text IS NULL OR sm."fromLocationId" = ${locationId ?? null})
        ) loc_match ON true
        WHERE so."tenantId" = ${tenantId}
          AND (${status ?? null}::text IS NULL OR so.status = ${status ?? null}::"SalesOrderStatus")
          AND (${from ?? null}::timestamptz IS NULL OR so."createdAt" >= ${from ?? null})
          AND (${to ?? null}::timestamptz IS NULL OR so."createdAt" < ${to ?? null})
          AND (${warehouseId ?? null}::text IS NULL OR EXISTS (
            SELECT 1 FROM "StockMovement" sm
            JOIN "Location" l ON l.id = sm."fromLocationId"
            WHERE sm."tenantId" = so."tenantId"
              AND sm."referenceType" = 'SALES_ORDER'
              AND sm."referenceId" = so."number"
              AND l."warehouseId" = ${warehouseId ?? null}
          ))
          AND (${locationId ?? null}::text IS NULL OR EXISTS (
            SELECT 1 FROM "StockMovement" sm2
            WHERE sm2."tenantId" = so."tenantId"
              AND sm2."referenceType" = 'SALES_ORDER'
              AND sm2."referenceId" = so."number"
              AND sm2."fromLocationId" = ${locationId ?? null}
          ))
        GROUP BY 1
        ORDER BY 1 ASC
      `

      const items = rows.map((r) => ({
        day: r.day,
        ordersCount: Number(r.ordersCount),
        linesCount: Number(r.linesCount),
        quantity: r.quantity ?? '0',
        amount: r.amount ?? '0',
      }))

      return reply.send({ items })
    },
  )

  app.get(
    '/api/v1/reports/sales/by-customer',
    {
      preHandler: [requireAuth(), requireModuleEnabled(db, 'SALES'), requirePermission(Permissions.ReportSalesRead)],
    },
    async (request, reply) => {
      const parsed = salesByCustomerQuerySchema.safeParse(request.query)
      if (!parsed.success) return reply.status(400).send({ message: 'Invalid query', issues: parsed.error.issues })

      const tenantId = request.auth!.tenantId
      const { from, to, take, status, warehouseId, locationId } = parsed.data

      const rows = await db.$queryRaw<Array<{
        customerId: string
        customerName: string
        city: string | null
        department: string | null
        ordersCount: bigint | number
        quantity: string | null
        amount: string | null
        paidOrdersCount: bigint | number
        lastPaidAt: Date | null
        paymentModes: string | null
        hasAnyReceipt: boolean | null
        hasPartial: boolean | null
        lastReceiptPhotoUrl: string | null
      }>>`
        SELECT
          c.id as "customerId",
          c.name as "customerName",
          c.city as "city",
          c."department" as "department",
          count(distinct so.id) as "ordersCount",
          sum(CASE WHEN ${warehouseId ?? null}::text IS NULL AND ${locationId ?? null}::text IS NULL THEN sol.quantity ELSE COALESCE(loc_match."matchedQty", 0) END)::text as "quantity",
          sum(CASE WHEN ${warehouseId ?? null}::text IS NULL AND ${locationId ?? null}::text IS NULL THEN sol.quantity * sol."unitPrice" ELSE COALESCE(loc_match."matchedQty", 0) * sol."unitPrice" END)::text as "amount",
          count(distinct CASE WHEN so."paidAt" IS NOT NULL THEN so.id END) as "paidOrdersCount",
          max(so."paidAt") as "lastPaidAt",
          (
            SELECT string_agg(DISTINCT pm."paymentMode", ', ' ORDER BY pm."paymentMode")
            FROM "SalesOrderPayment" pm
            JOIN "SalesOrder" so2 ON so2.id = pm."salesOrderId"
            WHERE so2."tenantId" = ${tenantId}
              AND so2."customerId" = c.id
              AND (${from ?? null}::timestamptz IS NULL OR so2."createdAt" >= ${from ?? null})
              AND (${to ?? null}::timestamptz IS NULL OR so2."createdAt" < ${to ?? null})
              AND (${status ?? null}::text IS NULL OR so2.status = ${status ?? null}::"SalesOrderStatus")
          ) as "paymentModes",
          EXISTS (
            SELECT 1
            FROM "SalesOrder" so3
            LEFT JOIN "SalesOrderPayment" pm2 ON pm2."salesOrderId" = so3.id
            WHERE so3."tenantId" = ${tenantId}
              AND so3."customerId" = c.id
              AND (${from ?? null}::timestamptz IS NULL OR so3."createdAt" >= ${from ?? null})
              AND (${to ?? null}::timestamptz IS NULL OR so3."createdAt" < ${to ?? null})
              AND (${status ?? null}::text IS NULL OR so3.status = ${status ?? null}::"SalesOrderStatus")
              AND (
                so3."paymentReceiptPhotoUrl" IS NOT NULL
                OR so3."paymentReceiptPhotoKey" IS NOT NULL
                OR (so3."paymentReceiptRef" IS NOT NULL AND btrim(so3."paymentReceiptRef") <> '')
                OR pm2."paymentReceiptPhotoUrl" IS NOT NULL
                OR pm2."paymentReceiptPhotoKey" IS NOT NULL
                OR (pm2."paymentReceiptRef" IS NOT NULL AND btrim(pm2."paymentReceiptRef") <> '')
              )
          ) as "hasAnyReceipt",
          EXISTS (
            SELECT 1
            FROM "SalesOrder" so4
            WHERE so4."tenantId" = ${tenantId}
              AND so4."customerId" = c.id
              AND (${from ?? null}::timestamptz IS NULL OR so4."createdAt" >= ${from ?? null})
              AND (${to ?? null}::timestamptz IS NULL OR so4."createdAt" < ${to ?? null})
              AND (${status ?? null}::text IS NULL OR so4.status = ${status ?? null}::"SalesOrderStatus")
              AND (
                (SELECT count(*) FROM "SalesOrderPayment" pcount WHERE pcount."salesOrderId" = so4.id) > 1
              )
          ) as "hasPartial",
          (
            SELECT pm3."paymentReceiptPhotoUrl"
            FROM "SalesOrderPayment" pm3
            JOIN "SalesOrder" so5 ON so5.id = pm3."salesOrderId"
            WHERE so5."tenantId" = ${tenantId}
              AND so5."customerId" = c.id
              AND pm3."paymentReceiptPhotoUrl" IS NOT NULL
              AND (${from ?? null}::timestamptz IS NULL OR so5."createdAt" >= ${from ?? null})
              AND (${to ?? null}::timestamptz IS NULL OR so5."createdAt" < ${to ?? null})
              AND (${status ?? null}::text IS NULL OR so5.status = ${status ?? null}::"SalesOrderStatus")
            ORDER BY pm3."createdAt" DESC NULLS LAST
            LIMIT 1
          ) as "lastReceiptPhotoUrl"
        FROM "SalesOrder" so
        JOIN "Customer" c
          ON c.id = so."customerId"
        JOIN "SalesOrderLine" sol
          ON sol."salesOrderId" = so.id
          AND sol."tenantId" = so."tenantId"
        LEFT JOIN LATERAL (
          SELECT SUM(sm.quantity) as "matchedQty"
          FROM "StockMovement" sm
          JOIN "Location" l ON l.id = sm."fromLocationId"
          WHERE sm."tenantId" = so."tenantId"
            AND sm."referenceType" = 'SALES_ORDER'
            AND sm."referenceId" = so."number"
            AND sm."productId" = sol."productId"
            AND (${warehouseId ?? null}::text IS NULL OR l."warehouseId" = ${warehouseId ?? null})
            AND (${locationId ?? null}::text IS NULL OR sm."fromLocationId" = ${locationId ?? null})
        ) loc_match ON true
        WHERE so."tenantId" = ${tenantId}
          AND (${status ?? null}::text IS NULL OR so.status = ${status ?? null}::"SalesOrderStatus")
          AND (${from ?? null}::timestamptz IS NULL OR so."createdAt" >= ${from ?? null})
          AND (${to ?? null}::timestamptz IS NULL OR so."createdAt" < ${to ?? null})
          AND (${warehouseId ?? null}::text IS NULL OR EXISTS (
            SELECT 1 FROM "StockMovement" sm
            JOIN "Location" l ON l.id = sm."fromLocationId"
            WHERE sm."tenantId" = so."tenantId"
              AND sm."referenceType" = 'SALES_ORDER'
              AND sm."referenceId" = so."number"
              AND l."warehouseId" = ${warehouseId ?? null}
          ))
          AND (${locationId ?? null}::text IS NULL OR EXISTS (
            SELECT 1 FROM "StockMovement" sm2
            WHERE sm2."tenantId" = so."tenantId"
              AND sm2."referenceType" = 'SALES_ORDER'
              AND sm2."referenceId" = so."number"
              AND sm2."fromLocationId" = ${locationId ?? null}
          ))
        GROUP BY c.id, c.name, c.city, c."department"
        ORDER BY sum(sol.quantity * sol."unitPrice") DESC NULLS LAST
        LIMIT ${take}
      `

      const items = rows.map((r) => ({
        customerId: r.customerId,
        customerName: r.customerName,
        city: r.city,
        department: r.department,
        ordersCount: Number(r.ordersCount),
        quantity: r.quantity ?? '0',
        amount: r.amount ?? '0',
        paidOrdersCount: Number(r.paidOrdersCount ?? 0),
        lastPaidAt: r.lastPaidAt ? r.lastPaidAt.toISOString() : null,
        paymentModes: r.paymentModes ?? null,
        hasAnyReceipt: Boolean(r.hasAnyReceipt),
        hasPartial: Boolean(r.hasPartial),
        lastReceiptPhotoUrl: r.lastReceiptPhotoUrl ?? null,
      }))

      return reply.send({ items })
    },
  )

  app.get(
     '/api/v1/reports/sales/by-department',
    {
      preHandler: [requireAuth(), requireModuleEnabled(db, 'SALES'), requirePermission(Permissions.ReportSalesRead)],
    },
    async (request, reply) => {
      const parsed = salesByDepartmentQuerySchema.safeParse(request.query)
      if (!parsed.success) return reply.status(400).send({ message: 'Invalid query', issues: parsed.error.issues })

      const tenantId = request.auth!.tenantId
      const { from, to, take, status, warehouseId, locationId } = parsed.data

      if (branchDepartmentsOfMissing(request)) return reply.status(409).send({ message: 'Seleccione su sucursal antes de continuar' })
      const branchDepartments = branchDepartmentsOf(request)

      const rows = await db.$queryRaw<Array<{
        department: string | null
        ordersCount: bigint
        quantity: string | null
        amount: string | null
        paidOrdersCount: bigint | number
        lastPaidAt: Date | null
        paymentModes: string | null
        hasAnyReceipt: boolean | null
        hasPartial: boolean | null
        lastReceiptPhotoUrl: string | null
      }>>`
        SELECT
          COALESCE(NULLIF(so."deliveryDepartment", ''), NULLIF(c."department", ''), 'Sin departamento') as "department",
          count(distinct so.id) as "ordersCount",
          sum(CASE WHEN ${warehouseId ?? null}::text IS NULL AND ${locationId ?? null}::text IS NULL THEN sol.quantity ELSE COALESCE(loc_match."matchedQty", 0) END)::text as "quantity",
          sum(CASE WHEN ${warehouseId ?? null}::text IS NULL AND ${locationId ?? null}::text IS NULL THEN sol.quantity * sol."unitPrice" ELSE COALESCE(loc_match."matchedQty", 0) * sol."unitPrice" END)::text as "amount",
          count(distinct CASE WHEN so."paidAt" IS NOT NULL THEN so.id END) as "paidOrdersCount",
          max(so."paidAt") as "lastPaidAt",
          (
            SELECT string_agg(DISTINCT pm."paymentMode", ', ' ORDER BY pm."paymentMode")
            FROM "SalesOrderPayment" pm
            JOIN "SalesOrder" so2 ON so2.id = pm."salesOrderId"
            JOIN "Customer" c2 ON c2.id = so2."customerId"
            WHERE so2."tenantId" = ${tenantId}
              AND (${from ?? null}::timestamptz IS NULL OR so2."createdAt" >= ${from ?? null})
              AND (${to ?? null}::timestamptz IS NULL OR so2."createdAt" < ${to ?? null})
              AND (${status ?? null}::text IS NULL OR so2.status = ${status ?? null}::"SalesOrderStatus")
              AND COALESCE(NULLIF(so2."deliveryDepartment", ''), NULLIF(c2."department", ''), 'Sin departamento') = COALESCE(NULLIF(so."deliveryDepartment", ''), NULLIF(c."department", ''), 'Sin departamento')
          ) as "paymentModes",
          EXISTS (
            SELECT 1
            FROM "SalesOrder" so3
            JOIN "Customer" c3 ON c3.id = so3."customerId"
            LEFT JOIN "SalesOrderPayment" pm2 ON pm2."salesOrderId" = so3.id
            WHERE so3."tenantId" = ${tenantId}
              AND (${from ?? null}::timestamptz IS NULL OR so3."createdAt" >= ${from ?? null})
              AND (${to ?? null}::timestamptz IS NULL OR so3."createdAt" < ${to ?? null})
              AND (${status ?? null}::text IS NULL OR so3.status = ${status ?? null}::"SalesOrderStatus")
              AND COALESCE(NULLIF(so3."deliveryDepartment", ''), NULLIF(c3."department", ''), 'Sin departamento') = COALESCE(NULLIF(so."deliveryDepartment", ''), NULLIF(c."department", ''), 'Sin departamento')
              AND (
                so3."paymentReceiptPhotoUrl" IS NOT NULL
                OR so3."paymentReceiptPhotoKey" IS NOT NULL
                OR (so3."paymentReceiptRef" IS NOT NULL AND btrim(so3."paymentReceiptRef") <> '')
                OR pm2."paymentReceiptPhotoUrl" IS NOT NULL
                OR pm2."paymentReceiptPhotoKey" IS NOT NULL
                OR (pm2."paymentReceiptRef" IS NOT NULL AND btrim(pm2."paymentReceiptRef") <> '')
              )
          ) as "hasAnyReceipt",
          EXISTS (
            SELECT 1
            FROM "SalesOrder" so4
            JOIN "Customer" c4 ON c4.id = so4."customerId"
            WHERE so4."tenantId" = ${tenantId}
              AND (${from ?? null}::timestamptz IS NULL OR so4."createdAt" >= ${from ?? null})
              AND (${to ?? null}::timestamptz IS NULL OR so4."createdAt" < ${to ?? null})
              AND (${status ?? null}::text IS NULL OR so4.status = ${status ?? null}::"SalesOrderStatus")
              AND COALESCE(NULLIF(so4."deliveryDepartment", ''), NULLIF(c4."department", ''), 'Sin departamento') = COALESCE(NULLIF(so."deliveryDepartment", ''), NULLIF(c."department", ''), 'Sin departamento')
              AND (SELECT count(*) FROM "SalesOrderPayment" pcount WHERE pcount."salesOrderId" = so4.id) > 1
          ) as "hasPartial",
          (
            SELECT pm3."paymentReceiptPhotoUrl"
            FROM "SalesOrderPayment" pm3
            JOIN "SalesOrder" so5 ON so5.id = pm3."salesOrderId"
            JOIN "Customer" c5 ON c5.id = so5."customerId"
            WHERE so5."tenantId" = ${tenantId}
              AND pm3."paymentReceiptPhotoUrl" IS NOT NULL
              AND COALESCE(NULLIF(so5."deliveryDepartment", ''), NULLIF(c5."department", ''), 'Sin departamento') = COALESCE(NULLIF(so."deliveryDepartment", ''), NULLIF(c."department", ''), 'Sin departamento')
              AND (${from ?? null}::timestamptz IS NULL OR so5."createdAt" >= ${from ?? null})
              AND (${to ?? null}::timestamptz IS NULL OR so5."createdAt" < ${to ?? null})
              AND (${status ?? null}::text IS NULL OR so5.status = ${status ?? null}::"SalesOrderStatus")
            ORDER BY pm3."createdAt" DESC NULLS LAST
            LIMIT 1
          ) as "lastReceiptPhotoUrl"
        FROM "SalesOrder" so
        JOIN "Customer" c
          ON c.id = so."customerId"
        JOIN "SalesOrderLine" sol
          ON sol."salesOrderId" = so.id
          AND sol."tenantId" = so."tenantId"
        LEFT JOIN LATERAL (
          SELECT SUM(sm.quantity) as "matchedQty"
          FROM "StockMovement" sm
          JOIN "Location" l ON l.id = sm."fromLocationId"
          WHERE sm."tenantId" = so."tenantId"
            AND sm."referenceType" = 'SALES_ORDER'
            AND sm."referenceId" = so."number"
            AND sm."productId" = sol."productId"
            AND (${warehouseId ?? null}::text IS NULL OR l."warehouseId" = ${warehouseId ?? null})
            AND (${locationId ?? null}::text IS NULL OR sm."fromLocationId" = ${locationId ?? null})
        ) loc_match ON true
        WHERE so."tenantId" = ${tenantId}
          AND (${status ?? null}::text IS NULL OR so.status = ${status ?? null}::"SalesOrderStatus")
          AND (${from ?? null}::timestamptz IS NULL OR so."createdAt" >= ${from ?? null})
          AND (${to ?? null}::timestamptz IS NULL OR so."createdAt" < ${to ?? null})
          AND (${branchDepartments ?? null}::text[] IS NULL OR
            (so."deliveryDepartment" = ANY(${branchDepartments ?? null}::text[]) OR
             (so."deliveryDepartment" IS NULL OR so."deliveryDepartment" = '') AND c."department" = ANY(${branchDepartments ?? null}::text[])))
          AND (${warehouseId ?? null}::text IS NULL OR EXISTS (
            SELECT 1 FROM "StockMovement" sm
            JOIN "Location" l ON l.id = sm."fromLocationId"
            WHERE sm."tenantId" = so."tenantId"
              AND sm."referenceType" = 'SALES_ORDER'
              AND sm."referenceId" = so."number"
              AND l."warehouseId" = ${warehouseId ?? null}
          ))
          AND (${locationId ?? null}::text IS NULL OR EXISTS (
            SELECT 1 FROM "StockMovement" sm2
            WHERE sm2."tenantId" = so."tenantId"
              AND sm2."referenceType" = 'SALES_ORDER'
              AND sm2."referenceId" = so."number"
              AND sm2."fromLocationId" = ${locationId ?? null}
          ))
        GROUP BY c.id, c.name, c.city, c."department"
        ORDER BY sum(sol.quantity * sol."unitPrice") DESC NULLS LAST
      `

      const items = rows.map((r) => ({
        department: r.department ?? 'Sin departamento',
        ordersCount: Number(r.ordersCount),
        quantity: r.quantity ?? '0',
        amount: r.amount ?? '0',
        paidOrdersCount: Number(r.paidOrdersCount ?? 0),
        lastPaidAt: r.lastPaidAt ? r.lastPaidAt.toISOString() : null,
        paymentModes: r.paymentModes ?? null,
        hasAnyReceipt: Boolean(r.hasAnyReceipt),
        hasPartial: Boolean(r.hasPartial),
        lastReceiptPhotoUrl: r.lastReceiptPhotoUrl ?? null,
      }))

      return reply.send({ items })
    },
  )

  app.get(
    '/api/v1/reports/sales/funnel',
    {
      preHandler: [requireAuth(), requireModuleEnabled(db, 'SALES'), requirePermission(Permissions.ReportSalesRead)],
    },
    async (request, reply) => {
      const parsed = dateRangeQuerySchema.merge(locationFilterQuerySchema).safeParse(request.query)
      if (!parsed.success) return reply.status(400).send({ message: 'Invalid query', issues: parsed.error.issues })

      const tenantId = request.auth!.tenantId
      const { from, to, warehouseId, locationId } = parsed.data

      const rows = await db.$queryRaw<SalesFunnelRow[]>`
        SELECT
          (SELECT count(*) FROM "Quote" q
            WHERE q."tenantId" = ${tenantId}
              AND (${from ?? null}::timestamptz IS NULL OR q."createdAt" >= ${from ?? null})
              AND (${to ?? null}::timestamptz IS NULL OR q."createdAt" < ${to ?? null})
          ) as "quotesCreated",
          (SELECT count(*) FROM "Quote" q
            WHERE q."tenantId" = ${tenantId}
              AND q.status = 'PROCESSED'::"QuoteStatus"
              AND (${from ?? null}::timestamptz IS NULL OR q."createdAt" >= ${from ?? null})
              AND (${to ?? null}::timestamptz IS NULL OR q."createdAt" < ${to ?? null})
          ) as "quotesProcessed",
          (SELECT count(*) FROM "SalesOrder" so
            WHERE so."tenantId" = ${tenantId}
              AND (${from ?? null}::timestamptz IS NULL OR so."createdAt" >= ${from ?? null})
              AND (${to ?? null}::timestamptz IS NULL OR so."createdAt" < ${to ?? null})
              AND (${warehouseId ?? null}::text IS NULL OR EXISTS (
                SELECT 1 FROM "StockMovement" sm
                JOIN "Location" l ON l.id = sm."fromLocationId"
                WHERE sm."tenantId" = so."tenantId" AND sm."referenceType" = 'SALES_ORDER' AND sm."referenceId" = so."number" AND l."warehouseId" = ${warehouseId ?? null}
              ))
              AND (${locationId ?? null}::text IS NULL OR EXISTS (
                SELECT 1 FROM "StockMovement" sm2
                WHERE sm2."tenantId" = so."tenantId" AND sm2."referenceType" = 'SALES_ORDER' AND sm2."referenceId" = so."number" AND sm2."fromLocationId" = ${locationId ?? null}
              ))
          ) as "ordersCreated",
          (SELECT count(*) FROM "SalesOrder" so
            WHERE so."tenantId" = ${tenantId}
              AND so.status = 'FULFILLED'::"SalesOrderStatus"
              AND (${from ?? null}::timestamptz IS NULL OR so."createdAt" >= ${from ?? null})
              AND (${to ?? null}::timestamptz IS NULL OR so."createdAt" < ${to ?? null})
              AND (${warehouseId ?? null}::text IS NULL OR EXISTS (
                SELECT 1 FROM "StockMovement" sm
                JOIN "Location" l ON l.id = sm."fromLocationId"
                WHERE sm."tenantId" = so."tenantId" AND sm."referenceType" = 'SALES_ORDER' AND sm."referenceId" = so."number" AND l."warehouseId" = ${warehouseId ?? null}
              ))
              AND (${locationId ?? null}::text IS NULL OR EXISTS (
                SELECT 1 FROM "StockMovement" sm2
                WHERE sm2."tenantId" = so."tenantId" AND sm2."referenceType" = 'SALES_ORDER' AND sm2."referenceId" = so."number" AND sm2."fromLocationId" = ${locationId ?? null}
              ))
          ) as "ordersFulfilled",
          (SELECT count(*) FROM "SalesOrder" so
            WHERE so."tenantId" = ${tenantId}
              AND so."paidAt" IS NOT NULL
              AND (${from ?? null}::timestamptz IS NULL OR so."createdAt" >= ${from ?? null})
              AND (${to ?? null}::timestamptz IS NULL OR so."createdAt" < ${to ?? null})
              AND (${warehouseId ?? null}::text IS NULL OR EXISTS (
                SELECT 1 FROM "StockMovement" sm
                JOIN "Location" l ON l.id = sm."fromLocationId"
                WHERE sm."tenantId" = so."tenantId" AND sm."referenceType" = 'SALES_ORDER' AND sm."referenceId" = so."number" AND l."warehouseId" = ${warehouseId ?? null}
              ))
              AND (${locationId ?? null}::text IS NULL OR EXISTS (
                SELECT 1 FROM "StockMovement" sm2
                WHERE sm2."tenantId" = so."tenantId" AND sm2."referenceType" = 'SALES_ORDER' AND sm2."referenceId" = so."number" AND sm2."fromLocationId" = ${locationId ?? null}
              ))
          ) as "ordersPaid",
          (SELECT sum(sol.quantity * sol."unitPrice")::text
            FROM "SalesOrder" so
            JOIN "SalesOrderLine" sol
              ON sol."salesOrderId" = so.id
              AND sol."tenantId" = so."tenantId"
            WHERE so."tenantId" = ${tenantId}
              AND so.status = 'FULFILLED'::"SalesOrderStatus"
              AND (${from ?? null}::timestamptz IS NULL OR so."createdAt" >= ${from ?? null})
              AND (${to ?? null}::timestamptz IS NULL OR so."createdAt" < ${to ?? null})
              AND (${warehouseId ?? null}::text IS NULL OR EXISTS (
                SELECT 1 FROM "StockMovement" sm
                JOIN "Location" l ON l.id = sm."fromLocationId"
                WHERE sm."tenantId" = so."tenantId" AND sm."referenceType" = 'SALES_ORDER' AND sm."referenceId" = so."number" AND l."warehouseId" = ${warehouseId ?? null}
              ))
              AND (${locationId ?? null}::text IS NULL OR EXISTS (
                SELECT 1 FROM "StockMovement" sm2
                WHERE sm2."tenantId" = so."tenantId" AND sm2."referenceType" = 'SALES_ORDER' AND sm2."referenceId" = so."number" AND sm2."fromLocationId" = ${locationId ?? null}
              ))
          ) as "amountFulfilled",
          (SELECT sum(sol.quantity * sol."unitPrice")::text
            FROM "SalesOrder" so
            JOIN "SalesOrderLine" sol
              ON sol."salesOrderId" = so.id
              AND sol."tenantId" = so."tenantId"
            WHERE so."tenantId" = ${tenantId}
              AND so."paidAt" IS NOT NULL
              AND (${from ?? null}::timestamptz IS NULL OR so."createdAt" >= ${from ?? null})
              AND (${to ?? null}::timestamptz IS NULL OR so."createdAt" < ${to ?? null})
              AND (${warehouseId ?? null}::text IS NULL OR EXISTS (
                SELECT 1 FROM "StockMovement" sm
                JOIN "Location" l ON l.id = sm."fromLocationId"
                WHERE sm."tenantId" = so."tenantId" AND sm."referenceType" = 'SALES_ORDER' AND sm."referenceId" = so."number" AND l."warehouseId" = ${warehouseId ?? null}
              ))
              AND (${locationId ?? null}::text IS NULL OR EXISTS (
                SELECT 1 FROM "StockMovement" sm2
                WHERE sm2."tenantId" = so."tenantId" AND sm2."referenceType" = 'SALES_ORDER' AND sm2."referenceId" = so."number" AND sm2."fromLocationId" = ${locationId ?? null}
              ))
          ) as "amountPaid"
      `

      const r = rows[0]
      return reply.send({
        items: [
          { key: 'quotesCreated', label: 'Cotizaciones creadas', value: Number(r?.quotesCreated ?? 0n) },
          { key: 'quotesProcessed', label: 'Cotizaciones procesadas', value: Number(r?.quotesProcessed ?? 0n) },
          { key: 'ordersCreated', label: 'Órdenes creadas', value: Number(r?.ordersCreated ?? 0n) },
          { key: 'ordersFulfilled', label: 'Entregas (FULFILLED)', value: Number(r?.ordersFulfilled ?? 0n) },
          { key: 'ordersPaid', label: 'Cobros (pagadas)', value: Number(r?.ordersPaid ?? 0n) },
        ],
        totals: {
          amountFulfilled: r?.amountFulfilled ?? '0',
          amountPaid: r?.amountPaid ?? '0',
        },
      })
    },
  )

  app.get(
    '/api/v1/reports/sales/by-month',
    {
      preHandler: [requireAuth(), requireModuleEnabled(db, 'SALES'), requirePermission(Permissions.ReportSalesRead)],
    },
    async (request, reply) => {
      const parsed = salesSummaryQuerySchema.safeParse(request.query)
      if (!parsed.success) return reply.status(400).send({ message: 'Invalid query', issues: parsed.error.issues })

      const tenantId = request.auth!.tenantId
      const { from, to, status, warehouseId, locationId } = parsed.data

      const rows = await db.$queryRaw<SalesByMonthRow[]>`
        SELECT
          to_char(date_trunc('month', so."createdAt"), 'YYYY-MM') as "month",
          count(distinct so.id) as "ordersCount",
          count(sol.id) as "linesCount",
          sum(CASE WHEN ${warehouseId ?? null}::text IS NULL AND ${locationId ?? null}::text IS NULL THEN sol.quantity ELSE COALESCE(loc_match."matchedQty", 0) END)::text as "quantity",
          sum(CASE WHEN ${warehouseId ?? null}::text IS NULL AND ${locationId ?? null}::text IS NULL THEN sol.quantity * sol."unitPrice" ELSE COALESCE(loc_match."matchedQty", 0) * sol."unitPrice" END)::text as "amount"
        FROM "SalesOrder" so
        JOIN "SalesOrderLine" sol
          ON sol."salesOrderId" = so.id
          AND sol."tenantId" = so."tenantId"
        LEFT JOIN LATERAL (
          SELECT SUM(sm.quantity) as "matchedQty"
          FROM "StockMovement" sm
          JOIN "Location" l ON l.id = sm."fromLocationId"
          WHERE sm."tenantId" = so."tenantId"
            AND sm."referenceType" = 'SALES_ORDER'
            AND sm."referenceId" = so."number"
            AND sm."productId" = sol."productId"
            AND (${warehouseId ?? null}::text IS NULL OR l."warehouseId" = ${warehouseId ?? null})
            AND (${locationId ?? null}::text IS NULL OR sm."fromLocationId" = ${locationId ?? null})
        ) loc_match ON true
        WHERE so."tenantId" = ${tenantId}
          AND (${status ?? null}::text IS NULL OR so.status = ${status ?? null}::"SalesOrderStatus")
          AND (${from ?? null}::timestamptz IS NULL OR so."createdAt" >= ${from ?? null})
          AND (${to ?? null}::timestamptz IS NULL OR so."createdAt" < ${to ?? null})
          AND (${warehouseId ?? null}::text IS NULL OR EXISTS (
            SELECT 1 FROM "StockMovement" sm
            JOIN "Location" l ON l.id = sm."fromLocationId"
            WHERE sm."tenantId" = so."tenantId"
              AND sm."referenceType" = 'SALES_ORDER'
              AND sm."referenceId" = so."number"
              AND l."warehouseId" = ${warehouseId ?? null}
          ))
          AND (${locationId ?? null}::text IS NULL OR EXISTS (
            SELECT 1 FROM "StockMovement" sm2
            WHERE sm2."tenantId" = so."tenantId"
              AND sm2."referenceType" = 'SALES_ORDER'
              AND sm2."referenceId" = so."number"
              AND sm2."fromLocationId" = ${locationId ?? null}
          ))
        GROUP BY 1
        ORDER BY 1 ASC
      `

      const items = rows.map((r) => ({
        month: r.month,
        orderCount: Number(r.ordersCount),
        linesCount: Number(r.linesCount),
        quantity: r.quantity ?? '0',
        total: Number(r.amount ?? '0'),
      }))

      return reply.send({ items })
    },
  )

  app.get(
    '/api/v1/reports/sales/margins',
    {
      preHandler: [requireAuth(), requireModuleEnabled(db, 'SALES'), requirePermission(Permissions.ReportSalesRead)],
    },
    async (request, reply) => {
      const parsed = salesTopProductsQuerySchema.safeParse(request.query)
      if (!parsed.success) return reply.status(400).send({ message: 'Invalid query', issues: parsed.error.issues })

      const tenantId = request.auth!.tenantId
      const { from, to, take, status, warehouseId, locationId } = parsed.data

      const rows = await db.$queryRaw<ProductMarginsRow[]>`
        SELECT
          p.id as "productId",
          p.sku,
          p.name,
          sum(CASE WHEN ${warehouseId ?? null}::text IS NULL AND ${locationId ?? null}::text IS NULL THEN sol.quantity ELSE COALESCE(loc_match."matchedQty", 0) END)::text as "qtySold",
          sum(CASE WHEN ${warehouseId ?? null}::text IS NULL AND ${locationId ?? null}::text IS NULL THEN sol.quantity * sol."unitPrice" ELSE COALESCE(loc_match."matchedQty", 0) * sol."unitPrice" END)::text as "revenue",
          p.cost::text as "costPrice",
          (sum(CASE WHEN ${warehouseId ?? null}::text IS NULL AND ${locationId ?? null}::text IS NULL THEN sol.quantity ELSE COALESCE(loc_match."matchedQty", 0) END) * COALESCE(p.cost, 0))::text as "costTotal"
        FROM "SalesOrder" so
        JOIN "SalesOrderLine" sol
          ON sol."salesOrderId" = so.id
          AND sol."tenantId" = so."tenantId"
        JOIN "Product" p
          ON p.id = sol."productId"
          AND p."tenantId" = sol."tenantId"
        LEFT JOIN LATERAL (
          SELECT SUM(sm.quantity) as "matchedQty"
          FROM "StockMovement" sm
          JOIN "Location" l ON l.id = sm."fromLocationId"
          WHERE sm."tenantId" = so."tenantId"
            AND sm."referenceType" = 'SALES_ORDER'
            AND sm."referenceId" = so."number"
            AND sm."productId" = sol."productId"
            AND (${warehouseId ?? null}::text IS NULL OR l."warehouseId" = ${warehouseId ?? null})
            AND (${locationId ?? null}::text IS NULL OR sm."fromLocationId" = ${locationId ?? null})
        ) loc_match ON true
        WHERE so."tenantId" = ${tenantId}
          AND (${status ?? null}::text IS NULL OR so.status = ${status ?? null}::"SalesOrderStatus")
          AND (${from ?? null}::timestamptz IS NULL OR so."createdAt" >= ${from ?? null})
          AND (${to ?? null}::timestamptz IS NULL OR so."createdAt" < ${to ?? null})
          AND (${warehouseId ?? null}::text IS NULL OR EXISTS (
            SELECT 1 FROM "StockMovement" sm
            JOIN "Location" l ON l.id = sm."fromLocationId"
            WHERE sm."tenantId" = so."tenantId"
              AND sm."referenceType" = 'SALES_ORDER'
              AND sm."referenceId" = so."number"
              AND l."warehouseId" = ${warehouseId ?? null}
          ))
          AND (${locationId ?? null}::text IS NULL OR EXISTS (
            SELECT 1 FROM "StockMovement" sm2
            WHERE sm2."tenantId" = so."tenantId"
              AND sm2."referenceType" = 'SALES_ORDER'
              AND sm2."referenceId" = so."number"
              AND sm2."fromLocationId" = ${locationId ?? null}
          ))
        GROUP BY p.id, p.sku, p.name, p.cost
        ORDER BY sum(sol.quantity * sol."unitPrice") DESC
        LIMIT ${take}
      `

      const items = rows.map((r) => {
        const revenue = Number(r.revenue ?? '0')
        const costTotal = Number(r.costTotal ?? '0')
        const profit = revenue - costTotal
        const marginPct = revenue > 0 ? (profit / revenue) * 100 : 0

        return {
          productId: r.productId,
          sku: r.sku,
          name: r.name,
          qtySold: Number(r.qtySold ?? '0'),
          revenue,
          costPrice: Number(r.costPrice ?? '0'),
          costTotal,
          profit,
          marginPct,
        }
      })

      const totals = items.reduce(
        (acc, i) => ({
          revenue: acc.revenue + i.revenue,
          costTotal: acc.costTotal + i.costTotal,
          profit: acc.profit + i.profit,
        }),
        { revenue: 0, costTotal: 0, profit: 0 },
      )
      const avgMargin = totals.revenue > 0 ? (totals.profit / totals.revenue) * 100 : 0

      return reply.send({ items, totals: { ...totals, avgMargin } })
    },
  )

  app.get(
    '/api/v1/reports/sales/top-products',
    {
      preHandler: [requireAuth(), requireModuleEnabled(db, 'SALES'), requirePermission(Permissions.ReportSalesRead)],
    },
    async (request, reply) => {
      const parsed = salesTopProductsQuerySchema.safeParse(request.query)
      if (!parsed.success) return reply.status(400).send({ message: 'Invalid query', issues: parsed.error.issues })

      const tenantId = request.auth!.tenantId
      const { from, to, take, status, warehouseId, locationId } = parsed.data

      const rows = await db.$queryRaw<TopProductRow[]>`
        SELECT
          p.id as "productId",
          p.sku as "sku",
          p.name as "name",
          count(DISTINCT so.id) as "orderCount",
          sum(CASE WHEN ${warehouseId ?? null}::text IS NULL AND ${locationId ?? null}::text IS NULL THEN sol.quantity ELSE COALESCE(loc_match."matchedQty", 0) END)::text as "quantity",
          sum(CASE WHEN ${warehouseId ?? null}::text IS NULL AND ${locationId ?? null}::text IS NULL THEN sol.quantity * sol."unitPrice" ELSE COALESCE(loc_match."matchedQty", 0) * sol."unitPrice" END)::text as "amount"
        FROM "SalesOrder" so
        JOIN "SalesOrderLine" sol
          ON sol."salesOrderId" = so.id
          AND sol."tenantId" = so."tenantId"
        JOIN "Product" p
          ON p.id = sol."productId"
        LEFT JOIN LATERAL (
          SELECT SUM(sm.quantity) as "matchedQty"
          FROM "StockMovement" sm
          JOIN "Location" l ON l.id = sm."fromLocationId"
          WHERE sm."tenantId" = so."tenantId"
            AND sm."referenceType" = 'SALES_ORDER'
            AND sm."referenceId" = so."number"
            AND sm."productId" = sol."productId"
            AND (${warehouseId ?? null}::text IS NULL OR l."warehouseId" = ${warehouseId ?? null})
            AND (${locationId ?? null}::text IS NULL OR sm."fromLocationId" = ${locationId ?? null})
        ) loc_match ON true
        WHERE so."tenantId" = ${tenantId}
          AND (${status ?? null}::text IS NULL OR so.status = ${status ?? null}::"SalesOrderStatus")
          AND (${from ?? null}::timestamptz IS NULL OR so."createdAt" >= ${from ?? null})
          AND (${to ?? null}::timestamptz IS NULL OR so."createdAt" < ${to ?? null})
          AND (${warehouseId ?? null}::text IS NULL OR EXISTS (
            SELECT 1 FROM "StockMovement" sm
            JOIN "Location" l ON l.id = sm."fromLocationId"
            WHERE sm."tenantId" = so."tenantId"
              AND sm."referenceType" = 'SALES_ORDER'
              AND sm."referenceId" = so."number"
              AND l."warehouseId" = ${warehouseId ?? null}
          ))
          AND (${locationId ?? null}::text IS NULL OR EXISTS (
            SELECT 1 FROM "StockMovement" sm2
            WHERE sm2."tenantId" = so."tenantId"
              AND sm2."referenceType" = 'SALES_ORDER'
              AND sm2."referenceId" = so."number"
              AND sm2."fromLocationId" = ${locationId ?? null}
          ))
        GROUP BY p.id, p.sku, p.name
        ORDER BY sum(sol.quantity * sol."unitPrice") DESC NULLS LAST
        LIMIT ${take}
      `

      const items = rows.map((r) => ({
        productId: r.productId,
        sku: r.sku,
        name: r.name,
        orderCount: Number(r.orderCount ?? 0),
        quantity: r.quantity ?? '0',
        amount: r.amount ?? '0',
      }))

      return reply.send({ items })
    },
  )

  app.get(
    '/api/v1/reports/sales/top-products-by-presentation',
    {
      preHandler: [requireAuth(), requireModuleEnabled(db, 'SALES'), requirePermission(Permissions.ReportSalesRead)],
    },
    async (request, reply) => {
      const parsed = salesTopProductsQuerySchema.safeParse(request.query)
      if (!parsed.success) return reply.status(400).send({ message: 'Invalid query', issues: parsed.error.issues })

      const tenantId = request.auth!.tenantId
      const { from, to, take, status, warehouseId, locationId } = parsed.data

      const rows = await db.$queryRaw<TopProductByPresentationRow[]>`
        SELECT
          p.id as "productId",
          p.sku as "sku",
          p.name as "name",
          pp.id as "presentationId",
          COALESCE(pp.name, 'Unidad') as "presentationName",
          sum(COALESCE(sol."presentationQuantity", sol.quantity))::text as "quantity",
          sum(sol.quantity * sol."unitPrice")::text as "amount"
        FROM "SalesOrder" so
        JOIN "SalesOrderLine" sol
          ON sol."salesOrderId" = so.id
          AND sol."tenantId" = so."tenantId"
        JOIN "Product" p
          ON p.id = sol."productId"
        LEFT JOIN "ProductPresentation" pp
          ON pp.id = sol."presentationId"
          AND pp."tenantId" = sol."tenantId"
        WHERE so."tenantId" = ${tenantId}
          AND (${status ?? null}::text IS NULL OR so.status = ${status ?? null}::"SalesOrderStatus")
          AND (${from ?? null}::timestamptz IS NULL OR so."createdAt" >= ${from ?? null})
          AND (${to ?? null}::timestamptz IS NULL OR so."createdAt" < ${to ?? null})
          AND (${warehouseId ?? null}::text IS NULL OR EXISTS (
            SELECT 1 FROM "StockMovement" sm
            JOIN "Location" l ON l.id = sm."fromLocationId"
            WHERE sm."tenantId" = so."tenantId"
              AND sm."referenceType" = 'SALES_ORDER'
              AND sm."referenceId" = so."number"
              AND l."warehouseId" = ${warehouseId ?? null}
          ))
          AND (${locationId ?? null}::text IS NULL OR EXISTS (
            SELECT 1 FROM "StockMovement" sm2
            WHERE sm2."tenantId" = so."tenantId"
              AND sm2."referenceType" = 'SALES_ORDER'
              AND sm2."referenceId" = so."number"
              AND sm2."fromLocationId" = ${locationId ?? null}
          ))
        GROUP BY p.id, p.sku, p.name, pp.id, COALESCE(pp.name, 'Unidad')
        ORDER BY sum(sol.quantity * sol."unitPrice") DESC NULLS LAST
        LIMIT ${take}
      `

      const items = rows.map((r) => ({
        productId: r.productId,
        sku: r.sku,
        name: r.name,
        presentationId: r.presentationId,
        presentationName: r.presentationName ?? 'Unidad',
        quantity: r.quantity ?? '0',
        amount: r.amount ?? '0',
      }))

      return reply.send({ items })
    },
  )

  app.get(
    '/api/v1/reports/sales/monthly-details',
    {
      preHandler: [requireAuth(), requireModuleEnabled(db, 'SALES'), requirePermission(Permissions.ReportSalesRead)],
    },
    async (request, reply) => {
      const parsed = salesSummaryQuerySchema.safeParse(request.query)
      if (!parsed.success) return reply.status(400).send({ message: 'Invalid query', issues: parsed.error.issues })

      const tenantId = request.auth!.tenantId
      const { from, to, status, warehouseId, locationId } = parsed.data

      const rows = await db.$queryRaw<SalesMonthlyDetailRow[]>`
        SELECT
          so.id as "orderId",
          so."number" as "orderNumber",
          so.status as "orderStatus",
          so."createdAt" as "createdAt",
          so."deliveryDepartment" as "deliveryDepartment",
           c.id as "customerId",
           c.name as "customerName",
           c.department as "customerDepartment",
           sol.id as "lineId",
           p.sku as "productSku",
           p.name as "productName",
           sol.quantity::text as "quantity",
           sol."unitPrice"::text as "unitPrice",
           (sol.quantity * sol."unitPrice")::text as "lineTotal",
           w.id as "warehouseId",
           w.code as "warehouseCode",
            w.name as "warehouseName",
            COALESCE(NULLIF(u."fullName", ''), u.email) as "sellerName"
         FROM "SalesOrder" so
        JOIN "SalesOrderLine" sol
          ON sol."salesOrderId" = so.id
          AND sol."tenantId" = so."tenantId"
        LEFT JOIN "Customer" c
          ON c.id = so."customerId"
          AND c."tenantId" = so."tenantId"
        JOIN "Product" p
          ON p.id = sol."productId"
          AND p."tenantId" = sol."tenantId"
        LEFT JOIN "User" u
          ON u.id = COALESCE(so."sellerId", so."createdBy")
          AND u."tenantId" = so."tenantId"
        LEFT JOIN LATERAL (
          SELECT sm."fromLocationId" as "fromLocationId"
          FROM "StockMovement" sm
          WHERE sm."tenantId" = so."tenantId"
            AND sm."referenceType" = 'SALES_ORDER'
            AND sm."referenceId" = so."number"
            AND sm."productId" = sol."productId"
            AND (${warehouseId ?? null}::text IS NULL OR EXISTS (
              SELECT 1 FROM "Location" l
              WHERE l.id = sm."fromLocationId"
                AND l."tenantId" = sm."tenantId"
                AND (${warehouseId ?? null}::text IS NULL OR l."warehouseId" = ${warehouseId ?? null})
            ))
            AND (${locationId ?? null}::text IS NULL OR sm."fromLocationId" = ${locationId ?? null})
          LIMIT 1
        ) loc_match ON true
        LEFT JOIN "Location" loc ON loc.id = loc_match."fromLocationId"
        LEFT JOIN "Warehouse" w ON w.id = loc."warehouseId"
        WHERE so."tenantId" = ${tenantId}
          AND (${status ?? null}::text IS NULL OR so.status = ${status ?? null}::"SalesOrderStatus")
          AND (${from ?? null}::timestamptz IS NULL OR so."createdAt" >= ${from ?? null})
          AND (${to ?? null}::timestamptz IS NULL OR so."createdAt" < ${to ?? null})
          AND (${warehouseId ?? null}::text IS NULL OR EXISTS (
            SELECT 1 FROM "StockMovement" sm
            JOIN "Location" l ON l.id = sm."fromLocationId"
            WHERE sm."tenantId" = so."tenantId"
              AND sm."referenceType" = 'SALES_ORDER'
              AND sm."referenceId" = so."number"
              AND l."warehouseId" = ${warehouseId ?? null}
          ))
          AND (${locationId ?? null}::text IS NULL OR EXISTS (
            SELECT 1 FROM "StockMovement" sm2
            WHERE sm2."tenantId" = so."tenantId"
              AND sm2."referenceType" = 'SALES_ORDER'
              AND sm2."referenceId" = so."number"
              AND sm2."fromLocationId" = ${locationId ?? null}
          ))
        ORDER BY so."createdAt" DESC
      `

      const items = rows.map((r) => ({
        orderId: r.orderId,
        orderNumber: r.orderNumber,
        orderStatus: r.orderStatus,
        createdAt: r.createdAt.toISOString(),
        customerName: r.customerName,
        customerDepartment: r.deliveryDepartment ?? r.customerDepartment ?? null,
        customerId: r.customerId ?? null,
        lineId: r.lineId,
        productSku: r.productSku ?? null,
        productName: r.productName,
        quantity: r.quantity ?? '0',
        unitPrice: r.unitPrice ?? '0',
        lineTotal: r.lineTotal ?? '0',
        warehouseCode: r.warehouseCode ?? null,
        warehouseId: r.warehouseId ?? null,
        warehouseName: r.warehouseName ?? null,
        sellerName: r.sellerName ?? null,
      }))

      return reply.send({ items })
    },
  )

  app.get(
    '/api/v1/reports/sales/branch-monthly-summary',
    {
      preHandler: [requireAuth(), requireModuleEnabled(db, 'SALES'), requirePermission(Permissions.ReportSalesRead)],
    },
    async (request, reply) => {
      const parsed = salesSummaryQuerySchema.safeParse(request.query)
      if (!parsed.success) return reply.status(400).send({ message: 'Invalid query', issues: parsed.error.issues })

      const tenantId = request.auth!.tenantId
      const { from, to, status, warehouseId, locationId } = parsed.data

      const summaryRows = await db.$queryRaw<SalesBranchSummaryRow[]>`
        SELECT
          sum(sol.quantity * sol."unitPrice")::text as "totalRevenue",
          count(distinct so.id) as "totalOrders",
          sum(sol.quantity)::text as "totalUnits",
          count(distinct so."customerId") as "distinctCustomers",
          count(distinct sol."productId") as "distinctProducts"
        FROM "SalesOrder" so
        JOIN "SalesOrderLine" sol
          ON sol."salesOrderId" = so.id
          AND sol."tenantId" = so."tenantId"
        WHERE so."tenantId" = ${tenantId}
          AND (${status ?? null}::text IS NULL OR so.status = ${status ?? null}::"SalesOrderStatus")
          AND (${from ?? null}::timestamptz IS NULL OR so."createdAt" >= ${from ?? null})
          AND (${to ?? null}::timestamptz IS NULL OR so."createdAt" < ${to ?? null})
          AND (${warehouseId ?? null}::text IS NULL OR EXISTS (
            SELECT 1 FROM "StockMovement" sm
            JOIN "Location" l ON l.id = sm."fromLocationId"
            WHERE sm."tenantId" = so."tenantId"
              AND sm."referenceType" = 'SALES_ORDER'
              AND sm."referenceId" = so."number"
              AND l."warehouseId" = ${warehouseId ?? null}
          ))
          AND (${locationId ?? null}::text IS NULL OR EXISTS (
            SELECT 1 FROM "StockMovement" sm2
            WHERE sm2."tenantId" = so."tenantId"
              AND sm2."referenceType" = 'SALES_ORDER'
              AND sm2."referenceId" = so."number"
              AND sm2."fromLocationId" = ${locationId ?? null}
          ))
      `

      const customerRows = await db.$queryRaw<Array<{
        customerId: string
        customerName: string
        city: string | null
        department: string | null
        ordersCount: bigint | number
        quantity: string | null
        amount: string | null
        paidOrdersCount: bigint | number
        lastPaidAt: Date | null
        paymentModes: string | null
        hasAnyReceipt: boolean | null
        hasPartial: boolean | null
        lastReceiptPhotoUrl: string | null
      }>>`
        SELECT
          c.id as "customerId",
          c.name as "customerName",
          c.city as "city",
          c."department" as "department",
          count(distinct so.id) as "ordersCount",
          sum(CASE WHEN ${warehouseId ?? null}::text IS NULL AND ${locationId ?? null}::text IS NULL THEN sol.quantity ELSE COALESCE(loc_match."matchedQty", 0) END)::text as "quantity",
          sum(CASE WHEN ${warehouseId ?? null}::text IS NULL AND ${locationId ?? null}::text IS NULL THEN sol.quantity * sol."unitPrice" ELSE COALESCE(loc_match."matchedQty", 0) * sol."unitPrice" END)::text as "amount",
          count(distinct CASE WHEN so."paidAt" IS NOT NULL THEN so.id END) as "paidOrdersCount",
          max(so."paidAt") as "lastPaidAt",
          (
            SELECT string_agg(DISTINCT pm."paymentMode", ', ' ORDER BY pm."paymentMode")
            FROM "SalesOrderPayment" pm
            JOIN "SalesOrder" so2 ON so2.id = pm."salesOrderId"
            WHERE so2."tenantId" = ${tenantId}
              AND so2."customerId" = c.id
              AND (${from ?? null}::timestamptz IS NULL OR so2."createdAt" >= ${from ?? null})
              AND (${to ?? null}::timestamptz IS NULL OR so2."createdAt" < ${to ?? null})
              AND (${status ?? null}::text IS NULL OR so2.status = ${status ?? null}::"SalesOrderStatus")
          ) as "paymentModes",
          EXISTS (
            SELECT 1
            FROM "SalesOrder" so3
            LEFT JOIN "SalesOrderPayment" pm2 ON pm2."salesOrderId" = so3.id
            WHERE so3."tenantId" = ${tenantId}
              AND so3."customerId" = c.id
              AND (${from ?? null}::timestamptz IS NULL OR so3."createdAt" >= ${from ?? null})
              AND (${to ?? null}::timestamptz IS NULL OR so3."createdAt" < ${to ?? null})
              AND (${status ?? null}::text IS NULL OR so3.status = ${status ?? null}::"SalesOrderStatus")
              AND (
                so3."paymentReceiptPhotoUrl" IS NOT NULL
                OR so3."paymentReceiptPhotoKey" IS NOT NULL
                OR (so3."paymentReceiptRef" IS NOT NULL AND btrim(so3."paymentReceiptRef") <> '')
                OR pm2."paymentReceiptPhotoUrl" IS NOT NULL
                OR pm2."paymentReceiptPhotoKey" IS NOT NULL
                OR (pm2."paymentReceiptRef" IS NOT NULL AND btrim(pm2."paymentReceiptRef") <> '')
              )
          ) as "hasAnyReceipt",
          EXISTS (
            SELECT 1
            FROM "SalesOrder" so4
            WHERE so4."tenantId" = ${tenantId}
              AND so4."customerId" = c.id
              AND (${from ?? null}::timestamptz IS NULL OR so4."createdAt" >= ${from ?? null})
              AND (${to ?? null}::timestamptz IS NULL OR so4."createdAt" < ${to ?? null})
              AND (${status ?? null}::text IS NULL OR so4.status = ${status ?? null}::"SalesOrderStatus")
              AND (
                (SELECT count(*) FROM "SalesOrderPayment" pcount WHERE pcount."salesOrderId" = so4.id) > 1
              )
          ) as "hasPartial",
          (
            SELECT pm3."paymentReceiptPhotoUrl"
            FROM "SalesOrderPayment" pm3
            JOIN "SalesOrder" so5 ON so5.id = pm3."salesOrderId"
            WHERE so5."tenantId" = ${tenantId}
              AND so5."customerId" = c.id
              AND pm3."paymentReceiptPhotoUrl" IS NOT NULL
              AND (${from ?? null}::timestamptz IS NULL OR so5."createdAt" >= ${from ?? null})
              AND (${to ?? null}::timestamptz IS NULL OR so5."createdAt" < ${to ?? null})
              AND (${status ?? null}::text IS NULL OR so5.status = ${status ?? null}::"SalesOrderStatus")
            ORDER BY pm3."createdAt" DESC NULLS LAST
            LIMIT 1
          ) as "lastReceiptPhotoUrl"
        FROM "SalesOrder" so
        JOIN "Customer" c
          ON c.id = so."customerId"
        JOIN "SalesOrderLine" sol
          ON sol."salesOrderId" = so.id
          AND sol."tenantId" = so."tenantId"
        LEFT JOIN LATERAL (
          SELECT SUM(sm.quantity) as "matchedQty"
          FROM "StockMovement" sm
          JOIN "Location" l ON l.id = sm."fromLocationId"
          WHERE sm."tenantId" = so."tenantId"
            AND sm."referenceType" = 'SALES_ORDER'
            AND sm."referenceId" = so."number"
            AND sm."productId" = sol."productId"
            AND (${warehouseId ?? null}::text IS NULL OR l."warehouseId" = ${warehouseId ?? null})
            AND (${locationId ?? null}::text IS NULL OR sm."fromLocationId" = ${locationId ?? null})
        ) loc_match ON true
        WHERE so."tenantId" = ${tenantId}
          AND (${status ?? null}::text IS NULL OR so.status = ${status ?? null}::"SalesOrderStatus")
          AND (${from ?? null}::timestamptz IS NULL OR so."createdAt" >= ${from ?? null})
          AND (${to ?? null}::timestamptz IS NULL OR so."createdAt" < ${to ?? null})
          AND (${warehouseId ?? null}::text IS NULL OR EXISTS (
            SELECT 1 FROM "StockMovement" sm
            JOIN "Location" l ON l.id = sm."fromLocationId"
            WHERE sm."tenantId" = so."tenantId"
              AND sm."referenceType" = 'SALES_ORDER'
              AND sm."referenceId" = so."number"
              AND l."warehouseId" = ${warehouseId ?? null}
          ))
          AND (${locationId ?? null}::text IS NULL OR EXISTS (
            SELECT 1 FROM "StockMovement" sm2
            WHERE sm2."tenantId" = so."tenantId"
              AND sm2."referenceType" = 'SALES_ORDER'
              AND sm2."referenceId" = so."number"
              AND sm2."fromLocationId" = ${locationId ?? null}
          ))
        GROUP BY c.id, c.name, c.city, c."department"
        ORDER BY sum(sol.quantity * sol."unitPrice") DESC NULLS LAST
      `

      const productRows = await db.$queryRaw<SalesBranchProductRow[]>`
        SELECT
          p.id as "productId",
          p.sku as "sku",
          p.name as "productName",
          pp.id as "presentationId",
          COALESCE(pp.name, 'Unidad') as "presentationName",
          sum(CASE WHEN ${warehouseId ?? null}::text IS NULL AND ${locationId ?? null}::text IS NULL THEN sol.quantity ELSE COALESCE(loc_match."matchedQty", 0) END)::text as "quantity",
          sum(CASE WHEN ${warehouseId ?? null}::text IS NULL AND ${locationId ?? null}::text IS NULL THEN sol.quantity * sol."unitPrice" ELSE COALESCE(loc_match."matchedQty", 0) * sol."unitPrice" END)::text as "amount"
        FROM "SalesOrder" so
        JOIN "SalesOrderLine" sol
          ON sol."salesOrderId" = so.id
          AND sol."tenantId" = so."tenantId"
        JOIN "Product" p
          ON p.id = sol."productId"
          AND p."tenantId" = sol."tenantId"
        LEFT JOIN "ProductPresentation" pp
          ON pp.id = sol."presentationId"
          AND pp."tenantId" = sol."tenantId"
        LEFT JOIN LATERAL (
          SELECT SUM(sm.quantity) as "matchedQty"
          FROM "StockMovement" sm
          JOIN "Location" l ON l.id = sm."fromLocationId"
          WHERE sm."tenantId" = so."tenantId"
            AND sm."referenceType" = 'SALES_ORDER'
            AND sm."referenceId" = so."number"
            AND sm."productId" = sol."productId"
            AND (${warehouseId ?? null}::text IS NULL OR l."warehouseId" = ${warehouseId ?? null})
            AND (${locationId ?? null}::text IS NULL OR sm."fromLocationId" = ${locationId ?? null})
        ) loc_match ON true
        WHERE so."tenantId" = ${tenantId}
          AND (${status ?? null}::text IS NULL OR so.status = ${status ?? null}::"SalesOrderStatus")
          AND (${from ?? null}::timestamptz IS NULL OR so."createdAt" >= ${from ?? null})
          AND (${to ?? null}::timestamptz IS NULL OR so."createdAt" < ${to ?? null})
          AND (${warehouseId ?? null}::text IS NULL OR EXISTS (
            SELECT 1 FROM "StockMovement" sm
            JOIN "Location" l ON l.id = sm."fromLocationId"
            WHERE sm."tenantId" = so."tenantId"
              AND sm."referenceType" = 'SALES_ORDER'
              AND sm."referenceId" = so."number"
              AND l."warehouseId" = ${warehouseId ?? null}
          ))
          AND (${locationId ?? null}::text IS NULL OR EXISTS (
            SELECT 1 FROM "StockMovement" sm2
            WHERE sm2."tenantId" = so."tenantId"
              AND sm2."referenceType" = 'SALES_ORDER'
              AND sm2."referenceId" = so."number"
              AND sm2."fromLocationId" = ${locationId ?? null}
          ))
        GROUP BY p.id, p.sku, p.name, pp.id, COALESCE(pp.name, 'Unidad')
        ORDER BY sum(sol.quantity * sol."unitPrice") DESC NULLS LAST
      `

      const s = summaryRows[0] ?? {
        totalRevenue: null,
        totalOrders: 0n,
        totalUnits: null,
        distinctCustomers: 0n,
        distinctProducts: 0n,
      }

      return reply.send({
        summary: {
          totalRevenue: s.totalRevenue ?? '0',
          totalOrders: Number(s.totalOrders),
          totalUnits: s.totalUnits ?? '0',
          distinctCustomers: Number(s.distinctCustomers),
          distinctProducts: Number(s.distinctProducts),
        },
        customers: customerRows.map((r) => ({
          customerId: r.customerId,
          customerName: r.customerName,
          city: r.city,
          department: r.department,
          ordersCount: Number(r.ordersCount),
          quantity: r.quantity ?? '0',
          amount: r.amount ?? '0',
          paidOrdersCount: Number(r.paidOrdersCount ?? 0),
          lastPaidAt: r.lastPaidAt ? r.lastPaidAt.toISOString() : null,
          paymentModes: r.paymentModes ?? null,
          hasAnyReceipt: Boolean(r.hasAnyReceipt),
          hasPartial: Boolean(r.hasPartial),
          lastReceiptPhotoUrl: r.lastReceiptPhotoUrl ?? null,
        })),
        products: productRows.map((r) => ({
          productId: r.productId,
          sku: r.sku ?? null,
          productName: r.productName,
          presentationId: r.presentationId ?? null,
          presentationName: r.presentationName ?? 'Unidad',
          quantity: r.quantity ?? '0',
          amount: r.amount ?? '0',
        })),
      })
    },
  )

  app.post(
    '/api/v1/reports/sales/email',
    {
      preHandler: [requireAuth(), requireModuleEnabled(db, 'SALES'), requirePermission(Permissions.ReportSalesRead)],
    },
    async (request, reply) => {
      const parsed = reportEmailBodySchema.safeParse(request.body)
      if (!parsed.success) return reply.status(400).send({ message: 'Invalid body', issues: parsed.error.issues })

      const { to, subject, filename, pdfBase64, message } = parsed.data

      try {
        await mailer.sendReportEmail({
          to,
          subject: subject ?? 'Reporte de ventas',
          text: (message ?? '').trim() || 'Adjunto encontrarás el reporte solicitado.',
          attachment: { filename: filename ?? 'reporte-ventas.pdf', contentBase64: pdfBase64 },
        })
      } catch (e: any) {
        const msg = typeof e?.message === 'string' ? e.message : 'Failed to send email'
        return reply.status(400).send({ message: msg })
      }

      return reply.send({ ok: true })
    },
  )

  app.get(
    '/api/v1/reports/sales/by-seller',
    {
      preHandler: [requireAuth(), requireModuleEnabled(db, 'SALES'), requirePermission(Permissions.ReportSalesRead)],
    },
    async (request, reply) => {
      const parsed = salesBySellerQuerySchema.safeParse(request.query)
      if (!parsed.success) return reply.status(400).send({ message: 'Invalid query', issues: parsed.error.issues })

      const tenantId = request.auth!.tenantId
      const { from, to, take, status, warehouseId, locationId } = parsed.data

      if (branchDepartmentsOfMissing(request)) return reply.status(409).send({ message: 'Seleccione su sucursal antes de continuar' })
      const branchDepartments = branchDepartmentsOf(request)

      const rows = await db.$queryRaw<SalesBySellerRow[]>`
        SELECT
          u.id as "sellerId",
          COALESCE(NULLIF(u."fullName", ''), u.email, 'Sin vendedor') as "sellerName",
          count(distinct so.id) as "ordersCount",
          sum(CASE WHEN ${warehouseId ?? null}::text IS NULL AND ${locationId ?? null}::text IS NULL THEN sol.quantity ELSE COALESCE(loc_match."matchedQty", 0) END)::text as "quantity",
          sum(CASE WHEN ${warehouseId ?? null}::text IS NULL AND ${locationId ?? null}::text IS NULL THEN sol.quantity * sol."unitPrice" ELSE COALESCE(loc_match."matchedQty", 0) * sol."unitPrice" END)::text as "amount",
          count(distinct CASE WHEN so."paidAt" IS NOT NULL THEN so.id END) as "paidOrdersCount",
          max(so."paidAt") as "lastPaidAt",
          (
            SELECT string_agg(DISTINCT pm."paymentMode", ', ' ORDER BY pm."paymentMode")
            FROM "SalesOrderPayment" pm
            JOIN "SalesOrder" so2 ON so2.id = pm."salesOrderId"
            WHERE so2."tenantId" = ${tenantId}
              AND COALESCE(so2."sellerId", so2."createdBy") IS NOT DISTINCT FROM u.id
              AND (${from ?? null}::timestamptz IS NULL OR so2."createdAt" >= ${from ?? null})
              AND (${to ?? null}::timestamptz IS NULL OR so2."createdAt" < ${to ?? null})
              AND (${status ?? null}::text IS NULL OR so2.status = ${status ?? null}::"SalesOrderStatus")
          ) as "paymentModes",
          EXISTS (
            SELECT 1
            FROM "SalesOrder" so3
            LEFT JOIN "SalesOrderPayment" pm2 ON pm2."salesOrderId" = so3.id
            WHERE so3."tenantId" = ${tenantId}
              AND COALESCE(so3."sellerId", so3."createdBy") IS NOT DISTINCT FROM u.id
              AND (${from ?? null}::timestamptz IS NULL OR so3."createdAt" >= ${from ?? null})
              AND (${to ?? null}::timestamptz IS NULL OR so3."createdAt" < ${to ?? null})
              AND (${status ?? null}::text IS NULL OR so3.status = ${status ?? null}::"SalesOrderStatus")
              AND (
                so3."paymentReceiptPhotoUrl" IS NOT NULL
                OR so3."paymentReceiptPhotoKey" IS NOT NULL
                OR (so3."paymentReceiptRef" IS NOT NULL AND btrim(so3."paymentReceiptRef") <> '')
                OR pm2."paymentReceiptPhotoUrl" IS NOT NULL
                OR pm2."paymentReceiptPhotoKey" IS NOT NULL
                OR (pm2."paymentReceiptRef" IS NOT NULL AND btrim(pm2."paymentReceiptRef") <> '')
              )
          ) as "hasAnyReceipt",
          EXISTS (
            SELECT 1
            FROM "SalesOrder" so4
            WHERE so4."tenantId" = ${tenantId}
              AND COALESCE(so4."sellerId", so4."createdBy") IS NOT DISTINCT FROM u.id
              AND (${from ?? null}::timestamptz IS NULL OR so4."createdAt" >= ${from ?? null})
              AND (${to ?? null}::timestamptz IS NULL OR so4."createdAt" < ${to ?? null})
              AND (${status ?? null}::text IS NULL OR so4.status = ${status ?? null}::"SalesOrderStatus")
              AND (SELECT count(*) FROM "SalesOrderPayment" pcount WHERE pcount."salesOrderId" = so4.id) > 1
          ) as "hasPartial",
          (
            SELECT pm3."paymentReceiptPhotoUrl"
            FROM "SalesOrderPayment" pm3
            JOIN "SalesOrder" so5 ON so5.id = pm3."salesOrderId"
            WHERE so5."tenantId" = ${tenantId}
              AND COALESCE(so5."sellerId", so5."createdBy") IS NOT DISTINCT FROM u.id
              AND pm3."paymentReceiptPhotoUrl" IS NOT NULL
              AND (${from ?? null}::timestamptz IS NULL OR so5."createdAt" >= ${from ?? null})
              AND (${to ?? null}::timestamptz IS NULL OR so5."createdAt" < ${to ?? null})
              AND (${status ?? null}::text IS NULL OR so5.status = ${status ?? null}::"SalesOrderStatus")
            ORDER BY pm3."createdAt" DESC NULLS LAST
            LIMIT 1
          ) as "lastReceiptPhotoUrl"
        FROM "SalesOrder" so
        LEFT JOIN "User" u
          ON u.id = COALESCE(so."sellerId", so."createdBy")
          AND u."tenantId" = so."tenantId"
        LEFT JOIN "Customer" c
          ON c.id = so."customerId"
          AND c."tenantId" = so."tenantId"
        JOIN "SalesOrderLine" sol
          ON sol."salesOrderId" = so.id
          AND sol."tenantId" = so."tenantId"
        LEFT JOIN LATERAL (
          SELECT SUM(sm.quantity) as "matchedQty"
          FROM "StockMovement" sm
          JOIN "Location" l ON l.id = sm."fromLocationId"
          WHERE sm."tenantId" = so."tenantId"
            AND sm."referenceType" = 'SALES_ORDER'
            AND sm."referenceId" = so."number"
            AND sm."productId" = sol."productId"
            AND (${warehouseId ?? null}::text IS NULL OR l."warehouseId" = ${warehouseId ?? null})
            AND (${locationId ?? null}::text IS NULL OR sm."fromLocationId" = ${locationId ?? null})
        ) loc_match ON true
        WHERE so."tenantId" = ${tenantId}
          AND (${status ?? null}::text IS NULL OR so.status = ${status ?? null}::"SalesOrderStatus")
          AND (${from ?? null}::timestamptz IS NULL OR so."createdAt" >= ${from ?? null})
          AND (${to ?? null}::timestamptz IS NULL OR so."createdAt" < ${to ?? null})
          AND (${branchDepartments ?? null}::text[] IS NULL OR
            (so."deliveryDepartment" = ANY(${branchDepartments ?? null}::text[]) OR
             (so."deliveryDepartment" IS NULL OR so."deliveryDepartment" = '') AND c."department" = ANY(${branchDepartments ?? null}::text[])))
          AND (${warehouseId ?? null}::text IS NULL OR EXISTS (
            SELECT 1 FROM "StockMovement" sm
            JOIN "Location" l ON l.id = sm."fromLocationId"
            WHERE sm."tenantId" = so."tenantId"
              AND sm."referenceType" = 'SALES_ORDER'
              AND sm."referenceId" = so."number"
              AND l."warehouseId" = ${warehouseId ?? null}
          ))
          AND (${locationId ?? null}::text IS NULL OR EXISTS (
            SELECT 1 FROM "StockMovement" sm2
            WHERE sm2."tenantId" = so."tenantId"
              AND sm2."referenceType" = 'SALES_ORDER'
              AND sm2."referenceId" = so."number"
              AND sm2."fromLocationId" = ${locationId ?? null}
          ))
        GROUP BY u.id, COALESCE(NULLIF(u."fullName", ''), u.email, 'Sin vendedor')
        ORDER BY sum(CASE WHEN ${warehouseId ?? null}::text IS NULL AND ${locationId ?? null}::text IS NULL THEN sol.quantity * sol."unitPrice" ELSE COALESCE(loc_match."matchedQty", 0) * sol."unitPrice" END) DESC NULLS LAST
        LIMIT ${take}
      `

      const items = rows.map((r) => ({
        sellerId: r.sellerId,
        sellerName: r.sellerName ?? 'Sin vendedor',
        ordersCount: Number(r.ordersCount),
        quantity: r.quantity ?? '0',
        amount: r.amount ?? '0',
        paidOrdersCount: Number(r.paidOrdersCount ?? 0),
        lastPaidAt: r.lastPaidAt ? r.lastPaidAt.toISOString() : null,
        paymentModes: r.paymentModes ?? null,
        hasAnyReceipt: Boolean(r.hasAnyReceipt),
        hasPartial: Boolean(r.hasPartial),
        lastReceiptPhotoUrl: r.lastReceiptPhotoUrl ?? null,
      }))

      return reply.send({ items })
    },
  )
}
