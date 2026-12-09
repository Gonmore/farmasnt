import type { FastifyInstance, FastifyRequest } from 'fastify'
import bcrypt from 'bcryptjs'
import { z } from 'zod'
import crypto from 'node:crypto'
import { S3Client, PutObjectCommand } from '@aws-sdk/client-s3'
import { getSignedUrl } from '@aws-sdk/s3-request-presigner'
import { prisma } from '../../db/prisma.js'
import { AuditService } from '../../../application/audit/auditService.js'
import { requireAuth, requirePermission } from '../../../application/security/rbac.js'
import { Permissions } from '../../../application/security/permissions.js'
import { getEnv } from '../../../shared/env.js'

const uuidLike = z
  .string()
  .regex(/^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/, 'Invalid UUID')

const errorResponseSchema = {
  type: 'object',
  properties: {
    message: { type: 'string' },
    issues: { type: 'array', items: {} },
  },
  required: ['message'],
  additionalProperties: true,
} as const

const permissionSchema = {
  type: 'object',
  properties: {
    id: { type: 'string' },
    code: { type: 'string' },
    module: { type: 'string' },
    description: { type: 'string', nullable: true },
    isSystem: { type: 'boolean' },
  },
  required: ['id', 'code', 'module', 'isSystem'],
  additionalProperties: false,
} as const

const roleListItemSchema = {
  type: 'object',
  properties: {
    id: { type: 'string' },
    code: { type: 'string' },
    name: { type: 'string' },
    isSystem: { type: 'boolean' },
    version: { type: 'integer' },
    updatedAt: { type: 'string', format: 'date-time' },
    permissionCodes: { type: 'array', items: { type: 'string' } },
  },
  required: ['id', 'code', 'name', 'isSystem', 'version', 'permissionCodes'],
  additionalProperties: true,
} as const

const roleRefSchema = {
  type: 'object',
  properties: {
    id: { type: 'string' },
    code: { type: 'string' },
    name: { type: 'string' },
  },
  required: ['id', 'code', 'name'],
  additionalProperties: false,
} as const

const userListItemSchema = {
  type: 'object',
  properties: {
    id: { type: 'string' },
    email: { type: 'string' },
    fullName: { type: 'string', nullable: true },
    isActive: { type: 'boolean' },
    createdAt: { type: 'string', format: 'date-time' },
    roleIds: { type: 'array', items: { type: 'string' } },
    roles: { type: 'array', items: roleRefSchema },
  },
  required: ['id', 'email', 'isActive', 'createdAt', 'roleIds', 'roles'],
  additionalProperties: true,
} as const

const listQuerySchema = z.object({
  take: z.coerce.number().int().min(1).max(50).default(20),
  cursor: z.string().uuid().optional(),
  q: z.string().trim().min(1).max(200).optional(),
})

const roleCreateSchema = z.object({
  code: z.string().trim().min(2).max(50),
  name: z.string().trim().min(2).max(100),
  permissionCodes: z.array(z.string().trim().min(1).max(120)).optional(),
})

const rolePermissionsReplaceSchema = z.object({
  permissionCodes: z.array(z.string().trim().min(1).max(120)),
})

const userCreateSchema = z.object({
  email: z.string().email().max(200),
  password: z.string().min(6).max(200),
  fullName: z.string().trim().max(200).optional(),
  roleIds: z.array(z.string().uuid()).optional(),
  warehouseId: z.string().uuid().nullable().optional(),
})

const userStatusUpdateSchema = z.object({
  isActive: z.coerce.boolean(),
})

const userResetPasswordSchema = z.object({
  // optional override; if omitted, a random password is generated and returned.
  newPassword: z.string().min(6).max(200).optional(),
})

function normalizeEmail(raw: string): string {
  return raw.trim().toLowerCase()
}

function generateTempPassword(): string {
  // 16 chars base64url-ish
  return crypto.randomBytes(12).toString('base64url')
}

const userWarehouseUpdateSchema = z.object({
  warehouseId: z.string().uuid().nullable(),
})

const userRolesReplaceSchema = z.object({
  roleIds: z.array(z.string().uuid()),
})

