import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { prisma } from '../../db/prisma.js'
import { AuditService } from '../../../application/audit/auditService.js'
import { requireAuth, requireModuleEnabled, requirePermission } from '../../../application/security/rbac.js'
import { Permissions } from '../../../application/security/permissions.js'
import { branchDepartmentsOf, branchDepartmentsOfMissing } from '../../../application/security/branch.js'
import { cityToDepartment } from '../../../shared/geo.js'
import { currentYearUtc, nextSequence } from '../../../application/shared/sequence.js'

const listQuerySchema = z.object({
  take: z.coerce.number().int().min(1).max(1000).default(50),
  cursor: z.string().uuid().optional(),
  status: z.enum(['DRAFT', 'CONFIRMED', 'FULFILLED', 'CANCELLED']).optional(),
  customerId: z.string().trim().min(1).optional(),
  customerSearch: z.string().optional(),
  productId: z.string().uuid().optional(),
   deliveryCity: z.string().optional(),
   deliveryDepartment: z.string().optional(),
  from: z.coerce.date().optional(),
  to: z.coerce.date().optional(),
  warehouseId: z.string().uuid().optional(),
  locationId: z.string().uuid().optional(),
})

const deliveriesQuerySchema = z.object({
  take: z.coerce.number().int().min(1).max(100).default(50),
  cursor: z.string().uuid().optional(),
  status: z.enum(['PENDING', 'DELIVERED', 'ALL']).default('PENDING'),
  departments: z.string().optional(),
  q: z.string().trim().min(1).max(200).optional(),
})

const orderCreateSchema = z.object({
  quoteId: z.string().uuid(),
})

const orderConfirmSchema = z.object({
  version: z.number().int().positive(),
})

const orderCancelSchema = z.object({
  version: z.number().int().positive(),
  note: z.string().trim().max(500).optional(),
})

const orderFulfillSchema = z.object({
  version: z.number().int().positive(),
  fromLocationId: z.string().uuid(),
  note: z.string().trim().max(500).optional(),
})

const orderDeliverSchema = z.object({
  version: z.number().int().positive(),
  fromLocationId: z.string().uuid().optional(),
  note: z.string().trim().max(500).optional(),
})

const orderDeliverWithReturnsSchema = z.object({
  version: z.number().int().positive(),
  fromLocationId: z.string().uuid().optional(),
  note: z.string().trim().max(500).optional(),
  returns: z
    .array(
      z.object({
        lineId: z.string().uuid(),
        productId: z.string().uuid(),
        batchId: z.string().uuid().nullable().optional(),
        quantity: z.coerce.number().int().positive(),
        reason: z.string().trim().max(500).optional(),
        note: z.string().trim().max(500).optional(),
      }),
    )
    .optional()
    .default([]),
})

type LockedBalanceRow = { id: string; quantity: string }

type LockedBalanceForDeliveryRow = {
  id: string
  quantity: string
  reservedQuantity: string
  locationId: string
  productId: string
  batchId: string | null
}

async function fulfillOrderInTx(
  tx: any,
  args: {
    tenantId: string
    orderId: string
    userId: string
    version: number
    fromLocationId: string
    note?: string
    deliveredAt?: Date
  },
): Promise<{ orderBefore: any; updatedOrder: any; createdMovements: any[]; changedBalances: any[] }> {
  const todayUtc = startOfTodayUtc()

  const order = await tx.salesOrder.findFirst({
    where: { id: args.orderId, tenantId: args.tenantId },
    select: { id: true, number: true, status: true, version: true, customerId: true, paymentMode: true, deliveryCity: true },
  })
  if (!order) {
    const err = new Error('Not found') as Error & { statusCode?: number }
    err.statusCode = 404
    throw err
  }
  if (order.version !== args.version) {
    const err = new Error('Version conflict') as Error & { statusCode?: number }
    err.statusCode = 409
    throw err
  }
  if (order.status !== 'CONFIRMED') {
    const err = new Error('Only CONFIRMED orders can be fulfilled') as Error & { statusCode?: number }
    err.statusCode = 409
    throw err
  }

  // Order is being fulfilled: release reservations first so reservedQuantity doesn't linger.
  await releaseReservationsForOrder(tx, { tenantId: args.tenantId, orderId: order.id, userId: args.userId })

  const location = await tx.location.findFirst({
    where: { id: args.fromLocationId, tenantId: args.tenantId, isActive: true },
    select: { id: true },
  })
  if (!location) {
    const err = new Error('Location not found') as Error & { statusCode?: number }
    err.statusCode = 404
    throw err
  }

  const lines = await tx.salesOrderLine.findMany({
    where: { tenantId: args.tenantId, salesOrderId: order.id },
    select: { id: true, productId: true, batchId: true, quantity: true },
    orderBy: { createdAt: 'asc' },
  })
  if (lines.length === 0) {
    const err = new Error('Order has no lines') as Error & { statusCode?: number }
    err.statusCode = 409
    throw err
  }

  const selectFefoBatchId = async (productId: string, qty: number): Promise<string | null> => {
    // Prefer batches with an expiry date (soonest first)
    const withExpiry = await tx.inventoryBalance.findMany({
      where: {
        tenantId: args.tenantId,
        locationId: args.fromLocationId,
        productId,
        batchId: { not: null },
        quantity: { gte: qty },
        batch: { expiresAt: { not: null, gte: todayUtc } },
      },
      take: 1,
      orderBy: [{ batch: { expiresAt: 'asc' } }, { id: 'asc' }],
      select: { batchId: true },
    })
    if (withExpiry[0]?.batchId) return withExpiry[0].batchId

    // Then allow batches without expiry date
    const withoutExpiry = await tx.inventoryBalance.findMany({
      where: {
        tenantId: args.tenantId,
        locationId: args.fromLocationId,
        productId,
        batchId: { not: null },
        quantity: { gte: qty },
        batch: { expiresAt: null },
      },
      take: 1,
      orderBy: [{ id: 'asc' }],
      select: { batchId: true },
    })
    return withoutExpiry[0]?.batchId ?? null
  }

  // FEFO auto-pick
  const effectiveBatchIdByLineId = new Map<string, string | null>()
  for (const line of lines) {
    const qty = Number(line.quantity)
    if (!line.batchId) {
      const chosen = await selectFefoBatchId(line.productId, qty)
      effectiveBatchIdByLineId.set(line.id, chosen)
      if (chosen) {
        await tx.salesOrderLine.update({ where: { id: line.id }, data: { batchId: chosen, createdBy: args.userId } })
      }
    } else {
      effectiveBatchIdByLineId.set(line.id, line.batchId)
    }
  }

  // Expiry rule
  for (const line of lines) {
    const batchId = effectiveBatchIdByLineId.get(line.id) ?? null
    if (!batchId) continue
    const batch = await tx.batch.findFirst({
      where: { id: batchId, tenantId: args.tenantId, productId: line.productId },
      select: { id: true, expiresAt: true, batchNumber: true },
    })
    if (!batch) {
      const err = new Error('Batch not found') as Error & { statusCode?: number }
      err.statusCode = 404
      throw err
    }
    if (batch.expiresAt && batch.expiresAt < todayUtc) {
      const err = new Error('Batch is expired') as Error & { statusCode?: number; code?: string; meta?: any }
      err.statusCode = 409
      err.code = 'BATCH_EXPIRED'
      err.meta = { batchId: batch.id, batchNumber: batch.batchNumber, expiresAt: batch.expiresAt.toISOString() }
      throw err
    }
  }

  // Lock balances for each (product,batch) in this location
  const lockBalance = async (productId: string, batchId: string | null) => {
    if (batchId === null) {
      const rows = await tx.$queryRaw<LockedBalanceRow[]>`
        SELECT "id", "quantity" FROM "InventoryBalance"
        WHERE "tenantId" = ${args.tenantId} AND "locationId" = ${args.fromLocationId} AND "productId" = ${productId} AND "batchId" IS NULL
        FOR UPDATE
      `
      return rows[0] ?? null
    }
    const rows = await tx.$queryRaw<LockedBalanceRow[]>`
      SELECT "id", "quantity" FROM "InventoryBalance"
      WHERE "tenantId" = ${args.tenantId} AND "locationId" = ${args.fromLocationId} AND "productId" = ${productId} AND "batchId" = ${batchId}
      FOR UPDATE
    `
    return rows[0] ?? null
  }

  for (const line of lines) {
    const batchId = effectiveBatchIdByLineId.get(line.id) ?? null
    await lockBalance(line.productId, batchId)
  }

  const changedBalances: any[] = []
  const createdMovements: any[] = []
  const year = currentYearUtc()

  for (const line of lines) {
    const batchId = effectiveBatchIdByLineId.get(line.id) ?? null
    const qty = Number(line.quantity)

    const current = await tx.inventoryBalance.findFirst({
      where: { tenantId: args.tenantId, locationId: args.fromLocationId, productId: line.productId, batchId },
      select: { id: true, quantity: true },
    })
    const currentQty = current ? Number(current.quantity) : 0
    const nextQty = currentQty - qty
    if (nextQty < 0) {
      const err = new Error('Insufficient stock') as Error & { statusCode?: number }
      err.statusCode = 409
      throw err
    }

    const balance = current
      ? await tx.inventoryBalance.update({
          where: { id: current.id },
          data: { quantity: decimalFromNumber(nextQty), version: { increment: 1 }, createdBy: args.userId },
          select: { id: true, locationId: true, productId: true, batchId: true, quantity: true, version: true, updatedAt: true },
        })
      : await tx.inventoryBalance.create({
          data: {
            tenantId: args.tenantId,
            locationId: args.fromLocationId,
            productId: line.productId,
            batchId,
            quantity: decimalFromNumber(nextQty),
            createdBy: args.userId,
          },
          select: { id: true, locationId: true, productId: true, batchId: true, quantity: true, version: true, updatedAt: true },
        })

    changedBalances.push(balance)

    const seq = await nextSequence(tx, { tenantId: args.tenantId, year, key: 'MS' })
    const movement = await tx.stockMovement.create({
      data: {
        tenantId: args.tenantId,
        number: seq.number,
        numberYear: year,
        type: 'OUT',
        productId: line.productId,
        batchId,
        fromLocationId: args.fromLocationId,
        toLocationId: null,
        quantity: decimalFromNumber(qty),
        referenceType: 'SALES_ORDER',
        referenceId: order.number,
        note: args.note ?? null,
        createdBy: args.userId,
      },
      select: {
        id: true,
        number: true,
        numberYear: true,
        type: true,
        productId: true,
        batchId: true,
        fromLocationId: true,
        toLocationId: true,
        quantity: true,
        createdAt: true,
        referenceType: true,
        referenceId: true,
      },
    })
    createdMovements.push(movement)
  }

  const updatedOrder = await tx.salesOrder.update({
    where: { id: order.id },
    data: {
      status: 'FULFILLED',
      ...(args.deliveredAt !== undefined ? { deliveredAt: args.deliveredAt } : {}),
      version: { increment: 1 },
    },
    select: { id: true, number: true, status: true, version: true, paymentMode: true, deliveredAt: true, updatedAt: true, deliveryCity: true },
  })

  return { orderBefore: order, updatedOrder, createdMovements, changedBalances }
}

