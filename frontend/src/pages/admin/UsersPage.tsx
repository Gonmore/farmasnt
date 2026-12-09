import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { apiFetch } from '../../lib/api'
import { useAuth } from '../../providers/AuthProvider'
import { MainLayout, PageContainer, Button, Table, Loading, ErrorState, EmptyState, Modal, Input } from '../../components'
import { useNavigation } from '../../hooks'
import { usePermissions } from '../../hooks/usePermissions'
import { UserGroupIcon, PowerIcon, KeyIcon, PlusIcon, BuildingOffice2Icon } from '@heroicons/react/24/outline'

type AdminUserListItem = {
  id: string
  email: string
  fullName: string | null
  isActive: boolean
  createdAt: string
  roleIds?: string[]
  roles?: Array<{ id: string; code: string; name: string }>
  warehouseId?: string | null
  warehouse?: { id: string; code: string; name: string; type?: string } | null
}

type RolesResponse = { items: Array<{ id: string; code: string; name: string }> }

type WarehouseListItem = { id: string; code: string; name: string; city: string | null; type: string; isActive: boolean }

async function fetchUsers(token: string): Promise<{ items: AdminUserListItem[] }> {
  return apiFetch(`/api/v1/admin/users`, { token })
}

async function fetchRoles(token: string): Promise<RolesResponse> {
  return apiFetch(`/api/v1/admin/roles?take=50`, { token })
}

async function fetchWarehouses(token: string): Promise<{ items: WarehouseListItem[] }> {
  return apiFetch(`/api/v1/warehouses`, { token })
}