const hexColorSchema = z.string().regex(/^#[0-9a-fA-F]{6}$/, 'Invalid hex color (#RRGGBB)')
const thousandSeparatorSchema = z.enum(['.', ',', ' '])

function isMissingThousandSeparatorColumn(error: unknown): boolean {
  const err: any = error
  const code = String(err?.code ?? '')
  if (code === 'P2022') return true
  const message = String(err?.message ?? '')
  return /thousandSeparator/i.test(message) && /does not exist|no existe|column/i.test(message)
}

const adminTenantBrandingBaseSelect = {
  id: true,
  name: true,
  logoUrl: true,
  brandPrimary: true,
  brandSecondary: true,
  brandTertiary: true,
  defaultTheme: true,
  currency: true,
  version: true,
  updatedAt: true,
} as const

const tenantBrandingUpdateSchema = z.object({
  logoUrl: z.string().url().nullable().optional(),
  brandPrimary: hexColorSchema.nullable().optional(),
  brandSecondary: hexColorSchema.nullable().optional(),
  brandTertiary: hexColorSchema.nullable().optional(),
  defaultTheme: z.enum(['LIGHT', 'DARK']).optional(),
  currency: z.string().trim().min(3).max(3).optional(),
  thousandSeparator: thousandSeparatorSchema.optional(),
})

const tenantLogoPresignSchema = z.object({
  fileName: z.string().trim().min(1).max(200),
  contentType: z.string().trim().min(1).max(200),
})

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

function extFromFileName(fileName: string): string {
  const m = /\.([a-zA-Z0-9]+)$/.exec(fileName)
  return (m?.[1] ?? '').toLowerCase()
}

export async function registerAdminRoutes(app: FastifyInstance): Promise<void> {
  const db = prisma()
  const audit = new AuditService(db)
  const env = getEnv()

  const guard = [requireAuth(), requirePermission(Permissions.AdminUsersManage)]

  // Allows tenant admins (AdminUsersManage) and branch admins (AdminUsersManageBranch)
  // to manage users, with branch admins restricted to their own warehouse.
  const branchGuard = async (request: FastifyRequest): Promise<void> => {
    const auth = request.auth
    if (!auth) {
      const err = new Error('Unauthorized') as Error & { statusCode?: number }
      err.statusCode = 401
      throw err
    }
    if (
      !auth.permissions.has(Permissions.AdminUsersManage) &&
      !auth.permissions.has(Permissions.AdminUsersManageBranch)
    ) {
      const err = new Error('Forbidden') as Error & { statusCode?: number }
      err.statusCode = 403
      throw err
    }
  }
  const userManageGuard = [requireAuth(), branchGuard]

  app.get(
    '/api/v1/admin/permissions',
    {
      preHandler: guard,
      schema: {
        tags: ['Admin'],
        summary: 'List permissions',
        security: [{ bearerAuth: [] }],
        response: {
          200: {
            type: 'object',
            properties: { items: { type: 'array', items: permissionSchema } },
            required: ['items'],
            additionalProperties: false,
          },
        },
      },
    },
    async () => {
    const items = await db.permission.findMany({
      orderBy: [{ module: 'asc' }, { code: 'asc' }],
      select: { id: true, code: true, module: true, description: true, isSystem: true },
    })
    return { items }
    },
  )

  app.get(
    '/api/v1/admin/roles',
    {
      preHandler: guard,
      schema: {
        tags: ['Admin'],
        summary: 'List roles',
        security: [{ bearerAuth: [] }],
        querystring: {
          type: 'object',
          properties: {
            take: { type: 'integer', minimum: 1, maximum: 50, default: 20 },
            cursor: { type: 'string' },
            q: { type: 'string' },
          },
          additionalProperties: false,
        },
        response: {
          200: {
            type: 'object',
            properties: {
              items: { type: 'array', items: roleListItemSchema },
              nextCursor: { type: 'string', nullable: true },
            },
            required: ['items', 'nextCursor'],
            additionalProperties: false,
          },
          400: errorResponseSchema,
        },
      },
    },
    async (request, reply) => {
    const parsed = listQuerySchema.safeParse(request.query)
    if (!parsed.success) return reply.status(400).send({ message: 'Invalid query', issues: parsed.error.issues })

    const tenantId = request.auth!.tenantId
    const q = parsed.data.q

    const items = await db.role.findMany({
      where: {
        tenantId,
        ...(q
          ? {
              OR: [
                { code: { contains: q, mode: 'insensitive' } },
                { name: { contains: q, mode: 'insensitive' } },
              ],
            }
          : {}),
      },
      take: parsed.data.take,
      ...(parsed.data.cursor ? { skip: 1, cursor: { id: parsed.data.cursor } } : {}),
      orderBy: { id: 'asc' },
      select: {
        id: true,
        code: true,
        name: true,
        isSystem: true,
        version: true,
        updatedAt: true,
        permissions: { select: { permission: { select: { code: true } } } },
      },
    })

    const mapped = items.map((r) => ({
      ...r,
      permissionCodes: r.permissions.map((rp) => rp.permission.code),
      permissions: undefined,
    }))

    const nextCursor = items.length === parsed.data.take ? items[items.length - 1]!.id : null
    return reply.send({ items: mapped, nextCursor })
    },
  )

  app.post(
    '/api/v1/admin/roles',
    {
      preHandler: guard,
      schema: {
        tags: ['Admin'],
        summary: 'Create role',
        security: [{ bearerAuth: [] }],
        body: {
          type: 'object',
          properties: {
            code: { type: 'string' },
            name: { type: 'string' },
            permissionCodes: { type: 'array', items: { type: 'string' } },
          },
          required: ['code', 'name'],
          additionalProperties: false,
        },
        response: {
          201: {
            type: 'object',
            properties: {
              id: { type: 'string' },
              code: { type: 'string' },
              name: { type: 'string' },
              isSystem: { type: 'boolean' },
              version: { type: 'integer' },
              createdAt: { type: 'string', format: 'date-time' },
            },
            required: ['id', 'code', 'name', 'isSystem', 'version', 'createdAt'],
            additionalProperties: false,
          },
          400: errorResponseSchema,
          409: errorResponseSchema,
        },
      },
    },
    async (request, reply) => {
    const parsed = roleCreateSchema.safeParse(request.body)
    if (!parsed.success) return reply.status(400).send({ message: 'Invalid request', issues: parsed.error.issues })

    const tenantId = request.auth!.tenantId
    const userId = request.auth!.userId

    try {
      const created = await db.$transaction(async (tx) => {
        const role = await tx.role.create({
          data: {
            tenantId,
            code: parsed.data.code,
            name: parsed.data.name,
            isSystem: false,
            createdBy: userId,
          },
          select: { id: true, code: true, name: true, isSystem: true, version: true, createdAt: true },
        })

        const permissionCodes = parsed.data.permissionCodes ?? []
        if (permissionCodes.length > 0) {
          const perms = await tx.permission.findMany({ where: { code: { in: permissionCodes } }, select: { id: true, code: true } })
          const foundCodes = new Set(perms.map((p) => p.code))
          const missing = permissionCodes.filter((c) => !foundCodes.has(c))
          if (missing.length > 0) {
            const err = new Error(`Unknown permission codes: ${missing.join(', ')}`) as Error & { statusCode?: number }
            err.statusCode = 400
            throw err
          }

          await tx.rolePermission.createMany({
            data: perms.map((p) => ({ roleId: role.id, permissionId: p.id })),
          })
        }

        return role
      })

      await audit.append({
        tenantId,
        actorUserId: userId,
        action: 'admin.role.create',
        entityType: 'Role',
        entityId: created.id,
        after: created,
      })

      return reply.status(201).send(created)
    } catch (e: any) {
      if (typeof e?.code === 'string' && e.code === 'P2002') return reply.status(409).send({ message: 'Role code already exists' })
      throw e
    }
    },
  )

  app.put(
    '/api/v1/admin/roles/:id/permissions',
    {
      preHandler: guard,
      schema: {
        tags: ['Admin'],
        summary: 'Replace role permissions',
        security: [{ bearerAuth: [] }],
        params: {
          type: 'object',
          properties: { id: { type: 'string' } },
          required: ['id'],
          additionalProperties: false,
        },
        body: {
          type: 'object',
          properties: { permissionCodes: { type: 'array', items: { type: 'string' } } },
          required: ['permissionCodes'],
          additionalProperties: false,
        },
        response: {
          200: {
            type: 'object',
            properties: {
              id: { type: 'string' },
              code: { type: 'string' },
              name: { type: 'string' },
              version: { type: 'integer' },
              updatedAt: { type: 'string', format: 'date-time' },
            },
            required: ['id', 'code', 'name', 'version', 'updatedAt'],
            additionalProperties: false,
          },
          400: errorResponseSchema,
          404: errorResponseSchema,
        },
      },
    },
    async (request, reply) => {
    const id = (request.params as any).id as string
    const parsed = rolePermissionsReplaceSchema.safeParse(request.body)
    if (!parsed.success) return reply.status(400).send({ message: 'Invalid request', issues: parsed.error.issues })

    const tenantId = request.auth!.tenantId
    const userId = request.auth!.userId

    const before = await db.role.findFirst({ where: { id, tenantId }, select: { id: true, code: true, name: true } })
    if (!before) return reply.status(404).send({ message: 'Role not found' })

    const updated = await db.$transaction(async (tx) => {
      const perms = await tx.permission.findMany({ where: { code: { in: parsed.data.permissionCodes } }, select: { id: true, code: true } })
      const foundCodes = new Set(perms.map((p) => p.code))
      const missing = parsed.data.permissionCodes.filter((c) => !foundCodes.has(c))
      if (missing.length > 0) {
        const err = new Error(`Unknown permission codes: ${missing.join(', ')}`) as Error & { statusCode?: number }
        err.statusCode = 400
        throw err
      }

      await tx.rolePermission.deleteMany({ where: { roleId: id } })
      if (perms.length > 0) {
        await tx.rolePermission.createMany({ data: perms.map((p) => ({ roleId: id, permissionId: p.id })) })
      }

      return tx.role.update({
        where: { id },
        data: { version: { increment: 1 }, createdBy: userId },
        select: { id: true, code: true, name: true, version: true, updatedAt: true },
      })
    })

    await audit.append({
      tenantId,
      actorUserId: userId,
      action: 'admin.role.permissions.replace',
      entityType: 'Role',
      entityId: id,
      before,
      after: { role: updated, permissionCodes: parsed.data.permissionCodes },
    })

    return reply.send(updated)
    },
  )

  app.get(
    '/api/v1/admin/users',
    {
     preHandler: userManageGuard,
     schema: {
       tags: ['Admin'],
       summary: 'List users in tenant',
        security: [{ bearerAuth: [] }],
        querystring: {
          type: 'object',
          properties: {
            take: { type: 'integer', minimum: 1, maximum: 50, default: 20 },
            cursor: { type: 'string' },
            q: { type: 'string' },
          },
          additionalProperties: false,
        },
        response: {
          200: {
            type: 'object',
            properties: {
              items: { type: 'array', items: userListItemSchema },
              nextCursor: { type: 'string', nullable: true },
            },
            required: ['items', 'nextCursor'],
            additionalProperties: false,
          },
          400: errorResponseSchema,
        },
      },
    },
    async (request, reply) => {
    const parsed = listQuerySchema.safeParse(request.query)
    if (!parsed.success) return reply.status(400).send({ message: 'Invalid query', issues: parsed.error.issues })

    const tenantId = request.auth!.tenantId
    const q = parsed.data.q

    const isBranchAdmin = !request.auth!.isTenantAdmin && request.auth!.permissions.has(Permissions.AdminUsersManageBranch)
    const branchWarehouseId = isBranchAdmin ? request.auth!.warehouseId : null

    const items = await db.user.findMany({
      where: {
        tenantId,
        ...(isBranchAdmin && branchWarehouseId ? { warehouseId: branchWarehouseId } : {}),
        ...(q ? { email: { contains: q, mode: 'insensitive' } } : {}),
      },
      take: parsed.data.take,
      ...(parsed.data.cursor ? { skip: 1, cursor: { id: parsed.data.cursor } } : {}),
      orderBy: { id: 'asc' },
      select: {
        id: true,
        email: true,
        fullName: true,
        isActive: true,
        createdAt: true,
        roles: { select: { role: { select: { id: true, code: true, name: true } } } },
      },
    })

    const mapped = items.map((u) => ({
      ...u,
      roleIds: u.roles.map((ur) => ur.role.id),
      roles: u.roles.map((ur) => ur.role),
    }))
    const nextCursor = items.length === parsed.data.take ? items[items.length - 1]!.id : null
    return reply.send({ items: mapped, nextCursor })
    },
  )

  app.post(
    '/api/v1/admin/users',
    {
      preHandler: userManageGuard,
      schema: {
        tags: ['Admin'],
        summary: 'Create user',
        security: [{ bearerAuth: [] }],
        body: {
          type: 'object',
          properties: {
            email: { type: 'string' },
            password: { type: 'string' },
            fullName: { type: 'string' },
            roleIds: { type: 'array', items: { type: 'string' } },
            warehouseId: { type: 'string', nullable: true },
          },
          required: ['email', 'password'],
          additionalProperties: false,
        },
        response: {
          201: {
            type: 'object',
            properties: {
              id: { type: 'string' },
              email: { type: 'string' },
              fullName: { type: 'string', nullable: true },
              isActive: { type: 'boolean' },
              createdAt: { type: 'string', format: 'date-time' },
            },
            required: ['id', 'email', 'isActive', 'createdAt'],
            additionalProperties: false,
          },
          400: errorResponseSchema,
          403: errorResponseSchema,
          409: errorResponseSchema,
        },
      },
    },
    async (request, reply) => {
    const parsed = userCreateSchema.safeParse(request.body)
    if (!parsed.success) return reply.status(400).send({ message: 'Invalid request', issues: parsed.error.issues })

    const tenantId = request.auth!.tenantId
    const userId = request.auth!.userId
    const email = normalizeEmail(parsed.data.email)

    const isTenantAdmin = request.auth!.isTenantAdmin ?? false
    const isBranchAdmin = !isTenantAdmin && request.auth!.permissions.has(Permissions.AdminUsersManageBranch)

    if (isBranchAdmin) {
      const branchWarehouseId = request.auth!.warehouseId
      if (!branchWarehouseId) {
        return reply.status(400).send({ message: 'El administrador de sucursal no tiene almacén asignado' })
      }

      const branchSellerRole = await db.role.findFirst({
        where: { tenantId, code: 'BRANCH_SELLER' },
        select: { id: true },
      })
      if (!branchSellerRole) {
        return reply.status(400).send({ message: 'Rol BRANCH_SELLER no está disponible en este tenant' })
      }

      const requestedRoleIds = parsed.data.roleIds ?? []
      const invalidRoles = requestedRoleIds.filter((rid) => rid !== branchSellerRole.id)
      if (invalidRoles.length > 0) {
        return reply.status(403).send({ message: 'Los administradores de sucursal solo pueden asignar el rol Vendedor de Sucursal (BRANCH_SELLER)' })
      }

      parsed.data.warehouseId = branchWarehouseId

      // Auto-assign BRANCH_SELLER if no roles were explicitly requested
      if (!parsed.data.roleIds || parsed.data.roleIds.length === 0) {
        parsed.data.roleIds = [branchSellerRole.id]
      }
    }

    if (parsed.data.warehouseId) {
      const wh = await db.warehouse.findFirst({ where: { id: parsed.data.warehouseId, tenantId, isActive: true }, select: { id: true, type: true } })
      if (!wh) return reply.status(400).send({ message: 'Warehouse invÃ¡lido' })
      const requestedRoleIds = parsed.data.roleIds ?? []
      if (requestedRoleIds.length > 0) {
        const rolesForCheck = await db.role.findMany({ where: { id: { in: requestedRoleIds }, tenantId }, select: { code: true } })
        const codes = new Set(rolesForCheck.map((r) => r.code))
        if (codes.has('PROVIDER_STAFF') && wh.type !== 'PROVIDER') {
          return reply.status(400).send({ message: 'El rol Encargado de Proveedor requiere un almacÃ©n de tipo PROVEEDOR' })
        }
      }
    } else if (isTenantAdmin && parsed.data.roleIds && parsed.data.roleIds.length > 0) {
      const rolesForCheck = await db.role.findMany({ where: { id: { in: parsed.data.roleIds }, tenantId }, select: { code: true } })
      const codes = new Set(rolesForCheck.map((r) => r.code))
      if (codes.has('PROVIDER_STAFF')) {
        return reply.status(400).send({ message: 'El rol Encargado de Proveedor requiere asignar un almacÃ©n PROVEEDOR' })
      }
    }

    // Prevent duplicate emails across the whole system (email is the login identifier).
    // If you ever need same email across tenants, relax this check.
    const anyExisting = await db.user.findFirst({ where: { email }, select: { id: true } })
    if (anyExisting) return reply.status(409).send({ message: 'Email already exists' })

    try {
      const created = await db.$transaction(async (tx) => {
        const passwordHash = await bcrypt.hash(parsed.data.password, 10)

        const user = await tx.user.create({
          data: {
            tenantId,
            email,
            passwordHash,
            fullName: parsed.data.fullName ?? null,
            warehouseId: parsed.data.warehouseId ?? null,
            createdBy: userId,
          },
          select: { id: true, email: true, fullName: true, isActive: true, createdAt: true },
        })

        const roleIds = parsed.data.roleIds ?? []
        if (roleIds.length > 0) {
          const roles = await tx.role.findMany({ where: { id: { in: roleIds }, tenantId }, select: { id: true } })
          if (roles.length !== roleIds.length) {
            const err = new Error('One or more roles not found') as Error & { statusCode?: number }
            err.statusCode = 400
            throw err
          }
          await tx.userRole.createMany({ data: roleIds.map((rid) => ({ userId: user.id, roleId: rid })) })
        }

        return user
      })

      await audit.append({
        tenantId,
        actorUserId: userId,
        action: 'admin.user.create',
        entityType: 'User',
        entityId: created.id,
        after: created,
      })

      return reply.status(201).send(created)
    } catch (e: any) {
      if (typeof e?.code === 'string' && e.code === 'P2002') return reply.status(409).send({ message: 'Email already exists' })
      throw e
    }
    },
  )

  app.patch(
    '/api/v1/admin/users/:id/status',
    {
     preHandler: userManageGuard,
     schema: {
       tags: ['Admin'],
       summary: 'Activate/deactivate user',
        security: [{ bearerAuth: [] }],
        params: {
          type: 'object',
          properties: { id: { type: 'string' } },
          required: ['id'],
          additionalProperties: false,
        },
        body: {
          type: 'object',
          properties: { isActive: { type: 'boolean' } },
          required: ['isActive'],
          additionalProperties: false,
        },
        response: {
          200: userListItemSchema,
          400: errorResponseSchema,
          404: errorResponseSchema,
        },
      },
    },
     async (request, reply) => {
      const id = (request.params as any).id as string
      const parsed = userStatusUpdateSchema.safeParse(request.body)
      if (!parsed.success) return reply.status(400).send({ message: 'Invalid request', issues: parsed.error.issues })

      const tenantId = request.auth!.tenantId
      const actorUserId = request.auth!.userId
      const isBranchAdmin = request.auth!.permissions.has(Permissions.AdminUsersManageBranch)

      if (id === actorUserId && parsed.data.isActive === false) {
        return reply.status(400).send({ message: 'Cannot deactivate your own user' })
      }

      const before = await db.user.findFirst({
        where: {
          id,
          tenantId,
          ...(isBranchAdmin && request.auth!.warehouseId ? { warehouseId: request.auth!.warehouseId } : {}),
        },
        select: { id: true, email: true, isActive: true },
      })
      if (!before) return reply.status(404).send({ message: 'User not found' })

      const updated = await db.user.update({
        where: { id },
        data: { isActive: parsed.data.isActive, version: { increment: 1 }, createdBy: actorUserId },
        select: {
          id: true,
          email: true,
          fullName: true,
          isActive: true,
          createdAt: true,
          roles: { select: { role: { select: { id: true, code: true, name: true } } } },
        },
      })

      await db.refreshToken.updateMany({ where: { userId: id, revokedAt: null }, data: { revokedAt: new Date() } })

      await audit.append({
        tenantId,
        actorUserId,
        action: 'admin.user.status.update',
        entityType: 'User',
        entityId: id,
        before,
        after: { id: updated.id, isActive: updated.isActive },
      })

      return reply.send({
        id: updated.id,
        email: updated.email,
        fullName: updated.fullName,
        isActive: updated.isActive,
        createdAt: updated.createdAt,
        roleIds: updated.roles.map((ur) => ur.role.id),
        roles: updated.roles.map((ur) => ur.role),
      })
    },
  )

  app.post(
    '/api/v1/admin/users/:id/reset-password',
    {
     preHandler: userManageGuard,
     schema: {
       tags: ['Admin'],
       summary: 'Reset user password',
        security: [{ bearerAuth: [] }],
        params: {
          type: 'object',
          properties: { id: { type: 'string' } },
          required: ['id'],
          additionalProperties: false,
        },
        body: {
          type: 'object',
          properties: { newPassword: { type: 'string' } },
          additionalProperties: false,
        },
        response: {
          200: {
            type: 'object',
            properties: {
              userId: { type: 'string' },
              temporaryPassword: { type: 'string' },
            },
            required: ['userId', 'temporaryPassword'],
            additionalProperties: false,
          },
          400: errorResponseSchema,
          404: errorResponseSchema,
        },
      },
    },
    async (request, reply) => {
      const id = (request.params as any).id as string
      const parsed = userResetPasswordSchema.safeParse(request.body ?? {})
      if (!parsed.success) return reply.status(400).send({ message: 'Invalid request', issues: parsed.error.issues })

      const tenantId = request.auth!.tenantId
      const actorUserId = request.auth!.userId
      const isBranchAdmin = request.auth!.permissions.has(Permissions.AdminUsersManageBranch)

      const user = await db.user.findFirst({
        where: {
          id,
          tenantId,
          ...(isBranchAdmin && request.auth!.warehouseId ? { warehouseId: request.auth!.warehouseId } : {}),
        },
        select: { id: true, email: true },
      })
      if (!user) return reply.status(404).send({ message: 'User not found' })

      const tempPassword = parsed.data.newPassword ?? generateTempPassword()
      const passwordHash = await bcrypt.hash(tempPassword, 12)
      const now = new Date()

      await db.$transaction(async (tx) => {
        await tx.user.update({ where: { id }, data: { passwordHash, version: { increment: 1 }, createdBy: actorUserId } })
        await tx.refreshToken.updateMany({ where: { userId: id, revokedAt: null }, data: { revokedAt: now } })
      })

      await audit.append({
        tenantId,
        actorUserId,
        action: 'admin.user.password.reset',
        entityType: 'User',
        entityId: id,
        metadata: { targetEmail: user.email },
      })

      return reply.send({ userId: id, temporaryPassword: tempPassword })
    },
  )

  app.put(
    '/api/v1/admin/users/:id/warehouse',
    {
      preHandler: guard,
      schema: {
        tags: ['Admin'],
        summary: 'Set user warehouse (branch assignment)',
        security: [{ bearerAuth: [] }],
        params: {
          type: 'object',
          properties: { id: { type: 'string' } },
          required: ['id'],
          additionalProperties: false,
        },
        body: {
          type: 'object',
          properties: { warehouseId: { type: 'string', nullable: true } },
          required: ['warehouseId'],
          additionalProperties: false,
        },
        response: {
          200: userListItemSchema,
          400: errorResponseSchema,
          404: errorResponseSchema,
        },
      },
    },
    async (request, reply) => {
      const id = (request.params as any).id as string
      const parsed = userWarehouseUpdateSchema.safeParse(request.body)
      if (!parsed.success) return reply.status(400).send({ message: 'Invalid request', issues: parsed.error.issues })

      const tenantId = request.auth!.tenantId
      const actorUserId = request.auth!.userId

      const user = await db.user.findFirst({ where: { id, tenantId }, select: { id: true, email: true, warehouseId: true } })
      if (!user) return reply.status(404).send({ message: 'User not found' })

      let warehouseId: string | null = parsed.data.warehouseId ?? null
      if (warehouseId) {
        const wh = await db.warehouse.findFirst({
          where: { id: warehouseId, tenantId, isActive: true },
          select: { id: true, type: true },
        })
        if (!wh) return reply.status(400).send({ message: 'Warehouse invÃ¡lido' })
        const userRoles = await db.userRole.findMany({
          where: { userId: id },
          select: { role: { select: { code: true } } },
        })
        const roleCodes = new Set(userRoles.map((ur) => ur.role.code))
        if (roleCodes.has('PROVIDER_STAFF') && wh.type !== 'PROVIDER') {
          return reply.status(400).send({ message: 'El rol Encargado de Proveedor requiere un almacÃ©n de tipo PROVEEDOR' })
        }
      } else {
        // Clearing warehouse: disallow if user has PROVIDER_STAFF
        const userRoles = await db.userRole.findMany({
          where: { userId: id },
          select: { role: { select: { code: true } } },
        })
        const roleCodes = new Set(userRoles.map((ur) => ur.role.code))
        if (roleCodes.has('PROVIDER_STAFF')) {
          return reply.status(400).send({ message: 'El rol Encargado de Proveedor debe tener un almacÃ©n PROVEEDOR asignado' })
        }
      }

      const updated = await db.user.update({
        where: { id },
        data: { warehouseId, version: { increment: 1 }, createdBy: actorUserId },
        select: {
          id: true,
          email: true,
          fullName: true,
          isActive: true,
          createdAt: true,
          roles: { select: { role: { select: { id: true, code: true, name: true } } } },
        },
      })

      await audit.append({
        tenantId,
        actorUserId,
        action: 'admin.user.warehouse.update',
        entityType: 'User',
        entityId: id,
        before: { warehouseId: user.warehouseId },
        after: { warehouseId },
      })

      return reply.send({
        id: updated.id,
        email: updated.email,
        fullName: updated.fullName,
        isActive: updated.isActive,
        createdAt: updated.createdAt,
        roleIds: updated.roles.map((ur) => ur.role.id),
        roles: updated.roles.map((ur) => ur.role),
      })
    },
  )

  app.put(
    '/api/v1/admin/users/:id/roles',
    {
      preHandler: guard,
      schema: {
        tags: ['Admin'],
        summary: 'Replace user roles',
        security: [{ bearerAuth: [] }],
        params: {
          type: 'object',
          properties: { id: { type: 'string' } },
          required: ['id'],
          additionalProperties: false,
        },
        body: {
          type: 'object',
          properties: { roleIds: { type: 'array', items: { type: 'string' } } },
          required: ['roleIds'],
          additionalProperties: false,
        },
        response: {
          200: userListItemSchema,
          400: errorResponseSchema,
          404: errorResponseSchema,
        },
      },
    },
    async (request, reply) => {
      const id = (request.params as any).id as string
      const parsed = userRolesReplaceSchema.safeParse(request.body)
      if (!parsed.success) return reply.status(400).send({ message: 'Invalid request', issues: parsed.error.issues })

      const tenantId = request.auth!.tenantId
      const actorUserId = request.auth!.userId

      const user = await db.user.findFirst({ where: { id, tenantId }, select: { id: true, email: true } })
      if (!user) return reply.status(404).send({ message: 'User not found' })

      const updated = await db.$transaction(async (tx) => {
      const roles = await tx.role.findMany({
        where: { id: { in: parsed.data.roleIds }, tenantId },
        select: { id: true, code: true },
      })
      if (roles.length !== parsed.data.roleIds.length) {
        const err = new Error('One or more roles not found') as Error & { statusCode?: number }
        err.statusCode = 400
        throw err
      }
      const hasProviderStaff = roles.some((r) => r.code === 'PROVIDER_STAFF')
      if (hasProviderStaff) {
        const targetUser = await tx.user.findFirst({ where: { id, tenantId }, select: { warehouseId: true } })
        if (!targetUser?.warehouseId) {
          const err = new Error('El rol Encargado de Proveedor requiere que el usuario tenga un almacÃ©n PROVEEDOR asignado') as Error & { statusCode?: number }
          err.statusCode = 400
          throw err
        }
        const wh = await tx.warehouse.findFirst({ where: { id: targetUser.warehouseId, tenantId, isActive: true }, select: { type: true } })
        if (!wh || wh.type !== 'PROVIDER') {
          const err = new Error('El almacÃ©n asignado debe ser de tipo PROVEEDOR para el rol Encargado de Proveedor') as Error & { statusCode?: number }
          err.statusCode = 400
          throw err
        }
      }
      await tx.userRole.deleteMany({ where: { userId: id } })
      if (parsed.data.roleIds.length > 0) {
        await tx.userRole.createMany({ data: parsed.data.roleIds.map((rid) => ({ userId: id, roleId: rid })) })
      }

        return tx.user.findFirst({
          where: { id, tenantId },
          select: {
            id: true,
            email: true,
            fullName: true,
            isActive: true,
            createdAt: true,
            roles: { select: { roleId: true, role: { select: { id: true, code: true, name: true } } } },
          },
        })
      })

      if (!updated) return reply.status(404).send({ message: 'User not found' })

      const roleIds = updated.roles.map((r) => r.roleId)
      const roles = updated.roles.map((r) => r.role)

      await audit.append({
        tenantId,
        actorUserId,
        action: 'admin.user.roles.replace',
        entityType: 'User',
        entityId: id,
        after: { userId: id, roleIds: parsed.data.roleIds },
      })

      return reply.send({
        id: updated.id,
        email: updated.email,
        fullName: updated.fullName,
        isActive: updated.isActive,
        createdAt: updated.createdAt,
        roleIds,
        roles,
      })
    },
  )

  // Tenant branding (logo + colors + default theme)
  app.get(
    '/api/v1/admin/tenant/branding',
    {
      preHandler: guard,
      schema: {
        tags: ['Admin'],
        summary: 'Get tenant branding',
        security: [{ bearerAuth: [] }],
        response: {
          200: {
            type: 'object',
            properties: {
              tenantId: { type: 'string' },
              tenantName: { type: 'string' },
              logoUrl: { type: 'string', nullable: true },
              brandPrimary: { type: 'string', nullable: true },
              brandSecondary: { type: 'string', nullable: true },
              brandTertiary: { type: 'string', nullable: true },
              defaultTheme: { type: 'string' },
              currency: { type: 'string' },
              thousandSeparator: { type: 'string' },
              version: { type: 'integer' },
              updatedAt: { type: 'string', format: 'date-time' },
            },
            required: ['tenantId', 'tenantName', 'defaultTheme', 'currency', 'thousandSeparator', 'version', 'updatedAt'],
            additionalProperties: false,
          },
        },
      },
    },
    async (request, reply) => {
      const tenantId = request.auth!.tenantId

      let tenant: any
      try {
        tenant = await db.tenant.findFirst({
          where: { id: tenantId },
          select: {
            ...adminTenantBrandingBaseSelect,
            thousandSeparator: true,
          },
        })
      } catch (error) {
        if (!isMissingThousandSeparatorColumn(error)) throw error
        tenant = await db.tenant.findFirst({
          where: { id: tenantId },
          select: adminTenantBrandingBaseSelect,
        })
        tenant = tenant ? { ...tenant, thousandSeparator: '.' as const } : null
      }

      if (!tenant) {
        const err = new Error('Tenant not found') as Error & { statusCode?: number }
        err.statusCode = 404
        throw err
      }

      return reply.send({
        tenantId: tenant.id,
        tenantName: tenant.name,
        logoUrl: tenant.logoUrl,
        brandPrimary: tenant.brandPrimary,
        brandSecondary: tenant.brandSecondary,
        brandTertiary: tenant.brandTertiary,
        defaultTheme: tenant.defaultTheme,
        currency: tenant.currency,
        thousandSeparator: tenant.thousandSeparator,
        version: tenant.version,
        updatedAt: tenant.updatedAt.toISOString(),
      })
    },
  )

  app.put(
    '/api/v1/admin/tenant/branding',
    {
      preHandler: guard,
      schema: {
        tags: ['Admin'],
        summary: 'Update tenant branding',
        security: [{ bearerAuth: [] }],
        body: {
          type: 'object',
          properties: {
            logoUrl: { type: 'string', nullable: true },
            brandPrimary: { type: 'string', nullable: true },
            brandSecondary: { type: 'string', nullable: true },
            brandTertiary: { type: 'string', nullable: true },
            defaultTheme: { type: 'string' },
            currency: { type: 'string' },
            thousandSeparator: { type: 'string', enum: ['.', ',', ' '] },
          },
          additionalProperties: false,
        },
        response: {
          200: {
            type: 'object',
            properties: {
              tenantId: { type: 'string' },
              version: { type: 'integer' },
              updatedAt: { type: 'string', format: 'date-time' },
            },
            required: ['tenantId', 'version', 'updatedAt'],
            additionalProperties: false,
          },
          400: errorResponseSchema,
        },
      },
    },
    async (request, reply) => {
      const parsed = tenantBrandingUpdateSchema.safeParse(request.body)
      if (!parsed.success) return reply.status(400).send({ message: 'Invalid request', issues: parsed.error.issues })

      const tenantId = request.auth!.tenantId
      const actorUserId = request.auth!.userId

      let before: any
      try {
        before = await db.tenant.findFirst({
          where: { id: tenantId },
          select: {
            id: true,
            logoUrl: true,
            brandPrimary: true,
            brandSecondary: true,
            brandTertiary: true,
            defaultTheme: true,
            currency: true,
            thousandSeparator: true,
            version: true,
          },
        })
      } catch (error) {
        if (!isMissingThousandSeparatorColumn(error)) throw error
        before = await db.tenant.findFirst({
          where: { id: tenantId },
          select: {
            id: true,
            logoUrl: true,
            brandPrimary: true,
            brandSecondary: true,
            brandTertiary: true,
            defaultTheme: true,
            currency: true,
            version: true,
          },
        })
        before = before ? { ...before, thousandSeparator: '.' as const } : null
      }
      if (!before) {
        const err = new Error('Tenant not found') as Error & { statusCode?: number }
        err.statusCode = 404
        throw err
      }

      const updateData = {
        ...(parsed.data.logoUrl !== undefined ? { logoUrl: parsed.data.logoUrl } : {}),
        ...(parsed.data.brandPrimary !== undefined ? { brandPrimary: parsed.data.brandPrimary } : {}),
        ...(parsed.data.brandSecondary !== undefined ? { brandSecondary: parsed.data.brandSecondary } : {}),
        ...(parsed.data.brandTertiary !== undefined ? { brandTertiary: parsed.data.brandTertiary } : {}),
        ...(parsed.data.defaultTheme !== undefined ? { defaultTheme: parsed.data.defaultTheme as any } : {}),
        ...(parsed.data.currency !== undefined ? { currency: parsed.data.currency } : {}),
        ...(parsed.data.thousandSeparator !== undefined ? { thousandSeparator: parsed.data.thousandSeparator } : {}),
        version: { increment: 1 },
        createdBy: actorUserId,
      }

      let updated: any
      try {
        updated = await db.tenant.update({
          where: { id: tenantId },
          data: updateData,
          select: { id: true, version: true, updatedAt: true },
        })
      } catch (error) {
        if (!isMissingThousandSeparatorColumn(error)) throw error
        const { thousandSeparator: _ignoredThousandSeparator, ...fallbackUpdateData } = updateData
        updated = await db.tenant.update({
          where: { id: tenantId },
          data: fallbackUpdateData,
          select: { id: true, version: true, updatedAt: true },
        })
      }

      await audit.append({
        tenantId,
        actorUserId,
        action: 'admin.tenant.branding.update',
        entityType: 'Tenant',
        entityId: tenantId,
        before,
        after: { ...parsed.data, version: updated.version },
      })

      return reply.send({ tenantId: updated.id, version: updated.version, updatedAt: updated.updatedAt.toISOString() })
    },
  )

  app.post(
    '/api/v1/admin/tenant/branding/logo-upload',
    {
      preHandler: guard,
      schema: {
        tags: ['Admin'],
        summary: 'Create a presigned upload URL for the tenant logo',
        security: [{ bearerAuth: [] }],
        body: {
          type: 'object',
          properties: {
            fileName: { type: 'string' },
            contentType: { type: 'string' },
          },
          required: ['fileName', 'contentType'],
          additionalProperties: false,
        },
        response: {
          200: {
            type: 'object',
            properties: {
              uploadUrl: { type: 'string' },
              publicUrl: { type: 'string' },
              key: { type: 'string' },
              expiresInSeconds: { type: 'integer' },
              method: { type: 'string' },
            },
            required: ['uploadUrl', 'publicUrl', 'key', 'expiresInSeconds', 'method'],
            additionalProperties: false,
          },
          400: errorResponseSchema,
          500: errorResponseSchema,
        },
      },
    },
    async (request, reply) => {
      const parsed = tenantLogoPresignSchema.safeParse(request.body)
      if (!parsed.success) return reply.status(400).send({ message: 'Invalid request', issues: parsed.error.issues })

      const allowedContentTypes = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/svg+xml'])
      if (!allowedContentTypes.has(parsed.data.contentType)) {
        return reply.status(400).send({ message: 'Unsupported contentType' })
      }

      assertS3Configured(env)

      const tenantId = request.auth!.tenantId
      const ext = extFromFileName(parsed.data.fileName)
      const safeExt = ext && ext.length <= 8 ? ext : 'png'
      const rand = crypto.randomBytes(8).toString('hex')
      const key = `tenants/${tenantId}/branding/logo-${Date.now()}-${rand}.${safeExt}`

      const s3 = new S3Client({
        region: env.S3_REGION,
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

  // ─── Cross-Tenant Access (Multi-Brand) ──────────────────────────────────────

  // GET /api/v1/admin/users/:userId/tenant-access - List cross-tenant access for a user
  app.get('/api/v1/admin/users/:userId/tenant-access', { preHandler: guard }, async (request, reply) => {
    const tenantId = request.auth!.tenantId
    const userId = (request.params as any).userId as string

    const user = await db.user.findFirst({
      where: { id: userId, tenantId },
      select: { id: true },
    })
    if (!user) return reply.status(404).send({ message: 'Usuario no encontrado' })

    const items = await db.userTenantAccess.findMany({
      where: { userId },
      select: {
        tenantId: true,
        createdAt: true,
        tenant: { select: { id: true, name: true, logoUrl: true, isActive: true } },
      },
    })

    return reply.send({ items: items.map((i) => ({ ...i.tenant, grantedAt: i.createdAt })) })
  })

  // GET /api/v1/admin/group-tenants - List tenants in the same group as the current tenant
  app.get('/api/v1/admin/group-tenants', { preHandler: guard }, async (request, reply) => {
    const tenantId = request.auth!.tenantId

    let groupTenants: Array<{ id: string; name: string; logoUrl: string | null }> = []
    try {
      const membership = await db.tenantGroupMember.findUnique({
        where: { tenantId },
        select: {
          group: {
            select: {
              members: {
                select: {
                  tenant: { select: { id: true, name: true, logoUrl: true, isActive: true } },
                },
              },
            },
          },
        },
      })

      if (membership) {
        groupTenants = membership.group.members
          .filter((m) => m.tenant.isActive && m.tenant.id !== tenantId)
          .map((m) => ({ id: m.tenant.id, name: m.tenant.name, logoUrl: m.tenant.logoUrl }))
      }
    } catch {
      // Table may not exist yet
    }

    return reply.send({ items: groupTenants })
  })

  // PUT /api/v1/admin/users/:userId/tenant-access - Set cross-tenant access for a user
  app.put('/api/v1/admin/users/:userId/tenant-access', { preHandler: guard }, async (request, reply) => {
    const actor = request.auth!
    const tenantId = actor.tenantId
    const userId = (request.params as any).userId as string

    const bodySchema = z.object({
      tenantIds: z.array(uuidLike),
    })

    const parsed = bodySchema.safeParse(request.body)
    if (!parsed.success) return reply.status(400).send({ message: 'Invalid request', issues: parsed.error.issues })

    // Verify the user belongs to this tenant
    const user = await db.user.findFirst({
      where: { id: userId, tenantId },
      select: { id: true },
    })
    if (!user) return reply.status(404).send({ message: 'Usuario no encontrado' })

    // Verify that the target tenants are in the same group as the current tenant
    const membership = await db.tenantGroupMember.findUnique({
      where: { tenantId },
      select: {
        groupId: true,
        group: {
          select: {
            members: { select: { tenantId: true } },
          },
        },
      },
    })

    if (!membership) {
      return reply.status(400).send({ message: 'Tu empresa no pertenece a un grupo multi-marca' })
    }

    const allowedTenantIds = new Set(
      membership.group.members.map((m) => m.tenantId).filter((id) => id !== tenantId)
    )

    for (const tid of parsed.data.tenantIds) {
      if (!allowedTenantIds.has(tid)) {
        return reply.status(400).send({ message: `Tenant ${tid} no pertenece al mismo grupo` })
      }
    }

    // Replace existing cross-tenant access
    await db.$transaction(async (tx) => {
      // Remove existing cross-tenant access (only for tenants in this group, not the home tenant)
      await tx.userTenantAccess.deleteMany({
        where: { userId, tenantId: { in: Array.from(allowedTenantIds) } },
      })

      // Add new access entries
      for (const tid of parsed.data.tenantIds) {
        await tx.userTenantAccess.create({
          data: { userId, tenantId: tid, createdBy: actor.userId },
        })
      }
    })

    await audit.append({
      tenantId,
      actorUserId: actor.userId,
      action: 'admin.user.tenant_access.update',
      entityType: 'User',
      entityId: userId,
      metadata: { grantedTenantIds: parsed.data.tenantIds },
    })

    return reply.send({ ok: true })
  })
}