function decimalFromNumber(value: number): string {
  return value.toString()
}

function generateOrderNumber(): string {
  const d = new Date()
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  const rand = Math.floor(Math.random() * 10000)
    .toString()
    .padStart(4, '0')
  return `SO-${y}${m}${day}-${rand}`
}

function startOfTodayUtc(): Date {
  const now = new Date()
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), 0, 0, 0, 0))
}

function toNumber(value: any): number {
  const n = typeof value === 'number' ? value : Number(value)
  return Number.isFinite(n) ? n : 0
}

function addDaysUtc(date: Date, days: number): Date {
  const ms = date.getTime() + Math.max(0, days) * 24 * 60 * 60 * 1000
  return new Date(ms)
}

function parseCreditDays(paymentMode: string): number {
  const mode = (paymentMode ?? '').trim().toUpperCase()
  if (mode === 'CASH') return 0
  const m = mode.match(/^CREDIT_(\d{1,3})$/)
  if (!m) return 0
  const days = Number(m[1])
  return Number.isFinite(days) ? Math.max(0, days) : 0
}

async function reserveForOrder(
  tx: any,
  args: {
    tenantId: string
    userId: string
    orderId: string
    preferDepartment?: string | null
    lines: Array<{ id: string; productId: string; batchId: string | null; quantity: any }>
  },
): Promise<void> {
  const todayUtc = startOfTodayUtc()
  const preferDepartment = typeof args.preferDepartment === 'string' ? args.preferDepartment.trim().toUpperCase() : null

  // Reserve from balances across tenant (FEFO). If stock is insufficient, reserve partially.
  for (const line of args.lines) {
    let remaining = Math.max(0, toNumber(line.quantity))
    if (remaining <= 0) continue

    // Important: same balances can appear in multiple passes (sameDepartment + anyDepartment).
    // De-duplicate to avoid over-reserving using stale reservedQuantity values.
    const seenBalanceIds = new Set<string>()

    // If line specifies a batch, reserve only from that batch.
    const lists: any[][] = []

    if (line.batchId) {
      if (preferDepartment) {
        const sameDepartment = await tx.inventoryBalance.findMany({
          where: {
            tenantId: args.tenantId,
            productId: line.productId,
            batchId: line.batchId,
            quantity: { gt: 0 },
            location: { isActive: true, warehouse: { isActive: true, department: preferDepartment } },
            batch: { status: 'RELEASED', OR: [{ expiresAt: null }, { expiresAt: { gte: todayUtc } }] },
          },
          orderBy: [{ updatedAt: 'desc' }, { id: 'asc' }],
          select: { id: true, quantity: true, reservedQuantity: true },
        })
        lists.push(sameDepartment)
      }

      const anyCity = await tx.inventoryBalance.findMany({
        where: {
          tenantId: args.tenantId,
          productId: line.productId,
          batchId: line.batchId,
          quantity: { gt: 0 },
          location: { isActive: true, warehouse: { isActive: true } },
          batch: { status: 'RELEASED', OR: [{ expiresAt: null }, { expiresAt: { gte: todayUtc } }] },
        },
        orderBy: [{ updatedAt: 'desc' }, { id: 'asc' }],
        select: { id: true, quantity: true, reservedQuantity: true },
      })
      lists.push(anyCity)
    } else {
      const locBase = { isActive: true, warehouse: { isActive: true } }

      const sameDepartmentLoc = preferDepartment ? { isActive: true, warehouse: { isActive: true, department: preferDepartment } } : null

      if (sameDepartmentLoc) {
        const withExpirySame = await tx.inventoryBalance.findMany({
          where: {
            tenantId: args.tenantId,
            productId: line.productId,
            batchId: { not: null },
            quantity: { gt: 0 },
            location: sameDepartmentLoc,
            batch: { status: 'RELEASED', expiresAt: { not: null, gte: todayUtc } },
          },
          orderBy: [{ batch: { expiresAt: 'asc' } }, { updatedAt: 'desc' }, { id: 'asc' }],
          select: { id: true, quantity: true, reservedQuantity: true },
        })

        const withoutExpirySame = await tx.inventoryBalance.findMany({
          where: {
            tenantId: args.tenantId,
            productId: line.productId,
            batchId: { not: null },
            quantity: { gt: 0 },
            location: sameDepartmentLoc,
            batch: { status: 'RELEASED', expiresAt: null },
          },
          orderBy: [{ updatedAt: 'desc' }, { id: 'asc' }],
          select: { id: true, quantity: true, reservedQuantity: true },
        })

        const unbatchedSame = await tx.inventoryBalance.findMany({
          where: {
            tenantId: args.tenantId,
            productId: line.productId,
            batchId: null,
            quantity: { gt: 0 },
            location: sameDepartmentLoc,
          },
          orderBy: [{ updatedAt: 'desc' }, { id: 'asc' }],
          select: { id: true, quantity: true, reservedQuantity: true },
        })

        lists.push(withExpirySame, withoutExpirySame, unbatchedSame)
      }

      const withExpiryAny = await tx.inventoryBalance.findMany({
        where: {
          tenantId: args.tenantId,
          productId: line.productId,
          batchId: { not: null },
          quantity: { gt: 0 },
          location: locBase,
          batch: { status: 'RELEASED', expiresAt: { not: null, gte: todayUtc } },
        },
        orderBy: [{ batch: { expiresAt: 'asc' } }, { updatedAt: 'desc' }, { id: 'asc' }],
        select: { id: true, quantity: true, reservedQuantity: true },
      })

      const withoutExpiryAny = await tx.inventoryBalance.findMany({
        where: {
          tenantId: args.tenantId,
          productId: line.productId,
          batchId: { not: null },
          quantity: { gt: 0 },
          location: locBase,
          batch: { status: 'RELEASED', expiresAt: null },
        },
        orderBy: [{ updatedAt: 'desc' }, { id: 'asc' }],
        select: { id: true, quantity: true, reservedQuantity: true },
      })

      const unbatchedAny = await tx.inventoryBalance.findMany({
        where: {
          tenantId: args.tenantId,
          productId: line.productId,
          batchId: null,
          quantity: { gt: 0 },
          location: locBase,
        },
        orderBy: [{ updatedAt: 'desc' }, { id: 'asc' }],
        select: { id: true, quantity: true, reservedQuantity: true },
      })

      lists.push(withExpiryAny, withoutExpiryAny, unbatchedAny)
    }

    for (const balances of lists) {
      for (const b of balances) {
        if (remaining <= 0) break
        if (seenBalanceIds.has(b.id)) continue
        seenBalanceIds.add(b.id)
        const qty = toNumber(b.quantity)
        const reserved = toNumber(b.reservedQuantity)
        const available = Math.max(0, qty - reserved)
        if (available <= 0) continue

        const take = Math.min(available, remaining)
        remaining -= take

        await tx.inventoryBalance.update({
          where: { id: b.id },
          data: { reservedQuantity: { increment: take }, version: { increment: 1 }, createdBy: args.userId },
          select: { id: true },
        })

        await tx.salesOrderReservation.create({
          data: {
            tenantId: args.tenantId,
            salesOrderId: args.orderId,
            salesOrderLineId: line.id,
            inventoryBalanceId: b.id,
            quantity: decimalFromNumber(take),
            createdBy: args.userId,
          },
          select: { id: true },
        })
      }
      if (remaining <= 0) break
    }
  }
}

async function releaseReservationsForOrder(tx: any, args: { tenantId: string; orderId: string; userId: string }): Promise<void> {
  const reservations = await tx.salesOrderReservation.findMany({
    where: { tenantId: args.tenantId, salesOrderId: args.orderId },
    select: { id: true, inventoryBalanceId: true, quantity: true },
  })
  if (reservations.length === 0) return

  for (const r of reservations) {
    const q = toNumber(r.quantity)
    if (q > 0) {
      await tx.inventoryBalance.update({
        where: { id: r.inventoryBalanceId },
        data: { reservedQuantity: { decrement: q }, version: { increment: 1 }, createdBy: args.userId },
        select: { id: true },
      })
    }
  }

  await tx.salesOrderReservation.updateMany({
    where: { tenantId: args.tenantId, salesOrderId: args.orderId, releasedAt: null },
    data: { releasedAt: new Date() },
  })
}

