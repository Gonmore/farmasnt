import type { FastifyInstance } from 'fastify'
import { randomBytes } from 'crypto'
import { z } from 'zod'
import { S3Client, PutObjectCommand } from '@aws-sdk/client-s3'
import { getSignedUrl } from '@aws-sdk/s3-request-presigner'
import { prisma } from '../../db/prisma.js'
import { AuditService } from '../../../application/audit/auditService.js'
import { requireAuth, requireModuleEnabled, requirePermission } from '../../../application/security/rbac.js'
import { Permissions } from '../../../application/security/permissions.js'
import { branchDepartmentsOf, branchDepartmentsOfMissing } from '../../../application/security/branch.js'
import { getEnv } from '../../../shared/env.js'

const listPaymentsQuerySchema = z.object({
  status: z.enum(['DUE', 'PAID', 'ALL']).default('DUE'),
  take: z.coerce.number().int().min(1).max(100).default(50),
  cursor: z.string().uuid().optional(),
  q: z.string().trim().min(1).max(200).optional(),
})

const paymentProofPresignSchema = z.object({
  fileName: z.string().trim().min(1).max(255),
  contentType: z.string().trim().min(1).max(100),
})

const markPaidSchema = z.object({
  version: z.number().int().positive(),
  paymentAmountType: z.enum(['TOTAL', 'PARTIAL']).optional(),
  amount: z.coerce.number().positive().optional(),
  paymentReceiptType: z.enum(['CASH', 'TRANSFER_QR', 'CHECK']).optional(),
  paymentReceiptRef: z.string().trim().max(120).optional(),
  paymentReceiptPhotoUrl: z.string().trim().max(2000).optional(),
  paymentReceiptPhotoKey: z.string().trim().max(500).optional(),
  paidAt: z.string().datetime({ offset: true }).optional(),
})

function addDaysUtc(date: Date, days: number): Date {
  const ms = date.getTime() + Math.max(0, days) * 24 * 60 * 60 * 1000
  return new Date(ms)
}

function toNumber(value: any): number {
  const n = typeof value === 'number' ? value : Number(value)
  return Number.isFinite(n) ? n : 0
}

function parseCreditDays(paymentMode: string): number {
  const mode = (paymentMode ?? '').trim().toUpperCase()
  if (mode === 'CASH') return 0
  const m = mode.match(/^CREDIT_(\d{1,3})$/)
  if (!m) return 0
  const days = Number(m[1])
  return Number.isFinite(days) ? Math.max(0, days) : 0
}

function extFromFileName(fileName: string): string {
  const m = /\.([a-zA-Z0-9]+)$/.exec(fileName)
  return (m?.[1] ?? '').toLowerCase()
}

function assertS3Configured(env: ReturnType<typeof getEnv>) {
  const missing: string[] = []
  if (!env.S3_ENDPOINT) missing.push('S3_ENDPOINT')
  if (!env.S3_BUCKET) missing.push('S3_BUCKET')
  if (!env.S3_ACCESS_KEY_ID) missing.push('S3_ACCESS_KEY_ID')
  if (!env.S3_SECRET_ACCESS_KEY) missing.push('S3_SECRET_ACCESS_KEY')
  if (!env.S3_PUBLIC_BASE_URL) missing.push('S3_PUBLIC_BASE_URL')
  if (missing.length > 0) {
    const err = new Error(`S3 not configured: missing ${missing.join(', ')}`) as Error & { statusCode?: number }
    err.statusCode = 500
    throw err
  }
}

function joinUrl(base: string, path: string): string {
  const b = base.replace(/\/+$/, '')
  const p = path.replace(/^\/+/, '')
  return `${b}/${p}`
}

