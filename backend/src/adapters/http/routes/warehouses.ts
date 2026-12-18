import type { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify'
import { z } from 'zod'
import { Prisma } from '../../../generated/prisma/client.js'
import { prisma } from '../../db/prisma.js'
import { requireAuth, requireModuleEnabled, requirePermission } from '../../../application/security/rbac.js'
import { Permissions } from '../../../application/security/permissions.js'
import { cityToDepartment } from '../../../shared/geo.js'

const createWarehouseSchema = z.object({
  code: z.string().trim().min(1).max(32).regex(/^SUC-[A-Z0-9]+$/, 'Warehouse code must start with SUC- followed by uppercase letters and numbers'),
  name: z.string().trim().min(1).max(200),
  city: z.string().trim().min(1).max(120),
  type: z.enum(['PROVIDER', 'SALES']).optional().default('SALES'),
})

const updateWarehouseSchema = z.object({
  code: z.string().trim().min(1).max(32).regex(/^SUC-[A-Z0-9]+$/, 'Warehouse code must start with SUC- followed by uppercase letters and numbers').optional(),
  name: z.string().trim().min(1).max(200).optional(),
  city: z.string().trim().min(1).max(120).optional(),
  isActive: z.boolean().optional(),
  type: z.enum(['PROVIDER', 'SALES']).optional(),
})

const createLocationSchema = z.object({
  code: z.string().trim().min(1).max(32),
  type: z.enum(['BIN', 'SHELF', 'FLOOR', 'SUB_ALMACEN', 'SAMPLES']).default('BIN'),
})

const updateLocationSchema = z.object({
  code: z.string().trim().min(1).max(32).optional(),
  type: z.enum(['BIN', 'SHELF', 'FLOOR', 'SUB_ALMACEN', 'SAMPLES']).optional(),
  isActive: z.boolean().optional(),
})

const listQuerySchema = z.object({
  take: z.coerce.number().int().min(1).max(100).default(20),
  cursor: z.string().uuid().optional(),
  city: z.string().trim().max(120).optional(),
  isActive: z.coerce.boolean().optional(),
  type: z.enum(['PROVIDER', 'SALES']).optional(),
})

const subLocationsQuerySchema = z.object({
  city: z.string().trim().max(120).optional(),
  warehouseId: z.string().uuid().optional(),
})

const servedDepartmentSchema = z.object({
  department: z.string().trim().min(1).max(120).toUpperCase(),
})

const servedDepartmentsBulkSchema = z.object({
  departments: z.array(z.string().trim().min(1).max(120).toUpperCase()).min(1),
})

const servedDepartmentParamsSchema = z.object({
  department: z.string().trim().min(1).max(120),
})

export async function registerWarehouseRoutes(app: FastifyInstance): Promise<void> {
  const db = prisma()

  // List warehouses (keyset by id)
  app.get(
    '/api/v1/warehouses',
    {
      preHandler: [requireAuth(), requireModuleEnabled(db, 'WAREHOUSE'), requirePermission(Permissions.StockRead)],
    },
    async (request, reply) => {
      const parsed = listQuerySchema.safeParse(request.query)
      if (!parsed.success) return reply.status(400).send({ message: 'Invalid query', issues: parsed.error.issues })

      const tenantId = request.auth!.tenantId

      const items = await db.warehouse.findMany({
        where: {
          tenantId,
          ...(parsed.data.city ? { city: { equals: parsed.data.city, mode: 'insensitive' as const } } : {}),
          ...(parsed.data.isActive !== undefined ? { isActive: parsed.data.isActive } : {}),
          ...(parsed.data.type ? { type: parsed.data.type } : {}),
        },
        take: parsed.data.take,
        ...(parsed.data.cursor
          ? {
              skip: 1,
              cursor: { id: parsed.data.cursor },
            }
          : {}),
        orderBy: { id: 'asc' },
        select: { id: true, code: true, name: true, city: true, isActive: true, type: true, version: true, updatedAt: true, servedDepartments: { select: { department: true, isActive: true } } },
      })

      const warehouseIds = items.map((w) => w.id)
      type WarehouseTotalRow = { warehouseId: string; quantity: string | null }
      const totals = warehouseIds.length
        ? await db.$queryRaw<WarehouseTotalRow[]>(Prisma.sql`
            SELECT l."warehouseId" as "warehouseId", COALESCE(SUM(b."quantity"), 0) as "quantity"
            FROM "InventoryBalance" b
            JOIN "Location" l ON l.id = b."locationId"
            WHERE b."tenantId" = ${tenantId}
              AND l."warehouseId" IN (${Prisma.join(warehouseIds)})
            GROUP BY l."warehouseId"
          `)
        : []

      const totalByWarehouseId = new Map((totals ?? []).map((r) => [r.warehouseId, String(r.quantity ?? '0')]))
      const itemsWithTotals = items.map((w) => ({ ...w, totalQuantity: totalByWarehouseId.get(w.id) ?? '0', servedDepartments: w.servedDepartments.filter((sc) => sc.isActive).map((sc) => sc.department) }))

      const nextCursor = items.length === parsed.data.take ? items[items.length - 1]!.id : null
      return reply.send({ items: itemsWithTotals, nextCursor })
    },
  )

  // List "sub almacén" locations (private/institutional split, etc.), optionally scoped by warehouse city.
  // Used by sales quote processing to let the user pick where stock will be reserved from.
  app.get(
    '/api/v1/warehouses/sub-locations',
    {
      preHandler: [requireAuth(), requireModuleEnabled(db, 'WAREHOUSE'), requirePermission(Permissions.StockRead)],
    },
    async (request, reply) => {
      const parsed = subLocationsQuerySchema.safeParse(request.query)
      if (!parsed.success) return reply.status(400).send({ message: 'Invalid query', issues: parsed.error.issues })

      const tenantId = request.auth!.tenantId
      const city = parsed.data.city?.trim()
      const warehouseId = parsed.data.warehouseId

      const items = await db.location.findMany({
        where: {
          tenantId,
          type: 'SUB_ALMACEN',
          isActive: true,
           warehouse: {
             isActive: true,
             ...(warehouseId ? { id: warehouseId } : {}),
             ...(city ? { city: { equals: city, mode: 'insensitive' as const } } : {}),
           },
        },
        select: {
          id: true,
          code: true,
          warehouse: { select: { id: true, code: true, name: true, city: true } },
        },
        orderBy: [{ warehouse: { code: 'asc' } }, { code: 'asc' }],
      })

      return reply.send({ items })
    },
  )

  // Create warehouse
  app.post(
    '/api/v1/warehouses',
    {
      preHandler: [requireAuth(), requireModuleEnabled(db, 'WAREHOUSE'), requirePermission(Permissions.StockManage)],
    },
    async (request, reply) => {
      const parsed = createWarehouseSchema.safeParse(request.body)
      if (!parsed.success) return reply.status(400).send({ message: 'Invalid request', issues: parsed.error.issues })

      const tenantId = request.auth!.tenantId
      const userId = request.auth!.userId

      const tenant = await db.tenant.findFirst({ where: { id: tenantId, isActive: true }, select: { id: true, country: true } })
      if (!tenant) return reply.status(404).send({ message: 'Tenant not found' })
      if (!tenant.country) return reply.status(409).send({ message: 'Tenant country must be configured before creating a branch' })

      try {
        const created = await db.$transaction(async (tx) => {
          // Create warehouse
          const city = parsed.data.city.trim().toUpperCase()
          const department = cityToDepartment(city)
          const warehouse = await tx.warehouse.create({
            data: {
              tenantId,
              code: parsed.data.code,
              name: parsed.data.name,
              city,
              department: department ?? null,
              type: parsed.data.type,
              createdBy: userId,
            },
            select: { id: true, code: true, name: true, city: true, isActive: true, type: true, version: true, updatedAt: true, servedDepartments: { select: { department: true, isActive: true } } },
          })

          if (parsed.data.type === 'SALES') {
            await tx.warehouseServedDepartment.create({
              data: {
                tenantId,
                warehouseId: warehouse.id,
                department: department ?? '',
              },
            })
          }

          // Create default location (BIN-01)
          await tx.location.create({
            data: {
              tenantId,
              warehouseId: warehouse.id,
              code: 'BIN-01',
              type: 'BIN',
              createdBy: userId,
            },
          })

          return warehouse
        })

        return reply.status(201).send({ ...created, totalQuantity: '0', servedDepartments: created.servedDepartments.map((sc) => sc.department) })
      } catch (e: any) {
        if (typeof e?.code === 'string' && e.code === 'P2002') {
          return reply.status(409).send({ message: 'Warehouse code already exists' })
        }
        throw e
      }
    },
  )

  // Update warehouse
  app.patch(
    '/api/v1/warehouses/:id',
    {
      preHandler: [requireAuth(), requireModuleEnabled(db, 'WAREHOUSE'), requirePermission(Permissions.StockManage)],
    },
    async (request, reply) => {
      const warehouseId = (request.params as any).id as string
      const parsed = updateWarehouseSchema.safeParse(request.body)
      if (!parsed.success) return reply.status(400).send({ message: 'Invalid request', issues: parsed.error.issues })

      const tenantId = request.auth!.tenantId
      const userId = request.auth!.userId

      const warehouse = await db.warehouse.findFirst({
        where: { id: warehouseId, tenantId },
        select: { id: true, version: true, city: true, type: true, servedDepartments: { select: { id: true, department: true, isActive: true } } },
      })

      if (!warehouse) return reply.status(404).send({ message: 'Warehouse not found' })

      const oldCity = warehouse.city
      const newCity = parsed.data.city ? parsed.data.city.toUpperCase() : null
      const oldDepartment = cityToDepartment(oldCity)
      const newDepartment = newCity ? cityToDepartment(newCity) : null

      // AÑADIDO: Bloque try/catch para capturar duplicados y colisiones
      try {
        const updated = await db.$transaction(async (tx) => {
          const wh = await tx.warehouse.update({
            where: {
              id: warehouseId,
              version: warehouse.version,
            },
            data: {
              ...(parsed.data.code !== undefined ? { code: parsed.data.code } : {}),
              ...(parsed.data.name !== undefined ? { name: parsed.data.name } : {}),
              ...(parsed.data.city !== undefined ? { city: newCity, department: newDepartment } : {}),
              ...(parsed.data.isActive !== undefined ? { isActive: parsed.data.isActive } : {}),
              ...(parsed.data.type !== undefined ? { type: parsed.data.type } : {}),
              version: { increment: 1 },
              createdBy: userId,
            },
            select: { id: true, code: true, name: true, city: true, isActive: true, type: true, version: true, updatedAt: true, servedDepartments: { select: { department: true, isActive: true } } },
          })

          if (oldDepartment && newDepartment && oldDepartment !== newDepartment) {
            const ownDeptEntry = warehouse.servedDepartments.find((sc) => (sc.department ?? '').toUpperCase() === oldDepartment)
            if (ownDeptEntry) {
              await tx.warehouseServedDepartment.update({
                where: { id: ownDeptEntry.id },
                data: { department: newDepartment },
              })
            }
          }

          return wh
        })

        return reply.send({ ...updated, servedDepartments: updated.servedDepartments.map((sc) => sc.department) })
      } catch (e: any) {
        if (typeof e?.code === 'string' && e.code === 'P2002') {
          return reply.status(409).send({ message: 'El código de almacén ya existe' })
        }
        if (typeof e?.code === 'string' && e.code === 'P2025') {
          return reply.status(409).send({ message: 'El almacén fue modificado por otro usuario, por favor recarga' })
        }
        throw e
      }
    },
  )
  app.get(
    '/api/v1/warehouses/:id/locations',
    {
      preHandler: [requireAuth(), requireModuleEnabled(db, 'WAREHOUSE'), requirePermission(Permissions.StockRead)],
    },
    async (request, reply) => {
      const warehouseId = (request.params as any).id as string
      const parsed = listQuerySchema.safeParse(request.query)
      if (!parsed.success) return reply.status(400).send({ message: 'Invalid query', issues: parsed.error.issues })

      const tenantId = request.auth!.tenantId

      const warehouse = await db.warehouse.findFirst({ where: { id: warehouseId, tenantId }, select: { id: true } })
      if (!warehouse) return reply.status(404).send({ message: 'Warehouse not found' })

      const items = await db.location.findMany({
        where: { tenantId, warehouseId },
        take: parsed.data.take,
        ...(parsed.data.cursor
          ? {
              skip: 1,
              cursor: { id: parsed.data.cursor },
            }
          : {}),
        orderBy: { id: 'asc' },
        select: { id: true, warehouseId: true, code: true, type: true, isActive: true, version: true, updatedAt: true },
      })

      const nextCursor = items.length === parsed.data.take ? items[items.length - 1]!.id : null
      return reply.send({ items, nextCursor })
    },
  )

  // Create location in warehouse
  app.post(
    '/api/v1/warehouses/:id/locations',
    {
      preHandler: [requireAuth(), requireModuleEnabled(db, 'WAREHOUSE'), requirePermission(Permissions.StockManage)],
    },
    async (request, reply) => {
      const warehouseId = (request.params as any).id as string
      const parsed = createLocationSchema.safeParse(request.body)
      if (!parsed.success) return reply.status(400).send({ message: 'Invalid request', issues: parsed.error.issues })

      const tenantId = request.auth!.tenantId
      const userId = request.auth!.userId

      const warehouse = await db.warehouse.findFirst({ where: { id: warehouseId, tenantId }, select: { id: true } })
      if (!warehouse) return reply.status(404).send({ message: 'Warehouse not found' })

      try {
        const created = await db.location.create({
          data: {
            tenantId,
            warehouseId,
            code: parsed.data.code,
            type: parsed.data.type,
            createdBy: userId,
          },
          select: { id: true, warehouseId: true, code: true, type: true, isActive: true, version: true, updatedAt: true },
        })
        return reply.status(201).send(created)
      } catch (e: any) {
        if (typeof e?.code === 'string' && e.code === 'P2002') {
          return reply.status(409).send({ message: 'Location code already exists in this warehouse' })
        }
        throw e
      }
    },
  )

  // Update location
  app.patch(
    '/api/v1/warehouses/:id/locations/:locationId',
    {
      preHandler: [requireAuth(), requireModuleEnabled(db, 'WAREHOUSE'), requirePermission(Permissions.StockManage)],
    },
    async (request, reply) => {
      const warehouseId = (request.params as any).id as string
      const locationId = (request.params as any).locationId as string
      const parsed = updateLocationSchema.safeParse(request.body)
      if (!parsed.success) return reply.status(400).send({ message: 'Invalid request', issues: parsed.error.issues })

      const tenantId = request.auth!.tenantId
      const userId = request.auth!.userId

      const location = await db.location.findFirst({
        where: { id: locationId, warehouseId, tenantId },
        select: { id: true, version: true },
      })
      if (!location) return reply.status(404).send({ message: 'Location not found' })

      try {
        const updated = await db.location.update({
          where: {
            id: locationId,
            version: location.version, // Optimistic locking
          },
          data: {
            ...(parsed.data.code !== undefined ? { code: parsed.data.code } : {}),
            ...(parsed.data.type !== undefined ? { type: parsed.data.type } : {}),
            ...(parsed.data.isActive !== undefined ? { isActive: parsed.data.isActive } : {}),
            version: { increment: 1 },
            createdBy: userId,
          },
          select: { id: true, warehouseId: true, code: true, type: true, isActive: true, version: true, updatedAt: true },
        })
        return reply.send(updated)
      } catch (e: any) {
        if (typeof e?.code === 'string' && e.code === 'P2002') {
          return reply.status(409).send({ message: 'Location code already exists in this warehouse' })
        }
        if (typeof e?.code === 'string' && e.code === 'P2025') {
          return reply.status(409).send({ message: 'Location was modified by another user, please reload' })
        }
        throw e
      }
    },
  )

  // Delete (soft-delete) location
  app.delete(
    '/api/v1/warehouses/:id/locations/:locationId',
    {
      preHandler: [requireAuth(), requireModuleEnabled(db, 'WAREHOUSE'), requirePermission(Permissions.StockManage)],
    },
    async (request, reply) => {
      const warehouseId = (request.params as any).id as string
      const locationId = (request.params as any).locationId as string

      const tenantId = request.auth!.tenantId
      const userId = request.auth!.userId

      const location = await db.location.findFirst({
        where: { id: locationId, warehouseId, tenantId },
        select: { id: true, version: true, isActive: true },
      })
      if (!location) return reply.status(404).send({ message: 'Location not found' })

      const totalQuantity = await db.inventoryBalance.aggregate({
        where: { tenantId, locationId },
        _sum: { quantity: true },
      })
      if (Number(totalQuantity._sum.quantity ?? 0) > 0) {
        return reply.status(409).send({ message: 'No se puede eliminar: la ubicación todavía tiene stock' })
      }

      try {
        const updated = await db.location.update({
          where: {
            id: locationId,
            version: location.version, // Optimistic locking
          },
          data: {
            isActive: false,
            version: { increment: 1 },
            createdBy: userId,
          },
          select: { id: true, warehouseId: true, code: true, type: true, isActive: true, version: true, updatedAt: true },
        })
        return reply.send(updated)
      } catch (e: any) {
        if (typeof e?.code === 'string' && e.code === 'P2025') {
          return reply.status(409).send({ message: 'Location was modified by another user, please reload' })
        }
        throw e
      }
    },
  )

  // List served departments for a warehouse
  app.get(
    '/api/v1/warehouses/:id/served-departments',
    {
      preHandler: [requireAuth(), requireModuleEnabled(db, 'WAREHOUSE'), requirePermission(Permissions.StockRead)],
    },
    async (request, reply) => {
      const warehouseId = (request.params as any).id as string
      const tenantId = request.auth!.tenantId

      const warehouse = await db.warehouse.findFirst({
        where: { id: warehouseId, tenantId },
        select: { id: true },
      })
      if (!warehouse) return reply.status(404).send({ message: 'Warehouse not found' })

      const servedDepartments = await db.warehouseServedDepartment.findMany({
        where: { warehouseId, tenantId, isActive: true },
        select: { department: true },
        orderBy: { department: 'asc' },
      })

      return reply.send({ items: servedDepartments.map((sc) => sc.department) })
    },
  )

  // Add a served department to a warehouse (with overlap validation)
  app.post(
    '/api/v1/warehouses/:id/served-departments',
    {
      preHandler: [requireAuth(), requireModuleEnabled(db, 'WAREHOUSE'), requirePermission(Permissions.StockManage)],
    },
    async (request, reply) => {
      const warehouseId = (request.params as any).id as string
      const parsed = servedDepartmentSchema.safeParse(request.body)
      if (!parsed.success) return reply.status(400).send({ message: 'Invalid request', issues: parsed.error.issues })

      const tenantId = request.auth!.tenantId
      const dept = parsed.data.department.trim().toUpperCase()

      const warehouse = await db.warehouse.findFirst({
        where: { id: warehouseId, tenantId },
        select: { id: true, type: true },
      })
      if (!warehouse) return reply.status(404).send({ message: 'Warehouse not found' })

      try {
        const created = await db.warehouseServedDepartment.create({
          data: {
            tenantId,
            warehouseId,
            department: dept,
          },
          select: { id: true, department: true, isActive: true, createdAt: true, updatedAt: true },
        })
        return reply.status(201).send(created)
      } catch (e: any) {
        if (typeof e?.code === 'string' && e.code === 'P2002') {
          const meta = e?.meta?.target
          if (Array.isArray(meta) && meta.includes('tenantId') && meta.includes('department')) {
            return reply.status(409).send({ message: `El departamento ${dept} ya está asignado a otra sucursal` })
          }
          return reply.status(409).send({ message: 'El departamento ya está asignado a esta sucursal' })
        }
        throw e
      }
    },
  )

  // Remove a served department from a warehouse (soft-delete)
  app.delete(
    '/api/v1/warehouses/:id/served-departments/:department',
    {
      preHandler: [requireAuth(), requireModuleEnabled(db, 'WAREHOUSE'), requirePermission(Permissions.StockManage)],
    },
    async (request, reply) => {
      const warehouseId = (request.params as any).id as string
      const deptParam = servedDepartmentParamsSchema.safeParse({ department: (request.params as any).department })
      if (!deptParam.success) return reply.status(400).send({ message: 'Invalid params', issues: deptParam.error.issues })

      const tenantId = request.auth!.tenantId
      const dept = deptParam.data.department.trim().toUpperCase()

      const warehouse = await db.warehouse.findFirst({
        where: { id: warehouseId, tenantId },
        select: { id: true, department: true },
      })
      if (!warehouse) return reply.status(404).send({ message: 'Warehouse not found' })

      if (warehouse.department && warehouse.department.toUpperCase() === dept) {
        return reply.status(409).send({ message: 'No se puede eliminar el departamento principal del almacén' })
      }

      const deleted = await db.warehouseServedDepartment.updateMany({
        where: { warehouseId, tenantId, department: dept, isActive: true },
        data: { isActive: false },
      })
      if (deleted.count === 0) return reply.status(404).send({ message: 'Served department not found' })

      return reply.send({ success: true })
    },
  )

  // Bulk update served departments for a warehouse
  app.patch(
    '/api/v1/warehouses/:id/served-departments',
    {
      preHandler: [requireAuth(), requireModuleEnabled(db, 'WAREHOUSE'), requirePermission(Permissions.StockManage)],
    },
    async (request, reply) => {
      const warehouseId = (request.params as any).id as string
      const parsed = servedDepartmentsBulkSchema.safeParse(request.body)
      if (!parsed.success) return reply.status(400).send({ message: 'Invalid request', issues: parsed.error.issues })

      const tenantId = request.auth!.tenantId
      const warehouse = await db.warehouse.findFirst({
        where: { id: warehouseId, tenantId },
        select: { id: true, department: true },
      })
      if (!warehouse) return reply.status(404).send({ message: 'Warehouse not found' })

      const normalizedDepts = Array.from(new Set(parsed.data.departments.map((c) => c.trim().toUpperCase()))).filter(Boolean)

      if (warehouse.department) {
        const ownDept = warehouse.department.toUpperCase()
        if (!normalizedDepts.includes(ownDept)) {
          normalizedDepts.push(ownDept)
        }
      }

      try {
        const updated = await db.$transaction(async (tx) => {
          await tx.warehouseServedDepartment.updateMany({
            where: { warehouseId, tenantId },
            data: { isActive: false },
          })
          for (const dept of normalizedDepts) {
            await tx.warehouseServedDepartment.upsert({
              where: { tenantId_warehouseId_department: { tenantId, warehouseId, department: dept } },
              create: { tenantId, warehouseId, department: dept, isActive: true },
              update: { isActive: true },
            })
          }
          const servedDepartments = await tx.warehouseServedDepartment.findMany({
            where: { warehouseId, tenantId, isActive: true },
            select: { department: true },
            orderBy: { department: 'asc' },
          })
          return servedDepartments.map((sc) => sc.department)
        })
        return reply.send({ items: updated })
      } catch (e: any) {
        if (typeof e?.code === 'string' && e.code === 'P2002') {
          const meta = e?.meta?.target
          if (Array.isArray(meta) && meta.includes('tenantId') && meta.includes('department')) {
            return reply.status(409).send({ message: 'Uno o más departamentos ya están asignados a otra sucursal' })
          }
          return reply.status(409).send({ message: 'Uno o más departamentos ya están asignados a otra sucursal' })
        }
        throw e
      }
    },
  )

  app.get(
    '/api/v1/warehouses/by-department/:department/locations',
    {
      preHandler: [requireAuth(), requireModuleEnabled(db, 'WAREHOUSE'), requirePermission(Permissions.StockRead)],
    },
    async (request, reply) => {
      const deptParam = servedDepartmentParamsSchema.safeParse(request.params)
      if (!deptParam.success) return reply.status(400).send({ message: 'Invalid params', issues: deptParam.error.issues })

      const tenantId = request.auth!.tenantId
      const department = deptParam.data.department.trim().toUpperCase()

      const isTenantAdmin = request.auth!.isTenantAdmin ?? false
      const isBranchScoped = request.auth!.permissions.has(Permissions.ScopeBranch) && !isTenantAdmin
      const authWarehouseType = request.auth!.warehouseType
      const authWarehouseId = request.auth!.warehouseId

      const baseWhere: any = { tenantId, isActive: true }

      if (isBranchScoped && authWarehouseType === 'SALES' && authWarehouseId) {
        // SALES branch user: only their own warehouse, filtered by department match.
        const servesDept =
          (await db.warehouse.count({
            where: {
              id: authWarehouseId,
              type: 'SALES',
              OR: [
                { department: { equals: department, mode: 'insensitive' } },
                { servedDepartments: { some: { department: { equals: department, mode: 'insensitive' }, isActive: true } } },
              ],
            },
          })) > 0

        if (!servesDept) {
          return reply.send({ items: [], warehouse: null })
        }
        baseWhere.id = authWarehouseId
      } else if (isBranchScoped && authWarehouseType === 'PROVIDER') {
        // PROVIDER branch user: only PROVIDER warehouses serving the department.
        baseWhere.type = 'PROVIDER'
        baseWhere.OR = [
          { department: { equals: department, mode: 'insensitive' } },
          { servedDepartments: { some: { department: { equals: department, mode: 'insensitive' }, isActive: true } } },
        ]
      } else {
        baseWhere.OR = [
          { department: { equals: department, mode: 'insensitive' } },
          { servedDepartments: { some: { department: { equals: department, mode: 'insensitive' }, isActive: true } } },
        ]
      }

      const warehouse = await db.warehouse.findFirst({
        where: baseWhere,
        select: { id: true, name: true, code: true, city: true, department: true, type: true },
        orderBy: { code: 'asc' },
      })

      if (!warehouse) return reply.send({ items: [], warehouse: null })

      const items = await db.location.findMany({
        where: {
          tenantId,
          warehouseId: warehouse.id,
          type: 'SUB_ALMACEN',
          isActive: true,
        },
        select: {
          id: true,
          code: true,
          warehouse: { select: { id: true, code: true, name: true, city: true } },
        },
        orderBy: [{ warehouse: { code: 'asc' } }, { code: 'asc' }],
      })

      return reply.send({ items, warehouse: { id: warehouse.id, name: warehouse.name, code: warehouse.code, city: warehouse.city, department: warehouse.department, type: warehouse.type } })
    },
  )
}