export async function registerSalesOrderRoutes(app: FastifyInstance): Promise<void> {
  const db = prisma()
  const audit = new AuditService(db)

  // Deliveries (read-side): orders pending delivery / delivered.
  // Pending maps to DRAFT+CONFIRMED to support older orders created before we set CONFIRMED on quote processing.
  app.get(
    '/api/v1/sales/deliveries',
    {
      preHandler: [requireAuth(), requireModuleEnabled(db, 'SALES'), requirePermission(Permissions.SalesDeliveryRead)],
    },
    async (request, reply) => {
      const parsed = deliveriesQuerySchema.safeParse(request.query)
      if (!parsed.success) return reply.status(400).send({ message: 'Invalid query', issues: parsed.error.issues })

      const tenantId = request.auth!.tenantId

      if (branchDepartmentsOfMissing(request)) {
        return reply.status(409).send({ message: 'Seleccione su sucursal antes de continuar' })
      }
      const branchDepartments = branchDepartmentsOf(request)

      const statuses = parsed.data.status === 'DELIVERED' ? (['FULFILLED'] as const) : parsed.data.status === 'ALL' ? (['DRAFT', 'CONFIRMED', 'FULFILLED'] as const) : (['DRAFT', 'CONFIRMED'] as const)
      const departments = branchDepartments ?? (parsed.data.departments ? parsed.data.departments.split(',').map(c => c.toUpperCase().trim()).filter(c => c) : undefined)
      const departmentDeliveryFilters = departments?.map((dept) => ({ deliveryDepartment: { equals: dept, mode: 'insensitive' as const } }))
      const departmentCustomerFilters = departments?.map((dept) => ({ customer: { department: { equals: dept, mode: 'insensitive' as const } } }))

      const deptClause = departments
        ? {
            OR: [
              { OR: departmentDeliveryFilters ?? [] },
              { AND: [{ OR: [{ deliveryDepartment: null }, { deliveryDepartment: '' }] }, { OR: departmentCustomerFilters ?? [] }] },
            ],
          }
        : null

      const items = await db.salesOrder.findMany({
        where: {
          tenantId,
          status: { in: statuses as any },
          ...(parsed.data.q
            ? {
                AND: [
                  ...(deptClause ? [deptClause] : []),
                  {
                    OR: [
                      { customer: { name: { contains: parsed.data.q, mode: 'insensitive' } } },
                      { number: { contains: parsed.data.q, mode: 'insensitive' } },
                      { deliveryCity: { contains: parsed.data.q, mode: 'insensitive' } },
                      { deliveryDepartment: { contains: parsed.data.q, mode: 'insensitive' } },
                    ],
                  },
                ],
              }
            : deptClause
              ? { OR: deptClause.OR }
              : {}),
        },
        take: parsed.data.take,
        ...(parsed.data.cursor
          ? {
              skip: 1,
              cursor: { id: parsed.data.cursor },
            }
          : {}),
        orderBy: [{ deliveryDate: 'asc' }, { id: 'asc' }],
        select: {
          id: true,
          number: true,
          status: true,
          version: true,
          updatedAt: true,
          createdBy: true,
          sellerId: true,
          deliveryDate: true,
          deliveryCity: true, deliveryDepartment: true,
          deliveryZone: true,
          deliveryAddress: true,
          deliveryMapsUrl: true,
          customer: { select: { id: true, name: true } },
        },
      })

      const sellerIds = Array.from(new Set(items.map((o: any) => o.sellerId ?? o.createdBy).filter(Boolean))) as string[]
      const sellers = sellerIds.length
        ? await db.user.findMany({ where: { tenantId, id: { in: sellerIds } }, select: { id: true, fullName: true, email: true } })
        : []
      const sellerMap = new Map(sellers.map((u: any) => [u.id, (u.fullName ?? '').trim() || u.email] as const))

      const mapped = items.map((o: any) => ({
        id: o.id,
        number: o.number,
        status: o.status,
        version: o.version,
        updatedAt: o.updatedAt.toISOString(),
        customerId: o.customer.id,
        customerName: o.customer.name,
        sellerId: o.sellerId ?? null,
        processedBy: (o.sellerId ?? o.createdBy) ? sellerMap.get(o.sellerId ?? o.createdBy) ?? null : null,
        deliveryDate: o.deliveryDate ? o.deliveryDate.toISOString() : null,
        deliveryCity: o.deliveryCity,
        deliveryDepartment: o.deliveryDepartment,
        deliveryZone: o.deliveryZone,
        deliveryAddress: o.deliveryAddress,
        deliveryMapsUrl: o.deliveryMapsUrl,
      }))

      const nextCursor = items.length === parsed.data.take ? items[items.length - 1]!.id : null
      return reply.send({ items: mapped, nextCursor })
    },
  )

  app.get(
    '/api/v1/sales/quotes/next-number',
    {
      preHandler: [requireAuth(), requireModuleEnabled(db, 'SALES'), requirePermission(Permissions.SalesOrderWrite)],
    },
    async (request, reply) => {
      const tenantId = request.auth!.tenantId
      const year = currentYearUtc()

      const next = await db.$transaction((tx) => nextSequence(tx, { tenantId, year, key: 'COT' }))
      return reply.send({ number: next.number })
    },
  )

  app.post(
    '/api/v1/sales/orders',
    {
      preHandler: [requireAuth(), requireModuleEnabled(db, 'SALES'), requirePermission(Permissions.SalesOrderWrite)],
    },
    async (request, reply) => {
      const parsed = orderCreateSchema.safeParse(request.body)
      if (!parsed.success) return reply.status(400).send({ message: 'Invalid request', issues: parsed.error.issues })

      // New rule: orders must be created from an existing quote.
      // Use POST /api/v1/sales/quotes/:id/process
      return reply.status(400).send({ message: 'Orders must be created from a quote. Use /api/v1/sales/quotes/:id/process' })
    },
  )

  app.get(
    '/api/v1/sales/orders',
    {
      preHandler: [requireAuth(), requireModuleEnabled(db, 'SALES'), requirePermission(Permissions.SalesOrderRead)],
    },
    async (request, reply) => {
      const parsed = listQuerySchema.safeParse(request.query)
      if (!parsed.success) return reply.status(400).send({ message: 'Invalid query', issues: parsed.error.issues })

      const tenantId = request.auth!.tenantId

      if (branchDepartmentsOfMissing(request)) {
        return reply.status(409).send({ message: 'Seleccione su sucursal antes de continuar' })
      }
      const branchDepartments = branchDepartmentsOf(request)

      const where: any = { tenantId, ...(parsed.data.status ? { status: parsed.data.status } : {}) }
      if (parsed.data.customerId) {
        where.customerId = parsed.data.customerId
      }
      if (parsed.data.customerSearch) {
        where.OR = [
          { customer: { name: { contains: parsed.data.customerSearch, mode: 'insensitive' } } },
          { customer: { city: { contains: parsed.data.customerSearch, mode: 'insensitive' } } },
          { customer: { department: { contains: parsed.data.customerSearch, mode: 'insensitive' } } },
        ]
      }
      if (parsed.data.deliveryDepartment || parsed.data.deliveryCity) {
        const dep = (parsed.data.deliveryDepartment ?? (parsed.data.deliveryCity ? cityToDepartment(parsed.data.deliveryCity.trim()) : null))?.trim()
        if (dep) {
          where.OR = [
            { deliveryDepartment: { equals: dep, mode: 'insensitive' as const } },
            {
              AND: [
                { OR: [{ deliveryDepartment: null }, { deliveryDepartment: '' }] },
                { customer: { department: { equals: dep, mode: 'insensitive' as const } } },
              ],
            },
          ]
        }
      }
      if (parsed.data.productId) {
        where.lines = {
          some: {
            productId: parsed.data.productId,
          },
        }
      }
      if (parsed.data.from || parsed.data.to) {
        where.createdAt = {}
        if (parsed.data.from) where.createdAt.gte = parsed.data.from
        if (parsed.data.to) where.createdAt.lt = parsed.data.to
      }
      if (parsed.data.warehouseId || parsed.data.locationId) {
        const matchedNumbers = await db.$queryRaw<{ number: string }[]>`
          SELECT DISTINCT sm."referenceId" as "number"
          FROM "StockMovement" sm
          JOIN "Location" l ON l.id = sm."fromLocationId"
          WHERE sm."tenantId" = ${tenantId}
            AND sm."referenceType" = 'SALES_ORDER'
            AND (${parsed.data.warehouseId ?? null}::text IS NULL OR l."warehouseId" = ${parsed.data.warehouseId ?? null})
            AND (${parsed.data.locationId ?? null}::text IS NULL OR sm."fromLocationId" = ${parsed.data.locationId ?? null})
        `
        const numbers = matchedNumbers.map((r) => r.number)
        where.number = { in: numbers.length ? numbers : ['__NONE__'] }
      }
      if (branchDepartments) {
        where.AND = [
          ...(where.AND ?? []),
          {
            OR: [
              { deliveryDepartment: { in: branchDepartments, mode: 'insensitive' as const } },
              { AND: [{ OR: [{ deliveryDepartment: null }, { deliveryDepartment: '' }] }, { customer: { department: { in: branchDepartments, mode: 'insensitive' as const } } }] },
            ],
          },
        ]
      }

      const items = await db.salesOrder.findMany({
        where,
        take: parsed.data.take,
        ...(parsed.data.cursor
          ? {
              skip: 1,
              cursor: { id: parsed.data.cursor },
            }
          : {}),
        orderBy: { createdAt: 'desc' },
        select: {
          id: true,
          number: true,
          status: true,
          version: true,
          createdAt: true,
          updatedAt: true,
          createdBy: true,
          deliveredAt: true,
          paidAt: true,
          paidAmount: true,
          deliveryDate: true,
          deliveryCity: true, deliveryDepartment: true,
          deliveryZone: true,
          deliveryAddress: true,
          deliveryMapsUrl: true,
          customer: { select: { id: true, name: true } },
          quote: { select: { id: true, number: true } },
          lines: {
            select: {
              quantity: true,
              unitPrice: true,
              productId: true,
            },
          },
        },
      })

      const authorIds = Array.from(new Set(items.map((o: any) => o.createdBy).filter(Boolean))) as string[]
      const authors = authorIds.length
        ? await db.user.findMany({ where: { tenantId, id: { in: authorIds } }, select: { id: true, fullName: true, email: true } })
        : []
      const authorMap = new Map(authors.map((u: any) => [u.id, (u.fullName ?? '').trim() || u.email] as const))

      const mapped = items.map((o: any) => ({
        id: o.id,
        number: o.number,
        status: o.status,
        version: o.version,
        createdAt: o.createdAt.toISOString(),
        updatedAt: o.updatedAt.toISOString(),
        customerId: o.customer.id,
        customerName: o.customer.name,
        quoteId: o.quote?.id ?? null,
        quoteNumber: o.quote?.number ?? null,
        processedBy: o.createdBy ? authorMap.get(o.createdBy) ?? null : null,
        deliveredAt: o.deliveredAt ? o.deliveredAt.toISOString() : null,
        paidAt: o.paidAt ? o.paidAt.toISOString() : null,
        paidAmount: Number(o.paidAmount ?? 0),
        deliveryDate: o.deliveryDate ? o.deliveryDate.toISOString() : null,
        deliveryCity: o.deliveryCity,
        deliveryDepartment: o.deliveryDepartment,
        deliveryZone: o.deliveryZone,
        deliveryAddress: o.deliveryAddress,
        deliveryMapsUrl: o.deliveryMapsUrl,
        total: o.lines.reduce((sum: number, l: any) => sum + (toNumber(l.quantity) * toNumber(l.unitPrice)), 0),
        lineQuantity: parsed.data.productId
          ? o.lines.filter((l: any) => l.productId === parsed.data.productId).reduce((sum: number, l: any) => sum + toNumber(l.quantity), 0)
          : null,
        lineTotal: parsed.data.productId
          ? o.lines.filter((l: any) => l.productId === parsed.data.productId).reduce((sum: number, l: any) => sum + (toNumber(l.quantity) * toNumber(l.unitPrice)), 0)
          : null,
      }))

      const nextCursor = items.length === parsed.data.take ? items[items.length - 1]!.id : null
      return reply.send({ items: mapped, nextCursor })
    },
  )

  app.get(
    '/api/v1/sales/orders/:id',
    {
      preHandler: [requireAuth(), requireModuleEnabled(db, 'SALES'), requirePermission(Permissions.SalesOrderRead)],
    },
    async (request, reply) => {
      const id = (request.params as any).id as string
      const tenantId = request.auth!.tenantId

      if (branchDepartmentsOfMissing(request)) {
        return reply.status(409).send({ message: 'Seleccione su sucursal antes de continuar' })
      }
      const branchDepartments = branchDepartmentsOf(request)

      const order = await db.salesOrder.findFirst({
        where: {
          id,
          tenantId,
          ...(branchDepartments
            ? {
                OR: [
                  { deliveryDepartment: { in: branchDepartments, mode: 'insensitive' as const } },
                  { AND: [{ OR: [{ deliveryDepartment: null }, { deliveryDepartment: '' }] }, { customer: { department: { in: branchDepartments, mode: 'insensitive' as const } } }] },
                ],
              }
            : {}),
        },
        select: {
          id: true,
          number: true,
          customerId: true,
          quoteId: true,
          status: true,
          note: true,
          version: true,
          createdAt: true,
          updatedAt: true,
          createdBy: true,
          sellerId: true,
          deliveredAt: true,
          paidAt: true,
          paidAmount: true,
          paymentReceiptType: true,
          paymentReceiptRef: true,
          paymentReceiptPhotoUrl: true,
          paymentReceiptPhotoKey: true,
          deliveryDate: true,
          deliveryCity: true, deliveryDepartment: true,
          deliveryZone: true,
          deliveryAddress: true,
          deliveryMapsUrl: true,
          customer: { select: { id: true, name: true, nit: true } },
          quote: { select: { id: true, number: true } },
          lines: {
            select: {
              id: true,
              productId: true,
              batchId: true,
              quantity: true,
              presentationId: true,
              presentationQuantity: true,
              unitPrice: true,
              product: { select: { sku: true, name: true, genericName: true, baseUnitAbbreviation: true } },
              presentation: { select: { id: true, name: true, unitsPerPresentation: true } },
            },
          },
        },
      })

      if (!order) return reply.status(404).send({ message: 'Not found' })

      const sellerUserId = (order as any).sellerId ?? order.createdBy ?? null
      const processedBy = await (async () => {
        if (!sellerUserId) return null
        const u = await db.user.findFirst({ where: { id: sellerUserId, tenantId }, select: { fullName: true, email: true } })
        if (!u) return null
        return (u.fullName ?? '').trim() || u.email
      })()

      return reply.send({
        ...order,
        sellerId: (order as any).sellerId ?? null,
        processedBy,
        lines: order.lines.map((l: any) => ({
          id: l.id,
          productId: l.productId,
          batchId: l.batchId ?? null,
          quantity: l.quantity,
          presentationId: l.presentationId ?? null,
          presentationName: l.presentation?.name ?? null,
          unitsPerPresentation: l.presentation?.unitsPerPresentation ? Number(l.presentation.unitsPerPresentation) : null,
          presentationQuantity: l.presentationQuantity !== null && l.presentationQuantity !== undefined ? Number(l.presentationQuantity) : null,
          unitPrice: l.unitPrice,
          product: l.product,
          baseUnitAbbreviation: (l.product as any).baseUnitAbbreviation ?? 'u',
        })),
        createdAt: order.createdAt.toISOString(),
        updatedAt: order.updatedAt.toISOString(),
        deliveredAt: order.deliveredAt ? order.deliveredAt.toISOString() : null,
        paidAt: order.paidAt ? order.paidAt.toISOString() : null,
        paidAmount: Number(order.paidAmount ?? 0),
        paymentReceiptType: order.paymentReceiptType ?? null,
        paymentReceiptRef: order.paymentReceiptRef ?? null,
        paymentReceiptPhotoUrl: order.paymentReceiptPhotoUrl ?? null,
        paymentReceiptPhotoKey: order.paymentReceiptPhotoKey ?? null,
        deliveryDate: order.deliveryDate ? order.deliveryDate.toISOString() : null,
      })
    },
  )

  app.get(
    '/api/v1/sales/orders/:id/payments',
    {
      preHandler: [requireAuth(), requireModuleEnabled(db, 'SALES'), requirePermission(Permissions.SalesOrderRead)],
    },
    async (request, reply) => {
      const id = (request.params as any).id as string
      const tenantId = request.auth!.tenantId

      if (branchDepartmentsOfMissing(request)) {
        return reply.status(409).send({ message: 'Seleccione su sucursal antes de continuar' })
      }
      const branchDepartments = branchDepartmentsOf(request)

      const order = await db.salesOrder.findFirst({
        where: {
          id,
          tenantId,
          ...(branchDepartments
            ? {
                OR: [
                  { deliveryDepartment: { in: branchDepartments, mode: 'insensitive' as const } },
                  { AND: [{ OR: [{ deliveryDepartment: null }, { deliveryDepartment: '' }] }, { customer: { department: { in: branchDepartments, mode: 'insensitive' } } }] },
                ],
              }
            : {}),
        },
        select: { id: true },
      })
      if (!order) return reply.status(404).send({ message: 'Not found' })

      const payments = await db.salesOrderPayment.findMany({
        where: { tenantId, salesOrderId: order.id },
        orderBy: { createdAt: 'asc' },
        select: {
          id: true,
          amount: true,
          paymentMode: true,
          paymentReceiptType: true,
          paymentReceiptRef: true,
          paymentReceiptPhotoUrl: true,
          paymentReceiptPhotoKey: true,
          createdAt: true,
          paidBy: { select: { id: true, fullName: true, email: true } },
        },
      })

      const items = payments.map((p) => ({
        id: p.id,
        amount: Number(p.amount),
        paymentMode: p.paymentMode,
        paymentReceiptType: p.paymentReceiptType,
        paymentReceiptRef: p.paymentReceiptRef,
        paymentReceiptPhotoUrl: p.paymentReceiptPhotoUrl,
        paymentReceiptPhotoKey: p.paymentReceiptPhotoKey,
        createdAt: p.createdAt.toISOString(),
        paidById: p.paidBy?.id ?? null,
        paidByName: p.paidBy ? ((p.paidBy.fullName ?? '').trim() || p.paidBy.email) : null,
      }))

      return reply.send({ items })
    },
  )

  const updatePaymentReceiptSchema = z.object({
    paymentReceiptType: z.enum(['CASH', 'TRANSFER_QR', 'CHECK']).nullable().optional(),
    paymentReceiptRef: z.string().trim().max(120).nullable().optional(),
    paymentReceiptPhotoUrl: z.string().trim().max(2000).nullable().optional(),
    paymentReceiptPhotoKey: z.string().trim().max(500).nullable().optional(),
  })

  app.patch(
    '/api/v1/sales/orders/:id/payments/:paymentId/receipt',
    {
      preHandler: [requireAuth(), requireModuleEnabled(db, 'SALES'), requirePermission(Permissions.SalesOrderWrite)],
    },
    async (request, reply) => {
      const orderId = (request.params as any).id as string
      const paymentId = (request.params as any).paymentId as string
      const parsed = updatePaymentReceiptSchema.safeParse(request.body)
      if (!parsed.success) return reply.status(400).send({ message: 'Invalid request', issues: parsed.error.issues })

      const tenantId = request.auth!.tenantId
      const userId = request.auth!.userId

      if (branchDepartmentsOfMissing(request)) {
        return reply.status(409).send({ message: 'Seleccione su sucursal antes de continuar' })
      }
      const branchDepartments = branchDepartmentsOf(request)

      const order = await db.salesOrder.findFirst({
        where: {
          id: orderId,
          tenantId,
          ...(branchDepartments
            ? {
                OR: [
                  { deliveryDepartment: { in: branchDepartments, mode: 'insensitive' as const } },
                  { AND: [{ OR: [{ deliveryDepartment: null }, { deliveryDepartment: '' }] }, { customer: { department: { in: branchDepartments, mode: 'insensitive' } } }] },
                ],
              }
            : {}),
        },
        select: { id: true },
      })
      if (!order) return reply.status(404).send({ message: 'Not found' })

      const payment = await db.salesOrderPayment.findFirst({
        where: { id: paymentId, tenantId, salesOrderId: orderId },
        select: { id: true, paidById: true, paymentReceiptType: true, paymentReceiptRef: true, paymentReceiptPhotoUrl: true, paymentReceiptPhotoKey: true },
      })
      if (!payment) return reply.status(404).send({ message: 'Not found' })
      if (payment.paidById !== userId) {
        return reply.status(403).send({ message: 'Solo el usuario que registró el pago puede cambiar el comprobante' })
      }

      const body = parsed.data
      const nextPhotoUrl = body.paymentReceiptPhotoUrl !== undefined ? (body.paymentReceiptPhotoUrl || null) : payment.paymentReceiptPhotoUrl
      const nextPhotoKey = body.paymentReceiptPhotoKey !== undefined ? (body.paymentReceiptPhotoKey || null) : payment.paymentReceiptPhotoKey
      if ((nextPhotoUrl && !nextPhotoKey) || (!nextPhotoUrl && nextPhotoKey)) {
        return reply.status(400).send({ message: 'photoUrl and photoKey must be provided together' })
      }

      const updated = await db.salesOrderPayment.update({
        where: { id: paymentId },
        data: {
          ...(body.paymentReceiptType !== undefined ? { paymentReceiptType: body.paymentReceiptType } : {}),
          ...(body.paymentReceiptRef !== undefined ? { paymentReceiptRef: body.paymentReceiptRef || null } : {}),
          ...(body.paymentReceiptPhotoUrl !== undefined ? { paymentReceiptPhotoUrl: body.paymentReceiptPhotoUrl || null } : {}),
          ...(body.paymentReceiptPhotoKey !== undefined ? { paymentReceiptPhotoKey: body.paymentReceiptPhotoKey || null } : {}),
        },
        select: {
          id: true,
          amount: true,
          paymentMode: true,
          paymentReceiptType: true,
          paymentReceiptRef: true,
          paymentReceiptPhotoUrl: true,
          paymentReceiptPhotoKey: true,
          createdAt: true,
          paidBy: { select: { id: true, fullName: true, email: true } },
        },
      })

      await audit.append({
        tenantId,
        actorUserId: userId,
        action: 'sales.order.payment.receipt.update',
        entityType: 'SalesOrderPayment',
        entityId: paymentId,
        before: payment,
        after: updated,
        metadata: { orderId },
      })

      return reply.send({
        id: updated.id,
        amount: Number(updated.amount),
        paymentMode: updated.paymentMode,
        paymentReceiptType: updated.paymentReceiptType,
        paymentReceiptRef: updated.paymentReceiptRef,
        paymentReceiptPhotoUrl: updated.paymentReceiptPhotoUrl,
        paymentReceiptPhotoKey: updated.paymentReceiptPhotoKey,
        createdAt: updated.createdAt.toISOString(),
        paidById: updated.paidBy?.id ?? null,
        paidByName: updated.paidBy ? ((updated.paidBy.fullName ?? '').trim() || updated.paidBy.email) : null,
      })
    },
  )

  // Cancel/Annul: mark order as CANCELLED (only if not delivered nor paid), release reservations,
  // and reopen the originating quote by setting it back to CREATED.
  app.post(
    '/api/v1/sales/orders/:id/cancel',
    {
      preHandler: [
        requireAuth(),
        requireModuleEnabled(db, 'SALES'),
        requireModuleEnabled(db, 'WAREHOUSE'),
        requirePermission(Permissions.SalesOrderWrite),
        requirePermission(Permissions.StockMove),
      ],
    },
    async (request, reply) => {
      const id = (request.params as any).id as string
      const parsed = orderCancelSchema.safeParse(request.body)
      if (!parsed.success) return reply.status(400).send({ message: 'Invalid request', issues: parsed.error.issues })

      const tenantId = request.auth!.tenantId
      const userId = request.auth!.userId

      if (branchDepartmentsOfMissing(request)) {
        return reply.status(409).send({ message: 'Seleccione su sucursal antes de continuar' })
      }
      const branchDepartments = branchDepartmentsOf(request)

      const result = await db.$transaction(async (tx) => {
        const order = await tx.salesOrder.findFirst({
          where: {
            id,
            tenantId,
            ...(branchDepartments
              ? {
                  OR: [
                    { deliveryDepartment: { in: branchDepartments, mode: 'insensitive' as const } },
                    { AND: [{ OR: [{ deliveryDepartment: null }, { deliveryDepartment: '' }] }, { customer: { department: { in: branchDepartments, mode: 'insensitive' as const } } }] },
                  ],
                }
              : {}),
          },
          select: { id: true, number: true, status: true, version: true, quoteId: true, deliveredAt: true, paidAt: true, paidAmount: true, note: true },
        })

        if (!order) {
          const err = new Error('Not found') as Error & { statusCode?: number }
          err.statusCode = 404
          throw err
        }
        if (order.version !== parsed.data.version) {
          const err = new Error('Version conflict') as Error & { statusCode?: number }
          err.statusCode = 409
          throw err
        }
        if (order.status === 'CANCELLED') {
          const err = new Error('Order already cancelled') as Error & { statusCode?: number }
          err.statusCode = 409
          throw err
        }
        if (order.status === 'FULFILLED' || order.deliveredAt) {
          const err = new Error('Delivered orders cannot be cancelled') as Error & { statusCode?: number }
          err.statusCode = 409
          throw err
        }

        const paidAmount = toNumber(order.paidAmount)
        if (order.paidAt || paidAmount > 0) {
          const err = new Error('Paid orders cannot be cancelled') as Error & { statusCode?: number }
          err.statusCode = 409
          throw err
        }

        await releaseReservationsForOrder(tx, { tenantId, orderId: order.id, userId })

        const existingNote = (order.note ?? '').trim()
        const reason = (parsed.data.note ?? '').trim()
        const nextNote = (() => {
          const tag = reason ? `ANULADA: ${reason}` : 'ANULADA'
          return existingNote ? `${existingNote}\n${tag}` : tag
        })()

        const updatedOrder = await tx.salesOrder.update({
          where: { id: order.id },
          data: {
            status: 'CANCELLED',
            // Unlink quoteId so the quote can be processed again into a new order.
            quoteId: null,
            note: nextNote,
            version: { increment: 1 },
          },
          select: { id: true, number: true, status: true, version: true, updatedAt: true },
        })

        const reopenedQuote = order.quoteId
          ? await tx.quote.update({
              where: { id: order.quoteId },
              data: { status: 'CREATED', processedAt: null, version: { increment: 1 } },
              select: { id: true, number: true, status: true, updatedAt: true },
            })
          : null

        return { before: order, updatedOrder, reopenedQuote }
      })

      await audit.append({
        tenantId,
        actorUserId: userId,
        action: 'sales.order.cancel',
        entityType: 'SalesOrder',
        entityId: id,
        before: result.before,
        after: { order: result.updatedOrder, quote: result.reopenedQuote },
      })

      const room = `tenant:${tenantId}`
      app.io?.to(room).emit('sales.order.cancelled', result.updatedOrder)
      if (result.reopenedQuote) {
        app.io?.to(room).emit('sales.quote.reopened', result.reopenedQuote)
      }

      return reply.send({ order: result.updatedOrder, quote: result.reopenedQuote })
    },
  )

  // Read-side: reservations/picking detail for an order.
  app.get(
    '/api/v1/sales/orders/:id/reservations',
    {
      preHandler: [
        requireAuth(),
        requireModuleEnabled(db, 'SALES'),
        requireModuleEnabled(db, 'WAREHOUSE'),
        requirePermission(Permissions.SalesOrderRead),
        requirePermission(Permissions.StockRead),
      ],
    },
    async (request, reply) => {
      const id = (request.params as any).id as string
      const tenantId = request.auth!.tenantId

      if (branchDepartmentsOfMissing(request)) {
        return reply.status(409).send({ message: 'Seleccione su sucursal antes de continuar' })
      }
      const branchDepartments = branchDepartmentsOf(request)

      const order = await db.salesOrder.findFirst({
        where: {
          id,
          tenantId,
          ...(branchDepartments
            ? {
                OR: [
                  { deliveryDepartment: { in: branchDepartments, mode: 'insensitive' as const } },
                  { AND: [{ OR: [{ deliveryDepartment: null }, { deliveryDepartment: '' }] }, { customer: { department: { in: branchDepartments, mode: 'insensitive' as const } } }] },
                ],
              }
            : {}),
        },
        select: { id: true, number: true, createdAt: true, deliveredAt: true, status: true },
      })
      if (!order) return reply.status(404).send({ message: 'Not found' })

      try {
        // Check if order is fulfilled
        const isFulfilled = order.status === 'FULFILLED'

        const reservations = await db.salesOrderReservation.findMany({
          where: {
            tenantId,
            salesOrderId: order.id,
            ...(isFulfilled ? {} : { releasedAt: null }),
          },
          orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
          select: {
            id: true,
            inventoryBalanceId: true,
            quantity: true,
            createdAt: true,
            releasedAt: true,
            line: {
              select: {
                presentationId: true,
                presentationQuantity: true,
                presentation: { select: { name: true, unitsPerPresentation: true } }
              }
            }
          },
        })

        if (reservations.length > 0) {
          // Show reservations
          const balanceIds = reservations.map(r => r.inventoryBalanceId)
          const balances = balanceIds.length > 0 ? await db.inventoryBalance.findMany({
            where: { id: { in: balanceIds } },
            select: {
              id: true,
              productId: true,
              batchId: true,
              locationId: true,
              product: { 
                select: { 
                  sku: true, 
                  name: true, 
                  genericName: true,
                  baseUnitAbbreviation: true,
                  presentations: { 
                    select: { name: true, unitsPerPresentation: true }, 
                    where: { isActive: true, isDefault: true }, 
                    take: 1 
                  }
                } 
              },
              batch: { select: { batchNumber: true, expiresAt: true } },
              location: { select: { code: true, warehouse: { select: { id: true, code: true, name: true } } } },
            },
          }) : []

          const balanceMap = new Map(balances.map(b => [b.id, b]))

          return reply.send({
            items: reservations.map((r) => {
              const balance = balanceMap.get(r.inventoryBalanceId)
              const presentation = r.line?.presentation
              return {
                id: r.id,
                inventoryBalanceId: r.inventoryBalanceId,
                quantity: Number(r.quantity ?? 0),
                createdAt: r.createdAt.toISOString(),
                releasedAt: r.releasedAt ? r.releasedAt.toISOString() : null,
                productId: balance?.productId ?? null,
                productSku: balance?.product?.sku ?? null,
                productName: balance?.product?.name ?? null,
                genericName: balance?.product?.genericName ?? null,
                baseUnitAbbreviation: balance?.product?.baseUnitAbbreviation ?? 'u',
                batchId: balance?.batchId ?? null,
                batchNumber: balance?.batch?.batchNumber ?? null,
                expiresAt: balance?.batch?.expiresAt ? balance.batch.expiresAt.toISOString() : null,
                locationId: balance?.locationId ?? null,
                locationCode: balance?.location?.code ?? null,
                warehouseId: balance?.location?.warehouse?.id ?? null,
                warehouseCode: balance?.location?.warehouse?.code ?? null,
                warehouseName: balance?.location?.warehouse?.name ?? null,
                presentationName: presentation?.name ?? null,
                unitsPerPresentation: presentation ? Number(presentation.unitsPerPresentation) : null,
                presentationQuantity: r.line?.presentationQuantity ? Number(r.line.presentationQuantity) : null,
              }
            }),
          })
        } else {
          // No reservations found.
          // If the order is already delivered, rebuild the picking view from stock movements (source of truth).
          if (isFulfilled) {
            const movements = await db.stockMovement.findMany({
              where: {
                tenantId,
                type: 'OUT',
                referenceType: 'SALES_ORDER',
                referenceId: order.number,
              },
              orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
              select: {
                id: true,
                productId: true,
                batchId: true,
                fromLocationId: true,
                quantity: true,
                createdAt: true,
                product: { 
                  select: { 
                    sku: true, 
                    name: true, 
                    genericName: true,
                    baseUnitAbbreviation: true,
                    presentations: { 
                      select: { name: true, unitsPerPresentation: true }, 
                      where: { isActive: true, isDefault: true }, 
                      take: 1 
                    }
                  } 
                },
                batch: { select: { batchNumber: true, expiresAt: true } },
              },
            })

            const locationIds = [...new Set(movements.map((m) => m.fromLocationId).filter((v): v is string => !!v))]
            const locations = locationIds.length
              ? await db.location.findMany({
                  where: { tenantId, id: { in: locationIds } },
                  select: { id: true, code: true, warehouse: { select: { id: true, code: true, name: true } } },
                })
              : []
            const locationMap = new Map(locations.map((l) => [l.id, l]))

            return reply.send({
              items: movements.map((m) => {
                const loc = m.fromLocationId ? locationMap.get(m.fromLocationId) : undefined
                const presentation = m.product?.presentations?.[0]
                return {
                  id: m.id,
                  inventoryBalanceId: null,
                  quantity: Number(m.quantity ?? 0),
                  createdAt: m.createdAt.toISOString(),
                  releasedAt: order.deliveredAt ? order.deliveredAt.toISOString() : null,
                  productId: m.productId,
                  productSku: m.product?.sku ?? null,
                  productName: m.product?.name ?? null,
                  genericName: m.product?.genericName ?? null,
                  baseUnitAbbreviation: m.product?.baseUnitAbbreviation ?? 'u',
                  batchId: m.batchId ?? null,
                  batchNumber: m.batch?.batchNumber ?? null,
                  expiresAt: m.batch?.expiresAt ? m.batch.expiresAt.toISOString() : null,
                  locationId: m.fromLocationId ?? null,
                  locationCode: loc?.code ?? null,
                  warehouseId: loc?.warehouse?.id ?? null,
                  warehouseCode: loc?.warehouse?.code ?? null,
                  warehouseName: loc?.warehouse?.name ?? null,
                  presentationName: presentation?.name ?? null,
                  unitsPerPresentation: presentation ? Number(presentation.unitsPerPresentation) : null,
                }
              }),
            })
          }

          // Not delivered and no reservations: show order lines as a fallback summary.
          const lines = await db.salesOrderLine.findMany({
            where: { tenantId, salesOrderId: order.id },
            select: {
              id: true,
              productId: true,
              quantity: true,
              product: { 
                select: { 
                  sku: true, 
                  name: true, 
                  genericName: true,
                  baseUnitAbbreviation: true,
                  presentations: { 
                    select: { name: true, unitsPerPresentation: true }, 
                    where: { isActive: true, isDefault: true }, 
                    take: 1 
                  }
                } 
              },
            },
          })

          return reply.send({
            items: lines.map((line) => {
              const presentation = line.product?.presentations?.[0]
              return {
                id: line.id,
                inventoryBalanceId: null,
                quantity: Number(line.quantity ?? 0),
                createdAt: order.createdAt.toISOString(),
                releasedAt: null,
                productId: line.productId,
                productSku: line.product?.sku ?? null,
                productName: line.product?.name ?? null,
                genericName: line.product?.genericName ?? null,
                baseUnitAbbreviation: line.product?.baseUnitAbbreviation ?? 'u',
                batchId: null,
                batchNumber: null,
                expiresAt: null,
                locationId: null,
                locationCode: null,
                warehouseId: null,
                warehouseCode: null,
                warehouseName: null,
                presentationName: presentation?.name ?? null,
                unitsPerPresentation: presentation ? Number(presentation.unitsPerPresentation) : null,
              }
            }),
          })
        }
      } catch (error) {
        console.error('Error fetching reservations for order', order.id, ':', (error as any).message, (error as any).stack)
        return reply.status(500).send({ message: 'Error interno del servidor al cargar reservas' })
       }
     },
   )

  app.post(
    '/api/v1/sales/orders/:id/deliver-with-returns',
    {
      preHandler: [
        requireAuth(),
        requireModuleEnabled(db, 'SALES'),
        requireModuleEnabled(db, 'WAREHOUSE'),
        requirePermission(Permissions.SalesDeliveryWrite),
        requirePermission(Permissions.StockDeliver),
      ],
    },
    async (request, reply) => {
      const id = (request.params as any).id as string
      const parsed = orderDeliverWithReturnsSchema.safeParse(request.body)
      if (!parsed.success) return reply.status(400).send({ message: 'Invalid request', issues: parsed.error.issues })

      const tenantId = request.auth!.tenantId
      const userId = request.auth!.userId

      if (branchDepartmentsOfMissing(request)) {
        return reply.status(409).send({ message: 'Seleccione su sucursal antes de continuar' })
      }
      const branchDepartments = branchDepartmentsOf(request)

      try {
        const deliveredAt = new Date()
        const result = await db.$transaction(async (tx) => {
          const order = await tx.salesOrder.findFirst({
            where: {
              id,
              tenantId,
              ...(branchDepartments
                ? {
                    OR: [
                        { deliveryDepartment: { in: branchDepartments, mode: 'insensitive' as const } },
                        { AND: [{ OR: [{ deliveryDepartment: null }, { deliveryDepartment: '' }] }, { customer: { department: { in: branchDepartments, mode: 'insensitive' as const } } }] },
                    ],
                  }
                : {}),
            },
            select: { id: true, number: true, status: true, version: true, paymentMode: true, deliveryCity: true },
          })
          if (!order) {
            const err = new Error('Not found') as Error & { statusCode?: number }
            err.statusCode = 404
            throw err
          }
          if (order.version !== parsed.data.version) {
            const err = new Error('Version conflict') as Error & { statusCode?: number }
            err.statusCode = 409
            throw err
          }
          if (order.status === 'FULFILLED') {
            const err = new Error('Order already delivered') as Error & { statusCode?: number }
            err.statusCode = 409
            throw err
          }
          if (order.status === 'CANCELLED') {
            const err = new Error('Cancelled orders cannot be delivered') as Error & { statusCode?: number }
            err.statusCode = 409
            throw err
          }

          const returnItems = parsed.data.returns ?? []

          const reservations = await tx.salesOrderReservation.findMany({
            where: { tenantId, salesOrderId: order.id },
            select: { id: true, inventoryBalanceId: true, quantity: true, salesOrderLineId: true },
          })

          const qtyByBalanceId = new Map<string, number>()
          for (const r of reservations) {
            const q = toNumber(r.quantity)
            if (q <= 0) continue
            qtyByBalanceId.set(r.inventoryBalanceId, (qtyByBalanceId.get(r.inventoryBalanceId) ?? 0) + q)
          }

          const balanceIds = Array.from(qtyByBalanceId.keys())
          const locked: LockedBalanceForDeliveryRow[] = []
          for (const bid of balanceIds) {
            const rows = await tx.$queryRaw<LockedBalanceForDeliveryRow[]>`
              SELECT "id", "quantity", "reservedQuantity", "locationId", "productId", "batchId"
              FROM "InventoryBalance"
              WHERE "tenantId" = ${tenantId} AND "id" = ${bid}
              FOR UPDATE
            `
            if (rows[0]) locked.push(rows[0])
          }

          const lockedById = new Map(locked.map((r) => [r.id, r]))

          let deliveryNote = parsed.data.note ?? null

          const changedBalances: any[] = []
          const createdMovements: any[] = []
          const year = currentYearUtc()

          if (reservations.length > 0) {
            for (const [balanceId, q] of qtyByBalanceId.entries()) {
              const b = lockedById.get(balanceId)
              if (!b) {
                const err = new Error('Inventory balance not found') as Error & { statusCode?: number }
                err.statusCode = 404
                throw err
              }

              const curQty = toNumber(b.quantity)
              const curRes = toNumber(b.reservedQuantity)
              const nextQty = curQty - q
              const nextRes = curRes - q
              if (nextQty < 0) {
                const err = new Error('Insufficient stock') as Error & { statusCode?: number }
                err.statusCode = 409
                throw err
              }
              if (nextRes < 0) {
                const err = new Error('Reserved quantity inconsistency') as Error & { statusCode?: number }
                err.statusCode = 409
                throw err
              }

              const updatedBalance = await tx.inventoryBalance.update({
                where: { id: balanceId },
                data: {
                  quantity: decimalFromNumber(nextQty),
                  reservedQuantity: decimalFromNumber(nextRes),
                  version: { increment: 1 },
                  createdBy: userId,
                },
                select: {
                  id: true,
                  locationId: true,
                  productId: true,
                  batchId: true,
                  quantity: true,
                  reservedQuantity: true,
                  version: true,
                  updatedAt: true,
                },
              })
              changedBalances.push(updatedBalance)

              const seq = await nextSequence(tx, { tenantId, year, key: 'MS' })
              const movement = await tx.stockMovement.create({
                data: {
                  tenantId,
                  number: seq.number,
                  numberYear: year,
                  type: 'OUT',
                  productId: b.productId,
                  batchId: b.batchId,
                  fromLocationId: b.locationId,
                  toLocationId: null,
                  quantity: decimalFromNumber(q),
                  referenceType: 'SALES_ORDER',
                  referenceId: order.number,
                  note: deliveryNote,
                  createdBy: userId,
                },
                select: {
                  id: true,
                  number: true,
                  numberYear: true,
                  type: true,
                  productId: true,
                  batchId: true,
                  fromLocationId: true,
                  toLocationId: true,
                  quantity: true,
                  createdAt: true,
                  referenceType: true,
                  referenceId: true,
                },
              })
              createdMovements.push(movement)
            }

            await tx.salesOrderReservation.updateMany({
              where: { tenantId, salesOrderId: order.id, releasedAt: null },
              data: { releasedAt: deliveredAt },
            })
          } else {
            // No reservations - fall back to classic fulfillment using fromLocationId
            if (!parsed.data.fromLocationId) {
              const err = new Error('Order has no reservations; provide fromLocationId or use /fulfill') as Error & { statusCode?: number }
              err.statusCode = 409
              throw err
            }
            const fulfillResult = await fulfillOrderInTx(tx, {
              tenantId,
              orderId: order.id,
              userId,
              version: parsed.data.version,
              fromLocationId: parsed.data.fromLocationId,
              deliveredAt,
              ...(deliveryNote ? { note: deliveryNote } : {}),
            })
            changedBalances.push(...(fulfillResult.changedBalances ?? []))
            createdMovements.push(...(fulfillResult.createdMovements ?? []))
          }

          // Process returns: create IN movements restocking origin batch/location
          for (const ret of returnItems) {
            const seq = await nextSequence(tx, { tenantId, year, key: 'MS' })
            const returnMovement = await tx.stockMovement.create({
              data: {
                tenantId,
                number: seq.number,
                numberYear: year,
                type: 'IN',
                productId: ret.productId,
                batchId: ret.batchId ?? null,
                quantity: decimalFromNumber(ret.quantity),
                referenceType: 'SALES_ORDER_RETURN',
                referenceId: order.number,
                note: `Devolución OV ${order.number}: ${ret.reason ?? ret.note ?? ''}`,
                createdBy: userId,
              },
              select: {
                id: true,
                number: true,
                numberYear: true,
                type: true,
                productId: true,
                batchId: true,
                fromLocationId: true,
                toLocationId: true,
                quantity: true,
                createdAt: true,
                referenceType: true,
                referenceId: true,
              },
            })
            createdMovements.push(returnMovement)

            // Restore inventory balance at origin location/batch
            const balanceWhere: any = { tenantId, productId: ret.productId, location: {}, batchId: ret.batchId ?? undefined }
            if (ret.batchId) {
              balanceWhere.batchId = ret.batchId
            }

            // Find origin location from the delivered OUT movements for this order
            const originMovement = await tx.stockMovement.findFirst({
              where: {
                tenantId,
                type: 'OUT',
                referenceType: 'SALES_ORDER',
                referenceId: order.number,
                productId: ret.productId,
                batchId: ret.batchId ?? null,
              },
      orderBy: { createdAt: 'asc' },
              select: { fromLocationId: true, productId: true, batchId: true },
            })

            if (originMovement?.fromLocationId) {
              let balance = await tx.inventoryBalance.findFirst({
                where: {
                  tenantId,
                  productId: ret.productId,
                  batchId: ret.batchId ?? null,
                  locationId: originMovement.fromLocationId,
                },
              })
              if (balance) {
                await tx.inventoryBalance.update({
                  where: { id: balance.id },
                  data: {
                    quantity: decimalFromNumber(toNumber(balance.quantity) + ret.quantity),
                    version: { increment: 1 },
                  },
                })
              } else {
                await tx.inventoryBalance.create({
                  data: {
                    tenantId,
                    productId: ret.productId,
                    batchId: ret.batchId ?? null,
                    locationId: originMovement.fromLocationId,
                    quantity: decimalFromNumber(ret.quantity),
                  },
                })
              }
            }
          }

          await tx.salesOrder.update({
            where: { id: order.id },
            data: { status: 'FULFILLED', deliveredAt, version: { increment: 1 } },
            select: { id: true, number: true, status: true, version: true, paymentMode: true, deliveredAt: true, updatedAt: true, deliveryCity: true },
          })

          return { order, createdMovements, changedBalances, returnCount: returnItems.length }
        })

        await audit.append({
          tenantId,
          actorUserId: userId,
          action: 'sales.order.deliver-with-returns',
          entityType: 'SalesOrder',
          entityId: id,
          after: {
            orderId: id,
            returnCount: result.returnCount,
            movementCount: result.createdMovements.length,
          },
        })

        const room = `tenant:${tenantId}`
        for (const m of result.createdMovements) app.io?.to(room).emit('stock.movement.created', m)
        for (const b of result.changedBalances) app.io?.to(room).emit('stock.balance.changed', b)

        return reply.send({ order: { id: id, status: 'FULFILLED', deliveredAt: deliveredAt.toISOString(), version: result.order.version + (result.returnCount > 0 ? 0 : 0) }, returnCount: result.returnCount })
      } catch (e: any) {
        if (e?.code === 'BATCH_EXPIRED') {
          return reply.status(409).send({ message: 'Batch expired' })
        }
        if (e.statusCode) return reply.status(e.statusCode).send({ message: e.message })
        throw e
      }
    },
  )

  app.post(
    '/api/v1/sales/orders/:id/return',
    {
      preHandler: [
        requireAuth(),
        requireModuleEnabled(db, 'SALES'),
        requireModuleEnabled(db, 'WAREHOUSE'),
        requirePermission(Permissions.SalesDeliveryWrite),
        requirePermission(Permissions.StockMove),
      ],
    },
    async (request, reply) => {
      const id = (request.params as any).id as string
      const parsed = z.object({
        version: z.number().int().positive(),
        items: z.array(
          z.object({
            lineId: z.string().uuid().optional(),
            productId: z.string().uuid(),
            batchId: z.string().uuid().nullable().optional(),
            quantity: z.coerce.number().int().positive(),
            reason: z.string().trim().max(500).optional(),
            note: z.string().trim().max(500).optional(),
            locationId: z.string().uuid(),
          }),
        ).min(1),
      }).safeParse(request.body)
      if (!parsed.success) return reply.status(400).send({ message: 'Invalid request', issues: parsed.error.issues })

      const tenantId = request.auth!.tenantId
      const userId = request.auth!.userId

      if (branchDepartmentsOfMissing(request)) {
        return reply.status(409).send({ message: 'Seleccione su sucursal antes de continuar' })
      }

      try {
        const result = await db.$transaction(async (tx) => {
          const order = await tx.salesOrder.findFirst({
            where: { id, tenantId },
            select: { id: true, number: true, version: true, status: true },
          })
          if (!order) {
            const err = new Error('Order not found') as Error & { statusCode?: number }
            err.statusCode = 404
            throw err
          }
          if (order.version !== parsed.data.version) {
            const err = new Error('Version conflict') as Error & { statusCode?: number }
            err.statusCode = 409
            throw err
          }

          const year = currentYearUtc()
          const createdMovements: any[] = []
          const changedBalances: any[] = []

          for (const ret of parsed.data.items) {
            const seq = await nextSequence(tx, { tenantId, year, key: 'MS' })
            const returnMovement = await tx.stockMovement.create({
              data: {
                tenantId,
                number: seq.number,
                numberYear: year,
                type: 'IN',
                productId: ret.productId,
                batchId: ret.batchId ?? null,
                toLocationId: ret.locationId,
                quantity: decimalFromNumber(ret.quantity),
                referenceType: 'SALES_ORDER_RETURN',
                referenceId: order.number,
                note: `Devolución OV ${order.number}: ${ret.reason ?? ret.note ?? ''}`,
                createdBy: userId,
              },
              select: {
                id: true,
                number: true,
                numberYear: true,
                type: true,
                productId: true,
                batchId: true,
                fromLocationId: true,
                toLocationId: true,
                quantity: true,
                createdAt: true,
                referenceType: true,
                referenceId: true,
              },
            })
            createdMovements.push(returnMovement)

            let balance = await tx.inventoryBalance.findFirst({
              where: {
                tenantId,
                productId: ret.productId,
                batchId: ret.batchId ?? null,
                locationId: ret.locationId,
              },
            })
            if (balance) {
              await tx.inventoryBalance.update({
                where: { id: balance.id },
                data: {
                  quantity: decimalFromNumber(toNumber(balance.quantity) + ret.quantity),
                  version: { increment: 1 },
                },
              })
              const updated = await tx.inventoryBalance.findFirst({ where: { id: balance.id } })
              if (updated) changedBalances.push(updated)
            } else {
              const created = await tx.inventoryBalance.create({
                data: {
                  tenantId,
                  productId: ret.productId,
                  batchId: ret.batchId ?? null,
                  locationId: ret.locationId,
                  quantity: decimalFromNumber(ret.quantity),
                },
              })
              changedBalances.push(created)
            }
          }

          await audit.append({
            tenantId,
            actorUserId: userId,
            action: 'sales.order.return',
            entityType: 'SalesOrder',
            entityId: id,
            after: { itemsCount: parsed.data.items.length, movementCount: createdMovements.length },
          })

          return { createdMovements, changedBalances }
        })

        const room = `tenant:${tenantId}`
        for (const m of result.createdMovements) app.io?.to(room).emit('stock.movement.created', m)
        for (const b of result.changedBalances) app.io?.to(room).emit('stock.balance.changed', b)

        return reply.send({ ok: true, movements: result.createdMovements.length })
      } catch (e: any) {
        if (e?.code === 'BATCH_EXPIRED') {
          return reply.status(409).send({ message: 'Batch expired' })
        }
        if (e.statusCode) return reply.status(e.statusCode).send({ message: e.message })
        throw e
      }
    },
  )

  app.post(
    '/api/v1/sales/orders/:id/confirm',
    {
      preHandler: [requireAuth(), requireModuleEnabled(db, 'SALES'), requirePermission(Permissions.SalesOrderWrite)],
    },
    async (request, reply) => {
      const id = (request.params as any).id as string
      const parsed = orderConfirmSchema.safeParse(request.body)
      if (!parsed.success) return reply.status(400).send({ message: 'Invalid request', issues: parsed.error.issues })

      const tenantId = request.auth!.tenantId
      const userId = request.auth!.userId

      const before = await db.salesOrder.findFirst({ where: { id, tenantId }, select: { id: true, status: true, version: true } })
      if (!before) return reply.status(404).send({ message: 'Not found' })
      if (before.version !== parsed.data.version) return reply.status(409).send({ message: 'Version conflict' })
      if (before.status !== 'DRAFT') return reply.status(409).send({ message: 'Only DRAFT orders can be confirmed' })

      const updated = await db.salesOrder.update({
        where: { id },
        data: { status: 'CONFIRMED', version: { increment: 1 } },
        select: { id: true, number: true, status: true, version: true, updatedAt: true, deliveryCity: true },
      })

      await audit.append({
        tenantId,
        actorUserId: userId,
        action: 'sales.order.confirm',
        entityType: 'SalesOrder',
        entityId: id,
        before,
        after: updated,
      })

      try {
        const body = updated?.number ? `Orden: ${String(updated.number)}` : null
        await db.notification.create({
          data: {
            tenantId,
            city: (updated as any)?.deliveryCity ?? null,
            type: 'sales.order.confirmed',
            title: '✅ Pedido confirmado',
            linkTo: `/sales/orders/${encodeURIComponent(String(updated.id))}`,
            createdBy: userId,
            meta: { kind: 'success', orderId: updated.id, orderNumber: updated.number },
            ...(body ? { body } : {}),
          },
        })
      } catch (e) {
        request.log.warn({ err: e }, 'notifications.create.failed')
      }

      app.io?.to(`tenant:${tenantId}`).emit('sales.order.confirmed', updated)
      console.log(`Emitted sales.order.confirmed to tenant:${tenantId}`, updated)

      return reply.send(updated)
    },
  )

  app.post(
    '/api/v1/sales/orders/:id/fulfill',
    {
      preHandler: [
        requireAuth(),
        requireModuleEnabled(db, 'SALES'),
        requireModuleEnabled(db, 'WAREHOUSE'),
        requirePermission(Permissions.SalesOrderWrite),
        requirePermission(Permissions.StockMove),
      ],
    },
    async (request, reply) => {
      const id = (request.params as any).id as string
      const parsed = orderFulfillSchema.safeParse(request.body)
      if (!parsed.success) return reply.status(400).send({ message: 'Invalid request', issues: parsed.error.issues })

      const tenantId = request.auth!.tenantId
      const userId = request.auth!.userId

      const { fromLocationId } = parsed.data

      try {
        const result = await db.$transaction((tx) =>
          fulfillOrderInTx(tx, {
            tenantId,
            orderId: id,
            userId,
            version: parsed.data.version,
            fromLocationId,
            ...(parsed.data.note !== undefined ? { note: parsed.data.note } : {}),
          }),
        )

      await audit.append({
        tenantId,
        actorUserId: userId,
        action: 'sales.order.fulfill',
        entityType: 'SalesOrder',
        entityId: id,
        before: result.orderBefore,
        after: { order: result.updatedOrder, movements: result.createdMovements, balances: result.changedBalances },
      })

      try {
        const body = result.updatedOrder?.number ? `Orden: ${String(result.updatedOrder.number)}` : null
        await db.notification.create({
          data: {
            tenantId,
            city: (result.updatedOrder as any)?.deliveryCity ?? null,
            type: 'sales.order.fulfilled',
            title: '📦 Pedido atendido',
            linkTo: `/sales/orders/${encodeURIComponent(String(result.updatedOrder.id))}`,
            createdBy: userId,
            meta: { kind: 'success', orderId: result.updatedOrder.id, orderNumber: result.updatedOrder.number },
            ...(body ? { body } : {}),
          },
        })
      } catch (e) {
        request.log.warn({ err: e }, 'notifications.create.failed')
      }

      const room = `tenant:${tenantId}`
      console.log(`Emitted sales.order.fulfilled to ${room}`, result.updatedOrder)
      app.io?.to(room).emit('sales.order.fulfilled', result.updatedOrder)
      for (const m of result.createdMovements) app.io?.to(room).emit('stock.movement.created', m)
      for (const b of result.changedBalances) app.io?.to(room).emit('stock.balance.changed', b)

      const hitsZero = (b: any) => b && Number(b.quantity) === 0
      if (result.changedBalances.some(hitsZero)) {
        app.io?.to(room).emit('stock.alert.low', { tenantId, at: new Date().toISOString(), reason: 'sales_fulfillment' })
      }

      return reply.send({
        order: result.updatedOrder,
        movements: result.createdMovements,
        balances: result.changedBalances,
      })
      } catch (e: any) {
        if (e?.code === 'BATCH_EXPIRED') {
          await audit.append({
            tenantId,
            actorUserId: userId,
            action: 'stock.expiry.blocked',
            entityType: 'Batch',
            entityId: e?.meta?.batchId ?? null,
            metadata: { operation: 'sales.order.fulfill', orderId: id, ...e.meta },
          })
          return reply.status(409).send({ message: 'Batch expired' })
        }
        throw e
      }
    },
  )

  // Deliver: fulfill an order by consuming its reservations (reserved -> stock out) and marking it as FULFILLED.
  app.post(
    '/api/v1/sales/orders/:id/deliver',
    {
      preHandler: [
        requireAuth(),
        requireModuleEnabled(db, 'SALES'),
        requireModuleEnabled(db, 'WAREHOUSE'),
        requirePermission(Permissions.SalesDeliveryWrite),
        requirePermission(Permissions.StockDeliver),
      ],
    },
    async (request, reply) => {
      const id = (request.params as any).id as string
      const parsed = orderDeliverSchema.safeParse(request.body)
      if (!parsed.success) return reply.status(400).send({ message: 'Invalid request', issues: parsed.error.issues })

      const tenantId = request.auth!.tenantId
      const userId = request.auth!.userId

      if (branchDepartmentsOfMissing(request)) {
        return reply.status(409).send({ message: 'Seleccione su sucursal antes de continuar' })
      }
      const branchDepartments = branchDepartmentsOf(request)

      try {
        const deliveredAt = new Date()
        const result = await db.$transaction(async (tx) => {
          const order = await tx.salesOrder.findFirst({
            where: {
              id,
              tenantId,
              ...(branchDepartments
                ? {
                    OR: [
                        { deliveryDepartment: { in: branchDepartments, mode: 'insensitive' as const } },
                        { AND: [{ OR: [{ deliveryDepartment: null }, { deliveryDepartment: '' }] }, { customer: { department: { in: branchDepartments, mode: 'insensitive' as const } } }] },
                    ],
                  }
                : {}),
            },
            select: { id: true, number: true, status: true, version: true, paymentMode: true, deliveryCity: true },
          })
          if (!order) {
            const err = new Error('Not found') as Error & { statusCode?: number }
            err.statusCode = 404
            throw err
          }
          if (order.version !== parsed.data.version) {
            const err = new Error('Version conflict') as Error & { statusCode?: number }
            err.statusCode = 409
            throw err
          }
          if (order.status === 'FULFILLED') {
            const err = new Error('Order already delivered') as Error & { statusCode?: number }
            err.statusCode = 409
            throw err
          }
          if (order.status === 'CANCELLED') {
            const err = new Error('Cancelled orders cannot be delivered') as Error & { statusCode?: number }
            err.statusCode = 409
            throw err
          }

          const reservations = await tx.salesOrderReservation.findMany({
            where: { tenantId, salesOrderId: order.id },
            select: { id: true, inventoryBalanceId: true, quantity: true },
          })

          // If there are no reservations, fall back to the classic fulfillment flow (requires fromLocationId).
          if (reservations.length === 0) {
            if (!parsed.data.fromLocationId) {
              const err = new Error('Order has no reservations; provide fromLocationId or use /fulfill') as Error & { statusCode?: number }
              err.statusCode = 409
              throw err
            }
            return fulfillOrderInTx(tx, {
              tenantId,
              orderId: order.id,
              userId,
              version: parsed.data.version,
              fromLocationId: parsed.data.fromLocationId,
              deliveredAt,
              ...(parsed.data.note !== undefined ? { note: parsed.data.note } : {}),
            })
          }

          const todayUtc = startOfTodayUtc()

          const qtyByBalanceId = new Map<string, number>()
          for (const r of reservations) {
            const q = toNumber(r.quantity)
            if (q <= 0) continue
            qtyByBalanceId.set(r.inventoryBalanceId, (qtyByBalanceId.get(r.inventoryBalanceId) ?? 0) + q)
          }
          const balanceIds = Array.from(qtyByBalanceId.keys())

          // Lock balances to avoid concurrent stock/reservation changes.
          const locked: LockedBalanceForDeliveryRow[] = []
          for (const bid of balanceIds) {
            const rows = await tx.$queryRaw<LockedBalanceForDeliveryRow[]>`
              SELECT "id", "quantity", "reservedQuantity", "locationId", "productId", "batchId"
              FROM "InventoryBalance"
              WHERE "tenantId" = ${tenantId} AND "id" = ${bid}
              FOR UPDATE
            `
            if (rows[0]) locked.push(rows[0])
          }

          // Expiry rule: if balance is tied to a batch, it must not be expired.
          for (const b of locked) {
            if (!b.batchId) continue
            const batch = await tx.batch.findFirst({
              where: { id: b.batchId, tenantId, productId: b.productId },
              select: { id: true, expiresAt: true, batchNumber: true },
            })
            if (!batch) {
              const err = new Error('Batch not found') as Error & { statusCode?: number }
              err.statusCode = 404
              throw err
            }
            if (batch.expiresAt && batch.expiresAt < todayUtc) {
              const err = new Error('Batch is expired') as Error & { statusCode?: number; code?: string; meta?: any }
              err.statusCode = 409
              err.code = 'BATCH_EXPIRED'
              err.meta = { batchId: batch.id, batchNumber: batch.batchNumber, expiresAt: batch.expiresAt.toISOString() }
              throw err
            }
          }

          const lockedById = new Map(locked.map((r) => [r.id, r]))

          const changedBalances: any[] = []
          const createdMovements: any[] = []
          const year = currentYearUtc()

          for (const [balanceId, q] of qtyByBalanceId.entries()) {
            const b = lockedById.get(balanceId)
            if (!b) {
              const err = new Error('Inventory balance not found') as Error & { statusCode?: number }
              err.statusCode = 404
              throw err
            }

            const curQty = toNumber(b.quantity)
            const curRes = toNumber(b.reservedQuantity)
            const nextQty = curQty - q
            const nextRes = curRes - q
            if (nextQty < 0) {
              const err = new Error('Insufficient stock') as Error & { statusCode?: number }
              err.statusCode = 409
              throw err
            }
            if (nextRes < 0) {
              const err = new Error('Reserved quantity inconsistency') as Error & { statusCode?: number }
              err.statusCode = 409
              throw err
            }

            const updatedBalance = await tx.inventoryBalance.update({
              where: { id: balanceId },
              data: {
                quantity: decimalFromNumber(nextQty),
                reservedQuantity: decimalFromNumber(nextRes),
                version: { increment: 1 },
                createdBy: userId,
              },
              select: {
                id: true,
                locationId: true,
                productId: true,
                batchId: true,
                quantity: true,
                reservedQuantity: true,
                version: true,
                updatedAt: true,
              },
            })
            changedBalances.push(updatedBalance)

            const seq = await nextSequence(tx, { tenantId, year, key: 'MS' })
            const movement = await tx.stockMovement.create({
              data: {
                tenantId,
                number: seq.number,
                numberYear: year,
                type: 'OUT',
                productId: b.productId,
                batchId: b.batchId,
                fromLocationId: b.locationId,
                toLocationId: null,
                quantity: decimalFromNumber(q),
                referenceType: 'SALES_ORDER',
                referenceId: order.number,
                note: parsed.data.note ?? null,
                createdBy: userId,
              },
              select: {
                id: true,
                number: true,
                numberYear: true,
                type: true,
                productId: true,
                batchId: true,
                fromLocationId: true,
                toLocationId: true,
                quantity: true,
                createdAt: true,
                referenceType: true,
                referenceId: true,
              },
            })
            createdMovements.push(movement)
          }

          // Preserve picking history: mark reservations as released instead of deleting them.
          await tx.salesOrderReservation.updateMany({
            where: { tenantId, salesOrderId: order.id, releasedAt: null },
            data: { releasedAt: deliveredAt },
          })

          const updatedOrder = await tx.salesOrder.update({
            where: { id: order.id },
            data: { status: 'FULFILLED', deliveredAt, version: { increment: 1 } },
            select: { id: true, number: true, status: true, version: true, paymentMode: true, deliveredAt: true, updatedAt: true, deliveryCity: true },
          })

          return { orderBefore: order, updatedOrder, createdMovements, changedBalances }
        })

      await audit.append({
        tenantId,
        actorUserId: userId,
        action: 'sales.order.deliver',
        entityType: 'SalesOrder',
        entityId: id,
        before: result.orderBefore,
        after: { order: result.updatedOrder, movements: result.createdMovements, balances: result.changedBalances },
      })

      try {
        const body = result.updatedOrder?.number ? `Orden: ${String(result.updatedOrder.number)}` : null
        await db.notification.create({
          data: {
            tenantId,
            city: (result.updatedOrder as any)?.deliveryCity ?? null,
            type: 'sales.order.delivered',
            title: '✅ Orden entregada',
            linkTo: `/sales/orders/${encodeURIComponent(String(result.updatedOrder.id))}`,
            createdBy: userId,
            meta: { kind: 'success', orderId: result.updatedOrder.id, orderNumber: result.updatedOrder.number },
            ...(body ? { body } : {}),
          },
        })
      } catch (e) {
        request.log.warn({ err: e }, 'notifications.create.failed')
      }

      const room = `tenant:${tenantId}`
      console.log(`Emitted sales.order.delivered to ${room}`, result.updatedOrder)
      app.io?.to(room).emit('sales.order.delivered', result.updatedOrder)
      for (const m of result.createdMovements) app.io?.to(room).emit('stock.movement.created', m)
      for (const b of result.changedBalances) app.io?.to(room).emit('stock.balance.changed', b)

      // Payment due notification (accounts receivable)
      const creditDays = parseCreditDays(result.updatedOrder.paymentMode)
      const base = result.updatedOrder.deliveredAt ?? new Date()
      const dueAt = addDaysUtc(base, creditDays)

      try {
        const dueLabel = Number.isFinite(creditDays) && creditDays > 0 ? `Cobrar en ${creditDays} día(s)` : 'Cobrar ahora'
        const body = result.updatedOrder?.number ? `Orden: ${String(result.updatedOrder.number)}` : null
        await db.notification.create({
          data: {
            tenantId,
            city: (result.updatedOrder as any)?.deliveryCity ?? null,
            type: 'sales.order.payment.due',
            title: `💳 ${dueLabel}`,
            linkTo: `/sales/orders/${encodeURIComponent(String(result.updatedOrder.id))}`,
            createdBy: userId,
            meta: {
              kind: 'warning',
              orderId: result.updatedOrder.id,
              orderNumber: result.updatedOrder.number,
              creditDays,
              dueAt: dueAt.toISOString(),
            },
            ...(body ? { body } : {}),
          },
        })
      } catch (e) {
        request.log.warn({ err: e }, 'notifications.create.failed')
      }

      app.io?.to(room).emit('sales.order.payment.due', {
        id: result.updatedOrder.id,
        number: result.updatedOrder.number,
        paymentMode: result.updatedOrder.paymentMode,
        deliveredAt: result.updatedOrder.deliveredAt?.toISOString() ?? null,
        creditDays,
        dueAt: dueAt.toISOString(),
      })

      return reply.send({ order: result.updatedOrder })
      } catch (e: any) {
        if (e?.code === 'BATCH_EXPIRED') {
          await audit.append({
            tenantId,
            actorUserId: userId,
            action: 'stock.expiry.blocked',
            entityType: 'Batch',
            entityId: e?.meta?.batchId ?? null,
            metadata: { operation: 'sales.order.deliver', orderId: id, ...e.meta },
          })
          return reply.status(409).send({ message: 'Batch expired' })
        }
        throw e
      }
    },
  )
}