export function registerSalesPaymentRoutes(app: FastifyInstance) {
  const db = prisma()
  const audit = new AuditService(db)
  const env = getEnv()

  // Accounts receivable: delivered orders pending payment.
  app.post(
    '/api/v1/sales/payments/proof-upload',
    {
      preHandler: [requireAuth(), requireModuleEnabled(db, 'SALES'), requirePermission(Permissions.SalesOrderWrite)],
    },
    async (request, reply) => {
      const parsed = paymentProofPresignSchema.safeParse(request.body)
      if (!parsed.success) return reply.status(400).send({ message: 'Invalid request', issues: parsed.error.issues })

      const allowedContentTypes = new Set(['image/png', 'image/jpeg', 'image/webp', 'application/pdf'])
      if (!allowedContentTypes.has(parsed.data.contentType)) {
        return reply.status(400).send({ message: 'Unsupported contentType' })
      }

      assertS3Configured(env)

      const tenantId = request.auth!.tenantId
      const ext = extFromFileName(parsed.data.fileName)
      const safeExt = ext && ext.length <= 8 ? ext : 'jpg'
      const rand = randomBytes(8).toString('hex')
      const key = `tenants/${tenantId}/sales-payments/proof-${Date.now()}-${rand}.${safeExt}`

      const s3 = new S3Client({
        region: env.S3_REGION ?? 'us-east-1',
        endpoint: env.S3_ENDPOINT!,
        forcePathStyle: env.S3_FORCE_PATH_STYLE,
        credentials: {
          accessKeyId: env.S3_ACCESS_KEY_ID!,
          secretAccessKey: env.S3_SECRET_ACCESS_KEY!,
        },
      })

      const cmd = new PutObjectCommand({
        Bucket: env.S3_BUCKET!,
        Key: key,
        ContentType: parsed.data.contentType,
      })

      const expiresInSeconds = 300
      const uploadUrl = await getSignedUrl(s3, cmd, { expiresIn: expiresInSeconds })
      const publicUrl = joinUrl(env.S3_PUBLIC_BASE_URL!, key)

      return reply.send({ uploadUrl, publicUrl, key, expiresInSeconds, method: 'PUT' })
    },
  )

  app.get(
    '/api/v1/sales/payments',
    {
      preHandler: [requireAuth(), requireModuleEnabled(db, 'SALES'), requirePermission(Permissions.SalesOrderRead)],
    },
    async (request, reply) => {
      const parsed = listPaymentsQuerySchema.safeParse(request.query)
      if (!parsed.success) return reply.status(400).send({ message: 'Invalid query', issues: parsed.error.issues })

      const tenantId = request.auth!.tenantId

      if (branchDepartmentsOfMissing(request)) {
        return reply.status(409).send({ message: 'Seleccione su sucursal antes de continuar' })
      }
      const branchDepartments = branchDepartmentsOf(request)

      const wherePaid =
        parsed.data.status === 'PAID'
          ? { paidAt: { not: null } }
          : parsed.data.status === 'DUE'
            ? { paidAt: null }
            : {}

      const orders = await db.salesOrder.findMany({
        where: {
          tenantId,
          status: 'FULFILLED',
          ...wherePaid,
          ...(branchDepartments
            ? {
                OR: [
                  { deliveryDepartment: { in: branchDepartments, mode: 'insensitive' as const } },
                  { AND: [{ OR: [{ deliveryDepartment: null }, { deliveryDepartment: '' }] }, { customer: { department: { in: branchDepartments, mode: 'insensitive' as const } } }] },
                ],
               }
            : {}),
          ...(parsed.data.q
            ? {
                OR: [
                  { customer: { name: { contains: parsed.data.q, mode: 'insensitive' } } },
                  { number: { contains: parsed.data.q, mode: 'insensitive' } },
                ],
              }
            : {}),
        },
        take: parsed.data.take,
        ...(parsed.data.cursor
          ? {
            skip: 1,
            cursor: { id: parsed.data.cursor },
          }
          : {}),
         orderBy: [{ deliveryDate: 'desc' }, { id: 'desc' }],
        select: {
          id: true,
          number: true,
          version: true,
          paymentMode: true,
          paymentReceiptType: true,
          paymentReceiptRef: true,
          paymentReceiptPhotoUrl: true,
          paymentReceiptPhotoKey: true,
          deliveryDate: true,
          deliveredAt: true,
          paidAt: true,
          paidAmount: true,
          customer: { select: { id: true, name: true, department: true } },
          lines: { select: { quantity: true, unitPrice: true } },
        },
      })

      const items = orders.map((o) => {
        const base = o.deliveredAt ?? o.deliveryDate ?? new Date()
        const creditDays = parseCreditDays(o.paymentMode)
        const dueAt = addDaysUtc(base, creditDays)
        const total = o.lines.reduce((sum, l) => sum + toNumber(l.quantity) * toNumber(l.unitPrice), 0)
        const paidAmount = toNumber(o.paidAmount)
        const remaining = Math.max(0, total - paidAmount)

        return {
          id: o.id,
          number: o.number,
          version: o.version,
          customerId: o.customer.id,
          customerName: o.customer.name,
          customerDepartment: o.customer.department ?? null,
          paymentMode: o.paymentMode,
          paymentReceiptType: o.paymentReceiptType,
          paymentReceiptRef: o.paymentReceiptRef,
          paymentReceiptPhotoUrl: o.paymentReceiptPhotoUrl,
          paymentReceiptPhotoKey: o.paymentReceiptPhotoKey,
          deliveryDate: o.deliveryDate ? o.deliveryDate.toISOString() : null,
          deliveredAt: o.deliveredAt ? o.deliveredAt.toISOString() : null,
          dueAt: dueAt.toISOString(),
          total,
          paidAmount,
          remaining,
          paidAt: o.paidAt ? o.paidAt.toISOString() : null,
        }
      })

      const nextCursor = orders.length === parsed.data.take ? orders[orders.length - 1]!.id : null
      return reply.send({ items, nextCursor })
    },
  )

  app.post(
    '/api/v1/sales/payments/:id/pay',
    {
      preHandler: [requireAuth(), requireModuleEnabled(db, 'SALES'), requirePermission(Permissions.SalesOrderWrite)],
    },
    async (request, reply) => {
      const id = (request.params as any).id as string
      const parsed = markPaidSchema.safeParse(request.body)
      if (!parsed.success) return reply.status(400).send({ message: 'Invalid request', issues: parsed.error.issues })

      const tenantId = request.auth!.tenantId
      const userId = request.auth!.userId

      if (branchDepartmentsOfMissing(request)) {
        return reply.status(409).send({ message: 'Seleccione su sucursal antes de continuar' })
      }
      const branchDepartments = branchDepartmentsOf(request)

      const receiptType = (parsed.data.paymentReceiptType ?? 'CASH').toUpperCase() as 'CASH' | 'TRANSFER_QR' | 'CHECK'
      const paymentAmountType = (parsed.data.paymentAmountType ?? 'TOTAL').toUpperCase() as 'TOTAL' | 'PARTIAL'
      const receiptRef = parsed.data.paymentReceiptRef?.trim() || null
      const receiptPhotoUrl = parsed.data.paymentReceiptPhotoUrl ?? null
      const receiptPhotoKey = parsed.data.paymentReceiptPhotoKey ?? null
      const paidAtInputParsed = parsed.data.paidAt ? new Date(parsed.data.paidAt) : null

      if (paidAtInputParsed && Number.isNaN(paidAtInputParsed.getTime())) {
        return reply.status(400).send({ message: 'paidAt inválido' })
      }

      if ((receiptPhotoUrl && !receiptPhotoKey) || (!receiptPhotoUrl && receiptPhotoKey)) {
        return reply.status(400).send({ message: 'photoUrl and photoKey must be provided together' })
      }

      if ((receiptType === 'TRANSFER_QR' || receiptType === 'CHECK') && !receiptRef && !receiptPhotoUrl) {
        return reply.status(400).send({ message: `${receiptType === 'CHECK' ? 'Cheque' : 'Transferencia/QR'} requiere foto o referencia` })
      }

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
          status: true,
          version: true,
          paidAt: true,
          paidAmount: true,
          paymentMode: true,
          deliveryCity: true,
          customerId: true,
          lines: { select: { quantity: true, unitPrice: true } },
        },
      })
      if (!order) return reply.status(404).send({ message: 'Not found' })
      if (order.version !== parsed.data.version) return reply.status(409).send({ message: 'Version conflict' })
      if (order.status !== 'FULFILLED') return reply.status(409).send({ message: 'Only delivered orders can be paid' })
      if (order.paidAt) return reply.status(409).send({ message: 'Order already paid' })

      const total = order.lines.reduce((sum, l) => sum + toNumber(l.quantity) * toNumber(l.unitPrice), 0)
      const alreadyPaid = Math.max(0, toNumber(order.paidAmount))
      const remaining = Math.max(0, total - alreadyPaid)

      let payAmount: number
      if (paymentAmountType === 'TOTAL') {
        payAmount = remaining
      } else {
        if (parsed.data.amount === undefined || parsed.data.amount === null) {
          return reply.status(400).send({ message: 'amount is required when paymentAmountType is PARTIAL' })
        }
        payAmount = Number(parsed.data.amount)
        if (!Number.isFinite(payAmount) || payAmount <= 0) return reply.status(400).send({ message: 'Invalid amount' })
        if (payAmount > remaining + 1e-9) return reply.status(400).send({ message: 'amount exceeds remaining balance' })
      }

      if (!Number.isFinite(payAmount) || payAmount <= 0) {
        return reply.status(409).send({ message: 'Nothing to pay' })
      }

      const nextPaidAmount = alreadyPaid + payAmount
      const fullyPaid = nextPaidAmount >= total - 1e-9

      let updated: { id: string; number: string; status: string; version: number; paidAt: Date | null }
      try {
        updated = await db.salesOrder.update({
          where: { id: order.id },
          data: {
            ...(fullyPaid ? { paidAt: paidAtInputParsed ?? new Date() } : {}),
            paidBy: userId,
            paidAmount: String(nextPaidAmount),
            version: { increment: 1 },
            createdBy: userId,
            paymentReceiptType: receiptType,
            paymentReceiptRef: receiptRef,
            paymentReceiptPhotoUrl: receiptPhotoUrl,
            paymentReceiptPhotoKey: receiptPhotoKey,
          },
          select: { id: true, number: true, status: true, version: true, paidAt: true },
        })

        await db.salesOrderPayment.create({
          data: {
            tenantId,
            salesOrderId: order.id,
            paidById: userId,
            amount: String(payAmount),
            paymentMode: receiptType,
            paymentReceiptType: receiptType,
            paymentReceiptRef: receiptRef,
            paymentReceiptPhotoUrl: receiptPhotoUrl,
            paymentReceiptPhotoKey: receiptPhotoKey,
            ...(paidAtInputParsed ? { createdAt: paidAtInputParsed } : {}),
            createdBy: userId,
          },
        })

        await audit.append({
          tenantId,
          actorUserId: userId,
          action: 'sales.order.pay',
          entityType: 'SalesOrder',
          entityId: id,
          before: order,
          after: updated,
          metadata: {
            paymentAmountType,
            amount: payAmount,
            paymentReceiptType: receiptType,
            paymentReceiptRef: receiptRef,
            paymentReceiptPhotoUrl: receiptPhotoUrl,
          },
        })
      } catch (err: any) {
        console.error('sales.pay error', err)
        return reply.status(500).send({ message: err?.message ?? 'Internal error' })
      }

      if (fullyPaid) {
        const room = `tenant:${tenantId}`

        try {
          const body = updated?.number ? `Orden: ${String(updated.number)}` : null
          await db.notification.create({
            data: {
              tenantId,
              city: (order as any)?.deliveryCity ?? null,
              type: 'sales.order.paid',
              title: '✅ Orden cobrada',
              linkTo: `/sales/orders/${encodeURIComponent(String(updated.id))}`,
              createdBy: userId,
              meta: { kind: 'success', orderId: updated.id, orderNumber: updated.number },
              ...(body ? { body } : {}),
            },
          })
        } catch (e) {
          request.log.warn({ err: e }, 'notifications.create.failed')
        }

        app.io?.to(room).emit('sales.order.paid', {
          id: updated.id,
          number: updated.number,
          paidAt: updated.paidAt?.toISOString() ?? null,
        })
      }

      return reply.send({ order: updated })
    },
  )

  app.get(
    '/api/v1/sales/payments/monthly',
    {
      preHandler: [requireAuth(), requireModuleEnabled(db, 'SALES'), requirePermission(Permissions.SalesOrderRead)],
      schema: {
        tags: ['Sales'],
        summary: 'Monthly payments report grouped by department',
        querystring: {
          type: 'object',
          properties: {
            year: { type: 'number' },
            month: { type: 'number' },
          },
          required: ['year', 'month'],
          additionalProperties: false,
        },
      },
    },
    async (request, reply) => {
      const query = request.query as { year?: string; month?: string }
      const year = Number(query?.year)
      const month = Number(query?.month)

      if (Number.isNaN(year) || Number.isNaN(month) || year < 2000 || month < 1 || month > 12) {
        return reply.status(400).send({ message: 'Query params year and month are required (year >= 2000, 1 <= month <= 12)' })
      }

      const tenantId = request.auth!.tenantId
      const branchDepartments = branchDepartmentsOf(request)
      if (branchDepartmentsOfMissing(request)) {
        return reply.status(409).send({ message: 'Seleccione su sucursal antes de continuar' })
      }

      const startDate = new Date(Date.UTC(year, month - 1, 1))
      const endDate = new Date(Date.UTC(year, month, 0, 23, 59, 59, 999))

      const whereClause: any = {
        tenantId,
        status: 'FULFILLED' as const,
        paidAt: { gte: startDate, lte: endDate },
      }

      if (branchDepartments) {
        whereClause.OR = [
          { deliveryDepartment: { in: branchDepartments, mode: 'insensitive' as const } },
          {
            AND: [
              { OR: [{ deliveryDepartment: null }, { deliveryDepartment: '' }] },
              { customer: { department: { in: branchDepartments, mode: 'insensitive' as const } } },
            ],
          },
        ]
      }

      const orders = await db.salesOrder.findMany({
        where: whereClause,
        orderBy: [{ deliveryDate: 'desc' as const }, { id: 'desc' as const }],
        select: {
          id: true,
          number: true,
          status: true,
          paidAt: true,
          paidAmount: true,
          deliveryDepartment: true,
          customer: { select: { id: true, name: true, department: true } },
          lines: { select: { quantity: true, unitPrice: true } },
          payments: {
            where: { createdAt: { gte: startDate, lte: endDate } },
            orderBy: { createdAt: 'desc' as const },
            take: 1,
            select: {
              paymentMode: true,
              paymentReceiptType: true,
              paymentReceiptRef: true,
              paymentReceiptPhotoKey: true,
              paymentReceiptPhotoUrl: true,
              createdAt: true,
            },
          },
        },
      })

      const groupsMap = new Map<string, any>()

      for (const o of orders) {
        const total = toNumber((o.lines as any).reduce((sum: number, l: any) => sum + toNumber(l.quantity) * toNumber(l.unitPrice), 0))
        const paidAmount = toNumber(o.paidAmount)
        const remaining = Math.max(0, total - paidAmount)

        const dept = o.deliveryDepartment ?? (o.customer as any)?.department ?? null
        const effectiveDept = dept?.trim() || null

        const groupKey = effectiveDept ?? '__null__'
        if (!groupsMap.has(groupKey)) {
          groupsMap.set(groupKey, {
            department: effectiveDept,
            totalReceived: 0 as number,
            paymentCount: 0,
            orders: [] as any[],
          })
        }
        const group = groupsMap.get(groupKey)
        group.totalReceived += paidAmount
        group.paymentCount += 1
        const lp = (o as any).payments?.[0] ?? null
        group.orders.push({
          number: o.number,
          customerId: (o.customer as any).id,
          customerName: (o.customer as any).name,
          customerDepartment: (o.customer as any).department ?? null,
          paidAmount,
          paidAt: o.paidAt ? o.paidAt.toISOString() : null,
          total,
          remaining,
          paymentMethod: lp?.paymentMode ?? null,
          paymentReceiptType: lp?.paymentReceiptType ?? null,
          paymentReceiptRef: lp?.paymentReceiptRef ?? null,
          hasReceipt: !!(lp?.paymentReceiptPhotoKey || lp?.paymentReceiptPhotoUrl),
          paymentDate: lp?.createdAt ? new Date(lp.createdAt).toISOString() : (o.paidAt ? o.paidAt.toISOString() : null),
        })
      }

      const groups = Array.from(groupsMap.values()).map((g) => ({
        ...g,
        totalReceived: Number(g.totalReceived.toFixed(2)),
        orders: g.orders.sort((a: any, b: any) => (b.paidAt ?? '0').localeCompare(a.paidAt ?? '0')),
      }))

      const totalReceived = groups.reduce((sum, g) => sum + g.totalReceived, 0)

      return reply.send({ year, month, totalReceived: Number(totalReceived.toFixed(2)), groups })
    },
  )
}