export function UsersPage() {
  const auth = useAuth()
  const perms = usePermissions()
  const navGroups = useNavigation()
  const qc = useQueryClient()

  const [createOpen, setCreateOpen] = useState(false)
  const [rolesOpen, setRolesOpen] = useState<{ open: boolean; userId: string; email: string } | null>(null)
  const [resetOpen, setResetOpen] = useState<{ open: boolean; userId: string; email: string } | null>(null)
  const [tempPassword, setTempPassword] = useState<string | null>(null)

  const [createEmail, setCreateEmail] = useState('')
  const [createPassword, setCreatePassword] = useState('')
  const [createFullName, setCreateFullName] = useState('')
  const [createRoleId, setCreateRoleId] = useState<string>('')
  const [createWarehouseId, setCreateWarehouseId] = useState<string>('')

  const [selectedRoleId, setSelectedRoleId] = useState<string>('')
  const [editWarehouseUser, setEditWarehouseUser] = useState<{ userId: string; email: string; warehouseId: string | null } | null>(null)

  const [tenantAccessOpen, setTenantAccessOpen] = useState<{ userId: string; email: string } | null>(null)
  const [tenantAccessIds, setTenantAccessIds] = useState<string[]>([])

  const usersQuery = useQuery({
    queryKey: ['admin-users'],
    queryFn: () => fetchUsers(auth.accessToken!),
    enabled: !!auth.accessToken,
  })

  const rolesQuery = useQuery({
    queryKey: ['admin-roles-mini'],
    queryFn: () => fetchRoles(auth.accessToken!),
    enabled: !!auth.accessToken,
  })

  const warehousesQuery = useQuery({
    queryKey: ['warehouses'],
    queryFn: () => fetchWarehouses(auth.accessToken!),
    enabled: !!auth.accessToken,
  })

  // Cross-tenant: group tenants available for this tenant's group
  const groupTenantsQuery = useQuery<{ items: Array<{ id: string; name: string; logoUrl: string | null }> }>({
    queryKey: ['admin', 'group-tenants'],
    queryFn: () => apiFetch('/api/v1/admin/group-tenants', { token: auth.accessToken! }),
    enabled: !!auth.accessToken,
  })

  // Cross-tenant: access for a specific user (loaded on demand)
  const userTenantAccessQuery = useQuery<{ items: Array<{ id: string; name: string }> }>({
    queryKey: ['admin', 'user-tenant-access', tenantAccessOpen?.userId],
    queryFn: () =>
      apiFetch(`/api/v1/admin/users/${encodeURIComponent(tenantAccessOpen!.userId)}/tenant-access`, {
        token: auth.accessToken!,
      }),
    enabled: !!tenantAccessOpen?.userId && !!auth.accessToken,
  })

  const saveTenantAccessMutation = useMutation({
    mutationFn: async ({ userId, tenantIds }: { userId: string; tenantIds: string[] }) => {
      return apiFetch(`/api/v1/admin/users/${encodeURIComponent(userId)}/tenant-access`, {
        method: 'PUT',
        token: auth.accessToken!,
        body: JSON.stringify({ tenantIds }),
      })
    },
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: ['admin', 'user-tenant-access'] })
      setTenantAccessOpen(null)
    },
  })

  const hasGroupTenants = (groupTenantsQuery.data?.items?.length ?? 0) > 0

  const isBranchAdminOnly = !perms.isTenantAdmin && !perms.isPlatformAdmin && perms.hasPermission('admin:users:manage-branch')
  const availableRoles = isBranchAdminOnly
    ? (rolesQuery.data?.items ?? []).filter((r) => r.code === 'BRANCH_SELLER')
    : (rolesQuery.data?.items ?? [])

  const createMutation = useMutation({
    mutationFn: async () => {
      const selectedRole = (rolesQuery.data?.items ?? []).find((r) => r.id === createRoleId)
      const isProviderStaff = selectedRole?.code === 'PROVIDER_STAFF'
      return apiFetch(`/api/v1/admin/users`, {
        method: 'POST',
        token: auth.accessToken!,
        body: JSON.stringify({
          email: createEmail,
          password: createPassword,
          fullName: createFullName.trim() ? createFullName.trim() : undefined,
          roleIds: createRoleId ? [createRoleId] : undefined,
          warehouseId: createWarehouseId || null,
        }),
      })
    },
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: ['admin-users'] })
      setCreateOpen(false)
      setCreateEmail('')
      setCreatePassword('')
      setCreateFullName('')
      setCreateRoleId('')
      setCreateWarehouseId('')
    },
  })

  const warehouseMutation = useMutation({
    mutationFn: async (input: { userId: string; warehouseId: string | null }) => {
      return apiFetch(`/api/v1/admin/users/${encodeURIComponent(input.userId)}/warehouse`, {
        method: 'PUT',
        token: auth.accessToken!,
        body: JSON.stringify({ warehouseId: input.warehouseId }),
      })
    },
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: ['admin-users'] })
      setEditWarehouseUser(null)
    },
  })

  const statusMutation = useMutation({
    mutationFn: async (input: { userId: string; isActive: boolean }) => {
      return apiFetch(`/api/v1/admin/users/${encodeURIComponent(input.userId)}/status`, {
        method: 'PATCH',
        token: auth.accessToken!,
        body: JSON.stringify({ isActive: input.isActive }),
      })
    },
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: ['admin-users'] })
    },
  })

  const resetMutation = useMutation({
    mutationFn: async (userId: string) => {
      return apiFetch<{ userId: string; temporaryPassword: string }>(
        `/api/v1/admin/users/${encodeURIComponent(userId)}/reset-password`,
        {
          method: 'POST',
          token: auth.accessToken!,
          body: JSON.stringify({}),
        },
      )
    },
    onSuccess: (data) => {
      setTempPassword(data.temporaryPassword)
    },
  })

  const rolesMutation = useMutation({
    mutationFn: async (input: { userId: string; roleIds: string[] }) => {
      return apiFetch(`/api/v1/admin/users/${encodeURIComponent(input.userId)}/roles`, {
        method: 'PUT',
        token: auth.accessToken!,
        body: JSON.stringify({ roleIds: input.roleIds }),
      })
    },
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: ['admin-users'] })
      setRolesOpen(null)
      setSelectedRoleId('')
    },
  })

  const hasGroupTenants = (groupTenantsQuery.data?.items?.length ?? 0) > 0

  const isBranchAdminOnly = !perms.isTenantAdmin && !perms.isPlatformAdmin && perms.hasPermission('admin:users:manage-branch')
  const availableRoles = isBranchAdminOnly
    ? (rolesQuery.data?.items ?? []).filter((r) => r.code === 'BRANCH_SELLER')
    : (rolesQuery.data?.items ?? [])

  const allWarehouses = (warehousesQuery.data?.items ?? []).filter((w) => w.isActive)
  const createSelectedRole = (rolesQuery.data?.items ?? []).find((r) => r.id === createRoleId)
  const createWarehouses = createSelectedRole?.code === 'PROVIDER_STAFF'
    ? allWarehouses.filter((w) => w.type === 'PROVIDER')
    : allWarehouses

  return (
    <MainLayout navGroups={navGroups}>
      <PageContainer title="Usuarios">
        <div className="mb-3 flex justify-end">
          <Button variant="primary" icon={<PlusIcon />} onClick={() => {
            setCreateOpen(true)
            if (isBranchAdminOnly) {
              const sellerRole = rolesQuery.data?.items?.find((r) => r.code === 'BRANCH_SELLER')
              if (sellerRole) setCreateRoleId(sellerRole.id)
            }
          }}>Crear usuario</Button>
        </div>

        <div className="rounded-lg border border-slate-200 bg-white dark:border-slate-700 dark:bg-slate-900">
          {usersQuery.isLoading && <Loading />}
          {usersQuery.error && <ErrorState message="Error al cargar usuarios" retry={usersQuery.refetch} />}
          {usersQuery.data && usersQuery.data.items.length === 0 && <EmptyState message="No hay usuarios" />}
          {usersQuery.data && usersQuery.data.items.length > 0 && (
            <Table
              columns={[
                { header: 'Email', accessor: (u) => u.email },
                { header: 'Nombre', accessor: (u) => u.fullName || '-' },
                { header: 'Estado', accessor: (u) => (u.isActive ? 'Activo' : 'Inactivo') },
                { header: 'Rol', accessor: (u) => (u.roles?.[0]?.name ?? (u.roleIds && u.roleIds.length > 0 ? 'Asignado' : '-')) },
                { header: 'Almacén', accessor: (u) => u.warehouse ? `${u.warehouse.code} — ${u.warehouse.name}` : '-' },
                {
                  header: 'Acciones',
                  className: 'text-center w-auto',
                  accessor: (u) => (
                    <div className="flex items-center justify-center gap-1">
                       <Button
                         variant="ghost"
                         size="sm"
                         icon={<UserGroupIcon className="w-4 h-4" />}
                         onClick={() => {
                           setRolesOpen({ open: true, userId: u.id, email: u.email })
                           setSelectedRoleId((u.roleIds ?? [])[0] ?? '')
                         }}
                         hidden={isBranchAdminOnly}
                       >
                         Roles
                       </Button>
                       {!isBranchAdminOnly && (
                         <Button
                           variant="ghost"
                           size="sm"
                           onClick={() => setEditWarehouseUser({ userId: u.id, email: u.email, warehouseId: u.warehouseId ?? null })}
                         >
                           Sucursal
                         </Button>
                       )}
                      <Button
                        variant="ghost"
                        size="sm"
                        icon={<PowerIcon className="w-4 h-4" />}
                        onClick={() => statusMutation.mutate({ userId: u.id, isActive: !u.isActive })}
                        disabled={statusMutation.isPending}
                      >
                        {u.isActive ? 'Desactivar' : 'Activar'}
                      </Button>
                      <Button
                        variant="ghost"
                        size="sm"
                        icon={<KeyIcon className="w-4 h-4" />}
                        onClick={() => {
                          setResetOpen({ open: true, userId: u.id, email: u.email })
                          setTempPassword(null)
                        }}
                      >
                        Reset
                      </Button>
                      {!isBranchAdminOnly && hasGroupTenants && (
                        <Button
                          variant="ghost"
                          size="sm"
                          icon={<BuildingOffice2Icon className="w-4 h-4" />}
                          onClick={() => {
                            setTenantAccessOpen({ userId: u.id, email: u.email })
                            setTenantAccessIds([])
                          }}
                        >
                          Empresas
                        </Button>
                      )}
                    </div>
                  ),
                },
              ]}
              data={usersQuery.data.items}
              keyExtractor={(u) => u.id}
            />
          )}
        </div>

        <Modal isOpen={createOpen} onClose={() => setCreateOpen(false)} title="Crear usuario">
          {isBranchAdminOnly && perms.warehouse && (
            <div className="mb-3 text-xs text-slate-600 dark:text-slate-400">
              Sucursal: <span className="font-medium">{perms.warehouse.code} â€” {perms.warehouse.name}</span>
              <span className="text-slate-400 dark:text-slate-500"> (el vendedor se asigna a esta sucursal)</span>
            </div>
          )}
          <form
            onSubmit={(e) => {
              e.preventDefault()
              createMutation.mutate()
            }}
            className="space-y-4"
          >
            <Input type="email" label="Email" value={createEmail} onChange={(e) => setCreateEmail(e.target.value)} required />
            <Input
              type="password"
              label="Contraseña"
              value={createPassword}
              onChange={(e) => setCreatePassword(e.target.value)}
              required
            />
            <Input
              type="text"
              label="Nombre (opcional)"
              value={createFullName}
              onChange={(e) => setCreateFullName(e.target.value)}
            />

            {!isBranchAdminOnly && (
              <div className="space-y-2">
                <label className="block text-sm font-medium text-slate-700 dark:text-slate-300">Almacén / Sucursal (opcional)</label>
                <select
                  className="w-full rounded border border-slate-300 bg-white p-2 text-sm dark:border-slate-600 dark:bg-slate-800"
                  value={createWarehouseId}
                  onChange={(e) => setCreateWarehouseId(e.target.value)}
                >
                  <option value="">Sin asignar</option>
                  {createWarehouses.map((w) => (
                    <option key={w.id} value={w.id}>
                      {w.code} — {w.name} ({w.type === 'PROVIDER' ? 'PROVEEDOR' : 'VENTAS'})
                    </option>
                  ))}
                </select>
                <p className="text-xs text-slate-500">Si eliges rol “Encargado de Proveedor”, debes seleccionar un almacén PROVEEDOR.</p>
              </div>
            )}

            <div className="space-y-2">
              <div className="text-sm font-medium text-slate-700 dark:text-slate-300">Roles</div>
              {rolesQuery.isLoading && <div className="text-sm text-slate-600 dark:text-slate-400">Cargando roles...</div>}
              {availableRoles.length ? (
                <div className="max-h-56 overflow-auto rounded border border-slate-200 p-2 dark:border-slate-700">
                  {availableRoles.map((r) => (
                    <label key={r.id} className="flex items-center gap-2 py-1 text-sm text-slate-800 dark:text-slate-200">
                      <input
                        type="radio"
                        name="createRole"
                        checked={createRoleId === r.id}
                        onChange={() => {
                          setCreateRoleId(r.id)
                          const role = availableRoles.find((x) => x.id === r.id)
                          if (role?.code !== 'PROVIDER_STAFF') setCreateWarehouseId('')
                        }}
                        disabled={isBranchAdminOnly}
                      />
                      <span>
                        {r.name} ({r.code})
                      </span>
                    </label>
                  ))}
                </div>
              ) : (
                <div className="text-sm text-slate-600 dark:text-slate-400">No hay roles</div>
              )}
              {isBranchAdminOnly && (
                <div className="text-xs text-slate-600 dark:text-slate-400">
                  Como administrador de sucursal, solo se pueden crear vendedores (BRANCH_SELLER) para su sucursal.
                </div>
              )}
            </div>

            {createMutation.error && (
              <div className="rounded bg-red-50 p-3 text-sm text-red-600 dark:bg-red-900/20 dark:text-red-400">
                {(createMutation.error as any)?.message ?? 'Error al crear usuario'}
              </div>
            )}

            <div className="flex justify-end gap-2">
              <Button variant="secondary" onClick={() => setCreateOpen(false)} disabled={createMutation.isPending}>
                Cancelar
              </Button>
              <Button type="submit" disabled={createMutation.isPending}>
                {createMutation.isPending ? 'Creando...' : 'Crear'}
              </Button>
            </div>
          </form>
        </Modal>

        <Modal
          isOpen={Boolean(rolesOpen?.open)}
          onClose={() => setRolesOpen(null)}
          title={rolesOpen ? `Roles: ${rolesOpen.email}` : 'Roles'}
        >
          <div className="space-y-4">
            <div className="max-h-72 overflow-auto rounded border border-slate-200 p-2 dark:border-slate-700">
              {(rolesQuery.data?.items ?? []).map((r) => (
                <label key={r.id} className="flex items-center gap-2 py-1 text-sm text-slate-800 dark:text-slate-200">
                  <input
                    type="radio"
                    name="editRole"
                    checked={selectedRoleId === r.id}
                    onChange={() => setSelectedRoleId(r.id)}
                  />
                  <span>
                    {r.name} ({r.code})
                  </span>
                </label>
              ))}
            </div>

            {rolesMutation.error && (
              <div className="rounded bg-red-50 p-3 text-sm text-red-600 dark:bg-red-900/20 dark:text-red-400">
                {(rolesMutation.error as any)?.message ?? 'Error al actualizar roles'}
              </div>
            )}

            <div className="flex justify-end gap-2">
              <Button variant="secondary" onClick={() => setRolesOpen(null)} disabled={rolesMutation.isPending}>
                Cancelar
              </Button>
              <Button
                onClick={() => rolesOpen && rolesMutation.mutate({ userId: rolesOpen.userId, roleIds: selectedRoleId ? [selectedRoleId] : [] })}
                disabled={rolesMutation.isPending}
              >
                Guardar
              </Button>
            </div>
          </div>
        </Modal>

        <Modal
          isOpen={Boolean(resetOpen?.open)}
          onClose={() => {
            setResetOpen(null)
            setTempPassword(null)
          }}
          title={resetOpen ? `Resetear contraseña: ${resetOpen.email}` : 'Resetear contraseña'}
        >
          <div className="space-y-4">
            <Button
              onClick={() => resetOpen && resetMutation.mutate(resetOpen.userId)}
              disabled={resetMutation.isPending}
            >
              {resetMutation.isPending ? 'Reseteando...' : 'Generar contraseña temporal'}
            </Button>

            {tempPassword && (
              <div className="rounded border border-slate-200 bg-slate-50 p-3 text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100">
                Contraseña temporal: <span className="font-mono">{tempPassword}</span>
              </div>
            )}

            {resetMutation.error && (
              <div className="rounded bg-red-50 p-3 text-sm text-red-600 dark:bg-red-900/20 dark:text-red-400">
                {(resetMutation.error as any)?.message ?? 'Error al resetear la contraseña'}
              </div>
            )}
          </div>
        </Modal>

        {/* Cross-Tenant Access Modal */}
        <Modal
          isOpen={!!tenantAccessOpen}
          onClose={() => setTenantAccessOpen(null)}
          title={tenantAccessOpen ? `Acceso multi-empresa: ${tenantAccessOpen.email}` : 'Acceso multi-empresa'}
        >
          <div className="space-y-4">
            <p className="text-sm text-slate-600 dark:text-slate-400">
              Seleccione las empresas del grupo a las que este usuario tendrá acceso.
              El usuario podrá cambiar entre empresas desde su menú de cuenta.
            </p>

            {userTenantAccessQuery.isLoading && <Loading />}

            {!userTenantAccessQuery.isLoading && (
              <div className="max-h-60 overflow-auto rounded border border-slate-200 p-2 dark:border-slate-700">
                {(groupTenantsQuery.data?.items ?? []).map((t) => {
                  const isChecked = tenantAccessIds.length > 0
                    ? tenantAccessIds.includes(t.id)
                    : (userTenantAccessQuery.data?.items ?? []).some((a) => a.id === t.id)
                  return (
                    <label key={t.id} className="flex items-center gap-2 py-1.5 text-sm text-slate-800 dark:text-slate-200">
                      <input
                        type="checkbox"
                        checked={isChecked}
                        onChange={() => {
                          const current = tenantAccessIds.length > 0
                            ? tenantAccessIds
                            : (userTenantAccessQuery.data?.items ?? []).map((a) => a.id)
                          setTenantAccessIds(
                            current.includes(t.id)
                              ? current.filter((x) => x !== t.id)
                              : [...current, t.id],
                          )
                        }}
                      />
                      <span className="flex items-center gap-1.5">
                        {t.logoUrl ? (
                          <img src={t.logoUrl} alt="" className="h-5 w-5 rounded object-contain" />
                        ) : (
                          <span className="flex h-5 w-5 items-center justify-center rounded bg-slate-200 text-[10px] font-bold dark:bg-slate-700">
                            {t.name.charAt(0)}
                          </span>
                        )}
                        {t.name}
                      </span>
                    </label>
                  )
                })}
              </div>
            )}

            {saveTenantAccessMutation.error && (
              <div className="rounded bg-red-50 p-3 text-sm text-red-600 dark:bg-red-900/20 dark:text-red-400">
                {(saveTenantAccessMutation.error as any)?.message ?? 'Error al guardar acceso'}
              </div>
            )}

            <div className="flex justify-end gap-2">
              <Button variant="secondary" onClick={() => setTenantAccessOpen(null)} disabled={saveTenantAccessMutation.isPending}>
                Cancelar
              </Button>
              <Button
                onClick={() => {
                  if (!tenantAccessOpen) return
                  const ids = tenantAccessIds.length > 0
                    ? tenantAccessIds
                    : (userTenantAccessQuery.data?.items ?? []).map((a) => a.id)
                  saveTenantAccessMutation.mutate({ userId: tenantAccessOpen.userId, tenantIds: ids })
                }}
                disabled={saveTenantAccessMutation.isPending}
              >
                {saveTenantAccessMutation.isPending ? 'Guardando...' : 'Guardar'}
              </Button>
            </div>
          </div>
        </Modal>
      </PageContainer>
    </MainLayout>
  )
}
