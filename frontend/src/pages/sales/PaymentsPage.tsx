import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { MainLayout, PageContainer, Button, Table, Loading, ErrorState, EmptyState, Badge, Modal, Input, Select, ImageUpload, PaginationCursor } from '../../components'
import { apiFetch } from '../../lib/api'
import { formatMoney } from '../../lib/numberFormat'
import { useNavigation, useCursorPagination, usePermissions } from '../../hooks'
import { useAuth } from '../../providers/AuthProvider'
import { useTenant } from '../../providers/TenantProvider'
import { EyeIcon, CheckCircleIcon, MagnifyingGlassIcon } from '@heroicons/react/24/outline'
import { exportReactNodeToPdf } from '../../lib/exportPdf'
import { exportToXlsx } from '../../lib/exportXlsx'
import { PaymentsMonthlyDocument } from '../../components/reports/PaymentsMonthlyDocument'

type PaymentStatus = 'DUE' | 'PAID' | 'ALL'

type PaymentListItem = {
  id: string
  number: string
  version: number
  customerId: string
  customerName: string
  customerDepartment: string | null
  paymentMode: string
  paymentReceiptType: string | null
  paymentReceiptRef: string | null
  paymentReceiptPhotoUrl: string | null
  paymentReceiptPhotoKey: string | null
  deliveryDate: string | null
  deliveredAt: string | null
  dueAt: string
  total: number
  paidAmount: number
  remaining: number
  paidAt: string | null
}

type PaymentsMonthlyGroup = {
  department: string | null
  totalReceived: number
  paymentCount: number
  orders: Array<{
    number: string
    customerId: string
    customerName: string
    customerDepartment: string | null
    paidAmount: number
    paidAt: string | null
    total: number
    remaining: number
    paymentMethod?: string | null
    paymentReceiptType?: string | null
    paymentReceiptRef?: string | null
    hasReceipt?: boolean
    paymentDate?: string | null
  }>
}

type PaymentsMonthlyResponse = {
  year: number
  month: number
  totalReceived: number
  groups: PaymentsMonthlyGroup[]
}

type ListResponse = { items: PaymentListItem[]; nextCursor: string | null }

type PaymentReceiptType = 'CASH' | 'TRANSFER_QR' | 'CHECK'
type PaymentProofUpload = { uploadUrl: string; publicUrl: string; key: string; method?: string }

function toLocalDateInputValue(d: Date): string {
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${y}-${m}-${day}`
}

type OrderPayment = {
  id: string
  amount: number
  paymentMode: string
  paymentReceiptType: string | null
  paymentReceiptRef: string | null
  paymentReceiptPhotoUrl: string | null
  paymentReceiptPhotoKey: string | null
  createdAt: string
  paidById: string | null
  paidByName: string | null
}

async function fetchOrderPayments(token: string, orderId: string): Promise<{ items: OrderPayment[] }> {
  return apiFetch(`/api/v1/sales/orders/${encodeURIComponent(orderId)}/payments`, { token })
}

function money(n: number): string {
  return formatMoney(n)
}

function daysUntil(dateIso: string): number {
  const target = new Date(dateIso).getTime()
  const now = Date.now()
  const msDay = 24 * 60 * 60 * 1000
  return Math.ceil((target - now) / msDay)
}

function paymentModeLabel(mode: string): string {
  const m = (mode ?? '').toUpperCase()
  if (m === 'CASH') return 'CONTADO'
  if (m.startsWith('CREDIT_')) return `CRÉDITO ${m.replace('CREDIT_', '')}D`
  return mode
}

async function fetchPayments(token: string, status: PaymentStatus, take: number, cursor?: string, q?: string): Promise<ListResponse> {
  const params = new URLSearchParams({ status, take: String(take) })
  if (cursor) params.append('cursor', cursor)
  if (q && q.trim()) params.append('q', q.trim())
  return apiFetch(`/api/v1/sales/payments?${params}`, { token })
}

async function fetchPaymentsMonthly(token: string, year: number, month: number): Promise<PaymentsMonthlyResponse> {
  return apiFetch(`/api/v1/sales/payments/monthly?year=${year}&month=${month}`, { token })
}

const currentMonth = new Date().getMonth() + 1
const currentYear = new Date().getFullYear()

async function markPaid(
  token: string,
  input: {
    id: string
    version: number
    paymentAmountType: 'TOTAL' | 'PARTIAL'
    amount?: number
    paymentReceiptType: PaymentReceiptType
    paymentReceiptRef?: string
    paymentReceiptPhotoUrl?: string
    paymentReceiptPhotoKey?: string
    paidAt?: string
  },
): Promise<void> {
  await apiFetch(`/api/v1/sales/payments/${encodeURIComponent(input.id)}/pay`, {
    token,
    method: 'POST',
    body: JSON.stringify({
      version: input.version,
      paymentAmountType: input.paymentAmountType,
      amount: input.amount,
      paymentReceiptType: input.paymentReceiptType,
      paymentReceiptRef: input.paymentReceiptRef,
      paymentReceiptPhotoUrl: input.paymentReceiptPhotoUrl,
      paymentReceiptPhotoKey: input.paymentReceiptPhotoKey,
      paidAt: input.paidAt,
    }),
  })
}

async function presignPaymentProof(token: string, file: File): Promise<PaymentProofUpload> {
  return apiFetch('/api/v1/sales/payments/proof-upload', {
    token,
    method: 'POST',
    body: JSON.stringify({ fileName: file.name, contentType: file.type }),
  })
}

export function PaymentsPage() {
  const auth = useAuth()
  const tenant = useTenant()
  const currency = tenant.branding?.currency || 'BOB'

  const navigate = useNavigate()
  const navGroups = useNavigation()
  const queryClient = useQueryClient()

  const [status, setStatus] = useState<PaymentStatus>('DUE')
  const [searchQuery, setSearchQuery] = useState('')
  const [appliedSearch, setAppliedSearch] = useState('')
  const take = 50
  const pag = useCursorPagination()
  const [payModalOpen, setPayModalOpen] = useState(false)
  const [payTarget, setPayTarget] = useState<PaymentListItem | null>(null)
  const [amountType, setAmountType] = useState<'TOTAL' | 'PARTIAL'>('TOTAL')
  const [partialAmount, setPartialAmount] = useState('')
  const [receiptType, setReceiptType] = useState<PaymentReceiptType>('CASH')
  const [receiptRef, setReceiptRef] = useState('')
  const [receiptPhoto, setReceiptPhoto] = useState<{ url: string; key: string } | null>(null)
  const [receiptFile, setReceiptFile] = useState<File | null>(null)
  const [receiptError, setReceiptError] = useState('')
  const [uploadingProof, setUploadingProof] = useState(false)
  const [paidAtInput, setPaidAtInput] = useState(() => toLocalDateInputValue(new Date()))
  const [paymentDetail, setPaymentDetail] = useState<PaymentListItem | null>(null)
  const [monthReportOpen, setMonthReportOpen] = useState(false)
  const [showMonthlyResult, setShowMonthlyResult] = useState(false)
  const [reportYear, setReportYear] = useState(currentYear)
  const [reportMonth, setReportMonth] = useState(currentMonth)

  const monthReportQuery = useQuery({
    queryKey: ['paymentsMonthly', reportYear, reportMonth],
    queryFn: () => fetchPaymentsMonthly(auth.accessToken!, reportYear, reportMonth),
    enabled: !!auth.accessToken && monthReportOpen,
    staleTime: 60_000,
  })

   const paymentsQuery = useQuery({
     queryKey: ['payments', status, take, pag.currentCursor, appliedSearch],
     queryFn: () => fetchPayments(auth.accessToken!, status, take, pag.currentCursor, appliedSearch || undefined),
     enabled: !!auth.accessToken,
   })

  const payMutation = useMutation({
    mutationFn: (vars: {
      id: string
      version: number
      paymentAmountType: 'TOTAL' | 'PARTIAL'
      amount?: number
      paymentReceiptType: PaymentReceiptType
      paymentReceiptRef?: string
      paymentReceiptPhotoUrl?: string
      paymentReceiptPhotoKey?: string
      paidAt?: string
    }) => markPaid(auth.accessToken!, vars),
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['payments'] }),
        queryClient.invalidateQueries({ queryKey: ['orders'] }),
      ])
      setPayModalOpen(false)
      setPayTarget(null)
      setAmountType('TOTAL')
      setPartialAmount('')
      setReceiptType('CASH')
      setReceiptRef('')
      setReceiptPhoto(null)
      setReceiptFile(null)
      setReceiptError('')
    },
    onError: (err: any) => {
      const msg = (err?.message as string | undefined) ?? 'No se pudo marcar como pagado'
      setReceiptError(msg)
    },
  })

  const items = paymentsQuery.data?.items ?? []

  const handleOpenPayModal = (p: PaymentListItem) => {
    setPayTarget(p)
    setAmountType('TOTAL')
    setPartialAmount('')
    setReceiptType('CASH')
    setReceiptRef('')
    setReceiptPhoto(null)
    setReceiptFile(null)
    setReceiptError('')
    setPaidAtInput(toLocalDateInputValue(new Date()))
    setPayModalOpen(true)
  }

  const handleSelectProof = (file: File) => {
    setReceiptFile(file)
    setReceiptPhoto(null)
    setReceiptError('')
  }

  return (
    <MainLayout navGroups={navGroups}>
      <PageContainer title="Pagos">
        <div className="mb-4">
          <form
            onSubmit={(e) => {
              e.preventDefault()
              setAppliedSearch(searchQuery.trim())
              pag.reset()
            }}
            className="flex gap-2 max-w-sm"
          >
            <Input
              placeholder="Buscar por cliente o número de orden..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="flex-1"
            />
            <Button variant="outline" icon={<MagnifyingGlassIcon />} type="submit" disabled={searchQuery.length === 0}>
              Buscar
            </Button>
          </form>
        </div>

        {/* Botones de filtro - segunda fila en móvil */}
        <div className="mb-4 flex flex-wrap items-center gap-2">
          <Button
            size="sm"
            variant={status === 'DUE' ? 'primary' : 'ghost'}
            onClick={() => {
              setStatus('DUE')
              pag.reset()
            }}
          >
            Por cobrar
          </Button>
          <Button
            size="sm"
            variant={status === 'PAID' ? 'primary' : 'ghost'}
            onClick={() => {
              setStatus('PAID')
              pag.reset()
            }}
          >
            Cobradas
          </Button>
          <div className="w-px self-stretch bg-slate-200 dark:bg-slate-700" />
          <Button
            size="sm"
            variant="outline"
            onClick={() => setMonthReportOpen(true)}
          >
            Pagos por mes
          </Button>
          <Button
            size="sm"
            variant={status === 'ALL' ? 'primary' : 'ghost'}
            onClick={() => {
              setStatus('ALL')
              pag.reset()
            }}
          >
            Ver todas
          </Button>
        </div>
        <div className="rounded-lg border border-slate-200 bg-white dark:border-slate-700 dark:bg-slate-900">
          {paymentsQuery.isLoading && <Loading />}
          {paymentsQuery.error && <ErrorState message="Error al cargar pagos" retry={paymentsQuery.refetch} />}
          {paymentsQuery.data && items.length === 0 && <EmptyState message="No hay pagos" />}

          {paymentsQuery.data && items.length > 0 && (
            <Table
              columns={[
                { header: 'Orden', accessor: (p) => p.number.split('-').pop() ?? p.number },
                {
                  header: 'Cliente',
                  accessor: (p) => p.customerName.length > 15 ? `${p.customerName.slice(0, 15)}...` : p.customerName,
                },
                {
                  header: 'Departamento',
                  accessor: (p) => p.customerDepartment ? p.customerDepartment.toUpperCase() : '-',
                },
                { header: 'Pago', accessor: (p) => <span className="truncate block" title={paymentModeLabel(p.paymentMode)}>{paymentModeLabel(p.paymentMode)}</span> },
                {
                  header: 'Cobro',
                  accessor: (p) => {
                    const d = daysUntil(p.dueAt)
                    const label = d < 0 ? `Hace ${Math.abs(d)}d` : d === 0 ? 'Hoy' : `En ${d}d`
                    return (
                      <div className="flex items-center gap-2">
                        <span>{new Date(p.dueAt).toLocaleDateString()}</span>
                        <Badge variant={d < 0 ? 'danger' : d === 0 ? 'warning' : 'default'}>{label}</Badge>
                      </div>
                    )
                  },
                },
                {
                  header: `Pagado / Debe (${currency})`,
                  accessor: (p) => {
                    const isPartial = p.paidAmount > 0 && p.remaining > 0
                    return (
                      <div className="space-y-1">
                        <div className="text-sm">
                          <span className="text-slate-600 dark:text-slate-400">Pagado:</span>{' '}
                          <span className="font-medium text-slate-900 dark:text-slate-100">{money(p.paidAmount)}</span>
                        </div>
                        <div className="text-sm">
                          <span className="text-slate-600 dark:text-slate-400">Debe:</span>{' '}
                          <span className="font-medium text-slate-900 dark:text-slate-100">{money(p.remaining)}</span>
                        </div>
                        {isPartial && <Badge variant="warning">PARCIAL</Badge>}
                      </div>
                    )
                  },
                },
                 {
                  header: 'Acciones',
                  className: 'text-center',
                  accessor: (p) => (
                    <div className="flex items-center justify-center gap-1">
                      <Button
                        variant="ghost"
                        size="sm"
                        icon={<EyeIcon className="w-4 h-4" />}
                        onClick={() => setPaymentDetail(p)}
                      >
                        <span className="hidden md:inline">Ver</span>
                      </Button>
                      {!p.paidAt && (
                        <Button
                          size="sm"
                          variant="success"
                          icon={<CheckCircleIcon className="w-4 h-4" />}
                          disabled={payMutation.isPending}
                          onClick={() => {
                            handleOpenPayModal(p)
                          }}
                        >
                          <span className="hidden md:inline">Confirmar Pago</span>
                        </Button>
                      )}
                    </div>
                  ),
                },
              ]}
              data={items}
              keyExtractor={(p) => p.id}
            />
          )}
          {paymentsQuery.data && items.length > 0 && (
            <PaginationCursor
              hasMore={!!paymentsQuery.data.nextCursor}
              onLoadMore={() => pag.goForward(paymentsQuery.data!.nextCursor)}
              loading={paymentsQuery.isFetching}
              currentCount={items.length}
              currentPage={pag.currentPage}
              maxPage={paymentsQuery.data.nextCursor ? pag.maxVisitedPage + 1 : pag.maxVisitedPage}
              take={take}
              canGoBack={pag.canGoBack}
              onGoBack={pag.goBack}
              onGoToStart={pag.goToStart}
              onGoToPage={(page) => pag.goToPage(page)}
            />
          )}
        </div>

        <Modal
          isOpen={payModalOpen}
          onClose={() => {
            if (payMutation.isPending) return
            setPayModalOpen(false)
            setPayTarget(null)
            setAmountType('TOTAL')
            setPartialAmount('')
            setReceiptType('CASH')
            setReceiptRef('')
            setReceiptPhoto(null)
            setReceiptError('')
          }}
          title={payTarget ? `Confirmar pago de ${payTarget.number}` : 'Confirmar pago'}
          maxWidth="lg"
          closeOnBackdropClick={false}
        >
          <div className="space-y-4">
            {payTarget && (
              <div className="rounded-md border border-slate-200 bg-slate-50 p-3 text-sm text-slate-700 dark:border-slate-700 dark:bg-slate-800/50 dark:text-slate-200">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>Total: <span className="font-semibold">{money(payTarget.total)} {currency}</span></div>
                  <div>Pagado: <span className="font-semibold">{money(payTarget.paidAmount)} {currency}</span></div>
                  <div>Pendiente: <span className="font-semibold">{money(payTarget.remaining)} {currency}</span></div>
                </div>
              </div>
            )}

            <Select
              label="Monto a cobrar"
              value={amountType}
              onChange={(e) => {
                const v = (e.target.value as any) as 'TOTAL' | 'PARTIAL'
                setAmountType(v)
                setReceiptError('')
                if (v === 'TOTAL') setPartialAmount('')
              }}
              options={[
                { value: 'TOTAL', label: 'Total' },
                { value: 'PARTIAL', label: 'Parcial' },
              ]}
              disabled={payMutation.isPending}
            />

            {amountType === 'PARTIAL' && (
              <Input
                label="Monto parcial"
                type="number"
                value={partialAmount}
                onChange={(e) => setPartialAmount(e.target.value)}
                placeholder={payTarget ? `Máx: ${money(payTarget.remaining)}` : '0.00'}
                disabled={payMutation.isPending}
              />
            )}

            <Select
              label="Tipo de pago"
              value={receiptType}
              onChange={(e) => setReceiptType(e.target.value as PaymentReceiptType)}
              options={[
                { value: 'CASH', label: 'En efectivo' },
                { value: 'TRANSFER_QR', label: 'Transferencia/QR' },
                { value: 'CHECK', label: 'Cheque' },
              ]}
              disabled={payMutation.isPending}
            />

            <Input
              label="Fecha de pago"
              type="date"
              value={paidAtInput}
              onChange={(e) => setPaidAtInput(e.target.value)}
              disabled={payMutation.isPending}
            />

            {(receiptType === 'TRANSFER_QR' || receiptType === 'CHECK') && (
              <div className="space-y-3">
                <Input
                  label={receiptType === 'CHECK' ? 'Número de cheque (opcional)' : 'Número de transacción (opcional)'}
                  value={receiptRef}
                  onChange={(e) => setReceiptRef(e.target.value)}
                  placeholder={receiptType === 'CHECK' ? 'Ej: 00012345' : 'Ej: 123456789'}
                  disabled={payMutation.isPending}
                />
                <div>
                  <div className="mb-2 text-sm font-medium text-slate-700 dark:text-slate-300">
                    {receiptType === 'CHECK' ? 'Foto o PDF del cheque (opcional)' : 'Foto o Captura (opcional)'}
                  </div>
                   <ImageUpload
                     mode="select"
                     accept="image/png,image/jpeg,image/webp,application/pdf"
                     currentImageUrl={receiptPhoto?.url ?? null}
                     currentFileType={receiptFile?.type === 'application/pdf' ? 'pdf' : 'image'}
                     fallbackUrl={receiptPhoto?.key ? `/api/v1/s3/get/${encodeURIComponent(receiptPhoto.key)}` : null}
                     onImageSelect={handleSelectProof}
                     onImageRemove={() => { setReceiptFile(null); setReceiptPhoto(null) }}
                     loading={uploadingProof}
                     disabled={payMutation.isPending || uploadingProof}
                   />
                </div>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  {receiptType === 'CHECK'
                    ? 'Debe ingresar el número de cheque o subir una imagen.'
                    : 'Debe ingresar numero de transaccion o subir una imagen.'}
                </p>
              </div>
            )}

            {receiptError && (
              <div className="rounded-md border border-red-200 bg-red-50 p-3 text-sm text-red-700 dark:border-red-900/50 dark:bg-red-900/20 dark:text-red-200">
                {receiptError}
              </div>
            )}

            <div className="flex items-center justify-end gap-2">
              <Button
                variant="secondary"
                onClick={() => {
                   if (payMutation.isPending) return
                   setPayModalOpen(false)
                   setPayTarget(null)
                   setAmountType('TOTAL')
                   setPartialAmount('')
                   setReceiptType('CASH')
                   setReceiptRef('')
                   setReceiptPhoto(null)
                   setReceiptFile(null)
                   setReceiptError('')
                   setUploadingProof(false)
                 }}
                disabled={payMutation.isPending}
              >
                Cancelar
              </Button>
               <Button
                 variant="primary"
                 loading={payMutation.isPending || uploadingProof}
                 disabled={!payTarget || payMutation.isPending}
                 onClick={async () => {
                   if (!payTarget || !auth.accessToken) return
                   if (!paidAtInput) {
                     setReceiptError('Ingrese la fecha de pago.')
                     return
                   }
                   const paidAtDate = new Date(`${paidAtInput}T12:00:00`)
                   if (Number.isNaN(paidAtDate.getTime())) {
                     setReceiptError('Fecha de pago inválida.')
                     return
                   }

                   const remaining = Number(payTarget.remaining)
                   const resolvedAmount = amountType === 'TOTAL' ? remaining : Number(partialAmount)
                   if (amountType === 'PARTIAL') {
                     if (!Number.isFinite(resolvedAmount) || resolvedAmount <= 0) {
                       setReceiptError('Ingresá un monto parcial válido.')
                       return
                     }
                     if (resolvedAmount > remaining + 1e-9) {
                       setReceiptError('El monto parcial excede el saldo pendiente.')
                       return
                     }
                   }

                   const needsProof = receiptType === 'TRANSFER_QR' || receiptType === 'CHECK'
                   const hasRef = receiptRef.trim().length > 0
                   const hasPhoto = !!receiptPhoto?.url || !!receiptFile
                   if (needsProof && !hasRef && !hasPhoto) {
                     setReceiptError(receiptType === 'CHECK'
                       ? 'Ingrese el número de cheque o suba una imagen/PDF.'
                       : 'Ingrese número de transacción o suba una imagen/PDF.')
                     return
                   }

                   setReceiptError('')

                   let photoUrl: string | undefined
                   let photoKey: string | undefined

                   if (receiptFile) {
                     setUploadingProof(true)
                     try {
                       const presign = await presignPaymentProof(auth.accessToken, receiptFile)
                       const res = await fetch(presign.uploadUrl, {
                         method: presign.method ?? 'PUT',
                         body: receiptFile,
                         headers: { 'Content-Type': receiptFile.type },
                       })
                       if (!res.ok) throw new Error('No se pudo subir el archivo')
                       photoUrl = presign.publicUrl
                       photoKey = presign.key
                     } catch (err: any) {
                       setReceiptError(err?.message ?? 'No se pudo subir el archivo')
                       setUploadingProof(false)
                       return
                     } finally {
                       setUploadingProof(false)
                     }
                   } else if (receiptPhoto?.url) {
                     photoUrl = receiptPhoto.url
                     photoKey = receiptPhoto.key
                   }

                   payMutation.mutate({
                     id: payTarget.id,
                     version: payTarget.version,
                     paymentAmountType: amountType,
                     ...(amountType === 'PARTIAL' ? { amount: resolvedAmount } : {}),
                     paymentReceiptType: receiptType,
                     paymentReceiptRef: receiptRef.trim() || undefined,
                     paymentReceiptPhotoUrl: photoUrl,
                     paymentReceiptPhotoKey: photoKey,
                     paidAt: paidAtDate.toISOString(),
                   })
                 }}
               >
                 Confirmar pago
               </Button>
            </div>
          </div>
         </Modal>

        {paymentDetail && (
          <PaymentDetailModal
            payment={paymentDetail}
            onClose={() => setPaymentDetail(null)}
            onNavigateToOrder={() => {
              setPaymentDetail(null)
              navigate(`/sales/orders/${encodeURIComponent(paymentDetail.id)}`)
            }}
          />
        )}

        <Modal
          isOpen={monthReportOpen}
          onClose={() => setMonthReportOpen(false)}
          title="Pagos por mes"
          maxWidth="md"
        >
          <div className="space-y-4">
            <div className="grid grid-cols-2 gap-4">
              <Select
                value={String(reportYear)}
                onChange={(e) => setReportYear(Number(e.target.value))}
                options={Array.from({ length: 5 }, (_, i) => {
                  const y = currentYear - 2 + i
                  return { value: String(y), label: String(y) }
                })}
              />
              <Select
                value={String(reportMonth)}
                onChange={(e) => setReportMonth(Number(e.target.value))}
                options={Array.from({ length: 12 }, (_, i) => {
                  const names = ['Enero', 'Febrero', 'Marzo', 'Abril', 'Mayo', 'Junio', 'Julio', 'Agosto', 'Septiembre', 'Octubre', 'Noviembre', 'Diciembre']
                  return { value: String(i + 1), label: names[i] }
                })}
              />
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <Button size="sm" variant="ghost" onClick={() => setMonthReportOpen(false)}>Cancelar</Button>
              <Button
                size="sm"
                variant="primary"
                onClick={async () => {
                  const data = await monthReportQuery.refetch()
                  if (data.data) setShowMonthlyResult(true)
                }}
                disabled={monthReportQuery.isLoading}
              >
                {monthReportQuery.isLoading ? 'Cargando...' : 'Generar'}
              </Button>
            </div>
          </div>
        </Modal>

        {showMonthlyResult && monthReportQuery.data && (
          <Modal
            isOpen={true}
            onClose={() => setShowMonthlyResult(false)}
            title={`Pagos ${monthName(reportMonth)} ${reportYear}`}
            maxWidth="6xl"
            actions={
              <>
                <Button size="sm" variant="ghost" onClick={() => setShowMonthlyResult(false)}>Cerrar</Button>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => {
                    const data = monthReportQuery.data
                    if (!data) return
                    const allOrders = data.groups.flatMap((g) => g.orders.map((o) => ({ ...o, dept: g.department })))
                    const rows = allOrders.map((o) => ({
                      Orden: o.number,
                      Cliente: o.customerName,
                      Departamento: (o.customerDepartment || o.dept || '-').toString().toUpperCase(),
                      Total: o.total,
                      Pagado: o.paidAmount,
                      Saldo: o.remaining,
                      'Método de pago': paymentMethodLabelShort(o.paymentMethod ?? o.paymentReceiptType),
                      'Fecha de pago': o.paymentDate ? new Date(o.paymentDate).toLocaleDateString('es-BO') : (o.paidAt ? new Date(o.paidAt).toLocaleDateString('es-BO') : '-'),
                      Comprobante: o.hasReceipt ? 'Sí' : 'No',
                      Estado: o.remaining === 0 ? 'COMPLETO' : 'PARCIAL',
                    }))
                    exportToXlsx(`pagos-mensuales-${data.year}-${data.month.toString().padStart(2, '0')}.xlsx`, [
                      { name: 'Detalle', rows },
                      {
                        name: 'Resumen',
                        rows: data.groups
                          .filter((g) => g.paymentCount > 0)
                          .sort((a, b) => b.totalReceived - a.totalReceived)
                          .map((g) => ({
                            Departamento: g.department ? g.department.toUpperCase() : '-',
                            'Total recibido': g.totalReceived,
                            '# Pagos': g.paymentCount,
                            Órdenes: g.orders.length,
                            '# Clientes': new Set(g.orders.map((x) => x.customerId)).size,
                          })),
                      },
                    ])
                  }}
                >
                  Exportar Excel
                </Button>
                <Button
                  size="sm"
                  variant="primary"
                  onClick={async () => {
                    const data = monthReportQuery.data
                    if (!data) return
                    await exportReactNodeToPdf(
                      <PaymentsMonthlyDocument
                        year={data.year}
                        month={data.month}
                        totalReceived={data.totalReceived}
                        groups={data.groups}
                        currency={currency}
                      />,
                      {
                        filename: `pagos-mensuales-${data.year}-${data.month.toString().padStart(2, '0')}.pdf`,
                        companyName: tenant?.branding?.tenantName ?? 'Empresa',
                        title: 'Pagos por mes',
                        subtitle: `${monthName(data.month)} ${data.year}`,
                        logoUrl: tenant?.branding?.logoUrl ?? undefined,
                        headerColor: '#3B82F6',
                        captureWidthPx: 1400,
                      },
                    )
                  }}
                >
                  Exportar PDF
                </Button>
              </>
            }
          >
            <MonthlyReportResult data={monthReportQuery.data} currency={currency} />
          </Modal>
        )}
      </PageContainer>
    </MainLayout>
  )
}

interface PaymentDetailModalProps {
  payment: PaymentListItem
  onClose: () => void
  onNavigateToOrder: () => void
}

function PaymentDetailModal({ payment, onClose, onNavigateToOrder }: PaymentDetailModalProps) {
  const auth = useAuth()
  const queryClient = useQueryClient()
  const { user } = usePermissions()
  const paymentsQuery = useQuery({
    queryKey: ['order-payments', payment.id],
    queryFn: () => fetchOrderPayments(auth.accessToken!, payment.id),
    enabled: !!auth.accessToken,
  })
  const payments = paymentsQuery.data?.items ?? []

  const [editingPaymentId, setEditingPaymentId] = useState<string | null>(null)
  const [editReceiptFile, setEditReceiptFile] = useState<File | null>(null)
  const [editReceiptError, setEditReceiptError] = useState('')
  const [uploadingReceipt, setUploadingReceipt] = useState(false)

  const updateReceiptMutation = useMutation({
    mutationFn: async (vars: {
      paymentId: string
      paymentReceiptType?: string | null
      paymentReceiptRef?: string | null
      paymentReceiptPhotoUrl?: string | null
      paymentReceiptPhotoKey?: string | null
    }) => {
      if (!auth.accessToken) throw new Error('No autenticado')
      const body: Record<string, unknown> = {}
      if (vars.paymentReceiptType !== undefined) body.paymentReceiptType = vars.paymentReceiptType
      if (vars.paymentReceiptRef !== undefined) body.paymentReceiptRef = vars.paymentReceiptRef
      if (vars.paymentReceiptPhotoUrl !== undefined) body.paymentReceiptPhotoUrl = vars.paymentReceiptPhotoUrl
      if (vars.paymentReceiptPhotoKey !== undefined) body.paymentReceiptPhotoKey = vars.paymentReceiptPhotoKey
      await apiFetch(`/api/v1/sales/orders/${encodeURIComponent(payment.id)}/payments/${encodeURIComponent(vars.paymentId)}/receipt`, {
        token: auth.accessToken,
        method: 'PATCH',
        body: JSON.stringify(body),
      })
    },
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ['order-payments', payment.id] })
      await queryClient.invalidateQueries({ queryKey: ['payments'] })
      setEditingPaymentId(null)
      setEditReceiptFile(null)
      setEditReceiptError('')
    },
    onError: (err: any) => {
      setEditReceiptError(err?.message ?? 'No se pudo actualizar el comprobante')
    },
  })

  const receiptTypeText = (rt: string | null) => {
    if (rt === 'CASH') return 'CONTADO'
    if (rt === 'TRANSFER_QR') return 'Transferencia / QR'
    if (rt === 'CHECK') return 'Cheque'
    return rt ?? '-'
  }

  const isPdfKey = (key: string) => key.toLowerCase().endsWith('.pdf')

  const handleStartEditReceipt = (p: OrderPayment) => {
    setEditingPaymentId(p.id)
    setEditReceiptFile(null)
    setEditReceiptError('')
  }

  const handleCancelEditReceipt = () => {
    setEditingPaymentId(null)
    setEditReceiptFile(null)
    setEditReceiptError('')
  }

  const handleSaveReceipt = async (p: OrderPayment) => {
    if (!auth.accessToken) return
    if (!editReceiptFile) {
      setEditReceiptError('Seleccione una imagen o PDF para reemplazar el comprobante.')
      return
    }
    setEditReceiptError('')
    setUploadingReceipt(true)
    try {
      const presign = await presignPaymentProof(auth.accessToken, editReceiptFile)
      const res = await fetch(presign.uploadUrl, {
        method: presign.method ?? 'PUT',
        body: editReceiptFile,
        headers: { 'Content-Type': editReceiptFile.type },
      })
      if (!res.ok) throw new Error('No se pudo subir el archivo')
      await updateReceiptMutation.mutateAsync({
        paymentId: p.id,
        paymentReceiptPhotoUrl: presign.publicUrl,
        paymentReceiptPhotoKey: presign.key,
      })
    } catch (err: any) {
      setEditReceiptError(err?.message ?? 'No se pudo reemplazar el comprobante')
    } finally {
      setUploadingReceipt(false)
    }
  }

  return (
    <Modal
      isOpen={true}
      onClose={onClose}
      title={`Orden ${payment.number} - Detalle de pagos`}
      maxWidth="3xl"
      actions={
        <>
          <Button variant="secondary" onClick={onClose}>Cerrar</Button>
          <Button variant="primary" onClick={onNavigateToOrder}>Ver orden de venta</Button>
        </>
      }
    >
      <div className="space-y-4 text-sm">
        <div className="grid gap-2 md:grid-cols-2">
          <div><strong>Estado:</strong> {payment.paidAt ? 'PAGADO' : 'PENDIENTE'}</div>
          <div><strong>Cliente:</strong> {payment.customerName}{payment.customerDepartment ? ` (${payment.customerDepartment.toUpperCase()})` : ''}</div>
          <div><strong>Fecha de vencimiento:</strong> {new Date(payment.dueAt).toLocaleDateString()}</div>
          <div><strong>Monto total:</strong> {formatMoney(payment.total)}</div>
          <div><strong>Total pagado:</strong> {formatMoney(payment.paidAmount)}</div>
          <div><strong>Saldo pendiente:</strong> {formatMoney(payment.remaining)}</div>
          {payment.paidAt && payment.remaining === 0 && (
            <div><strong>Tipo de pago:</strong> <Badge variant="success">COMPLETO</Badge></div>
          )}
          {payment.paidAt && payment.remaining > 0 && (
            <div><strong>Tipo de pago:</strong> <Badge variant="warning">PARCIAL</Badge></div>
          )}
        </div>

        <div className="border-t border-slate-200 dark:border-slate-700 pt-3">
          <div className="font-semibold text-slate-700 dark:text-slate-300 mb-2">Historial de pagos</div>
          {payments.length === 0 ? (
            <div className="text-slate-500 dark:text-slate-400">No hay pagos registrados.</div>
          ) : (
            <div className="space-y-4">
              {payments.map((p, idx) => {
                const key = p.paymentReceiptPhotoKey
                const hasReceipt = !!key
                const isPdf = hasReceipt && key && isPdfKey(key)
                const displayUrl = p.paymentReceiptPhotoUrl
                  ? p.paymentReceiptPhotoUrl
                  : hasReceipt && key
                    ? `/api/v1/s3/get/${encodeURIComponent(key)}`
                    : null
                return (
                  <div key={p.id} className="rounded-lg border border-slate-200 dark:border-slate-700 p-3">
                    <div className="flex items-center justify-between">
                      <div className="font-medium">Pago #{idx + 1}</div>
                      <Badge variant={p.paymentReceiptType ? 'default' : 'info'}>
                        {formatMoney(p.amount)}
                      </Badge>
                    </div>
                    <div className="grid gap-1 mt-2 md:grid-cols-2 text-xs">
                      <div><strong>Fecha:</strong> {new Date(p.createdAt).toLocaleString()}</div>
                      {p.paidByName && <div><strong>Pagado por:</strong> {p.paidByName}</div>}
                      <div><strong>Tipo:</strong> {receiptTypeText(p.paymentReceiptType)}</div>
                      {p.paymentReceiptRef && <div><strong>Referencia:</strong> {p.paymentReceiptRef}</div>}
                    </div>
                    {hasReceipt && displayUrl && editingPaymentId !== p.id && (
                      <div className="mt-2">
                        <div className="mb-1 text-xs font-medium text-slate-600 dark:text-slate-400">
                          Comprobante: {isPdf ? 'PDF' : 'Imagen'}
                        </div>
                        <div className="flex items-center justify-center rounded-lg border border-slate-300 dark:border-slate-600 bg-slate-50 dark:bg-slate-800 min-h-40">
                          {isPdf ? (
                            <iframe src={displayUrl} title="Comprobante PDF" className="h-60 w-full rounded" />
                          ) : (
                            <img src={displayUrl} alt="Comprobante" className="max-h-60 max-w-full object-contain" />
                          )}
                        </div>
                        {p.paymentReceiptPhotoUrl && (
                          <div className="mt-1 text-center">
                            <a
                              href={p.paymentReceiptPhotoUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="text-xs text-blue-600 dark:text-blue-400 hover:underline"
                            >
                              Abrir en nueva pestaña
                            </a>
                          </div>
                        )}
                        {user?.id && p.paidById && user.id === p.paidById && (
                          <div className="mt-2 flex justify-center">
                            <Button
                              size="sm"
                              variant="outline"
                              onClick={() => handleStartEditReceipt(p)}
                              disabled={uploadingReceipt || updateReceiptMutation.isPending}
                            >
                              Reemplazar comprobante
                            </Button>
                          </div>
                        )}
                      </div>
                    )}
                    {hasReceipt && editingPaymentId === p.id && (
                      <div className="mt-2 space-y-2 rounded-lg border border-amber-200 bg-amber-50 p-3 dark:border-amber-900/50 dark:bg-amber-900/20">
                        <div className="text-xs font-medium text-slate-700 dark:text-slate-300">
                          Reemplazar comprobante (solo tú puedes hacerlo)
                        </div>
                        <ImageUpload
                          mode="select"
                          accept="image/png,image/jpeg,image/webp,application/pdf"
                          currentImageUrl={null}
                          currentFileType={editReceiptFile?.type === 'application/pdf' ? 'pdf' : 'image'}
                          onImageSelect={(file) => {
                            setEditReceiptFile(file)
                            setEditReceiptError('')
                          }}
                          onImageRemove={() => {
                            setEditReceiptFile(null)
                          }}
                          loading={uploadingReceipt}
                          disabled={uploadingReceipt || updateReceiptMutation.isPending}
                        />
                        {editReceiptError && (
                          <div className="text-xs text-red-600 dark:text-red-300">{editReceiptError}</div>
                        )}
                        <div className="flex justify-end gap-2">
                          <Button size="sm" variant="ghost" onClick={handleCancelEditReceipt} disabled={uploadingReceipt || updateReceiptMutation.isPending}>
                            Cancelar
                          </Button>
                          <Button
                            size="sm"
                            variant="primary"
                            loading={uploadingReceipt || updateReceiptMutation.isPending}
                            onClick={() => void handleSaveReceipt(p)}
                          >
                            Guardar nuevo comprobante
                          </Button>
                        </div>
                      </div>
                    )}
                    {!hasReceipt && user?.id && p.paidById && user.id === p.paidById && editingPaymentId !== p.id && (
                      <div className="mt-2 flex justify-center">
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => handleStartEditReceipt(p)}
                          disabled={uploadingReceipt || updateReceiptMutation.isPending}
                        >
                          Agregar comprobante
                        </Button>
                      </div>
                    )}
                    {!hasReceipt && editingPaymentId === p.id && (
                      <div className="mt-2 space-y-2 rounded-lg border border-amber-200 bg-amber-50 p-3 dark:border-amber-900/50 dark:bg-amber-900/20">
                        <div className="text-xs font-medium text-slate-700 dark:text-slate-300">
                          Agregar comprobante (solo tú puedes hacerlo)
                        </div>
                        <ImageUpload
                          mode="select"
                          accept="image/png,image/jpeg,image/webp,application/pdf"
                          currentImageUrl={null}
                          currentFileType={editReceiptFile?.type === 'application/pdf' ? 'pdf' : 'image'}
                          onImageSelect={(file) => {
                            setEditReceiptFile(file)
                            setEditReceiptError('')
                          }}
                          onImageRemove={() => {
                            setEditReceiptFile(null)
                          }}
                          loading={uploadingReceipt}
                          disabled={uploadingReceipt || updateReceiptMutation.isPending}
                        />
                        {editReceiptError && (
                          <div className="text-xs text-red-600 dark:text-red-300">{editReceiptError}</div>
                        )}
                        <div className="flex justify-end gap-2">
                          <Button size="sm" variant="ghost" onClick={handleCancelEditReceipt} disabled={uploadingReceipt || updateReceiptMutation.isPending}>
                            Cancelar
                          </Button>
                          <Button
                            size="sm"
                            variant="primary"
                            loading={uploadingReceipt || updateReceiptMutation.isPending}
                            onClick={() => void handleSaveReceipt(p)}
                          >
                            Guardar comprobante
                          </Button>
                        </div>
                      </div>
                    )}
                  </div>
                )
              })}
            </div>
          )}
        </div>
      </div>
    </Modal>
  )
}

function paymentMethodLabelShort(m?: string | null): string {
  if (!m) return '-'
  const u = String(m).toUpperCase()
  if (u === 'CASH') return 'En efectivo'
  if (u === 'TRANSFER_QR') return 'Transferencia/QR'
  if (u === 'CHECK') return 'Cheque'
  return m
}

function monthName(month: number): string {
  const names = ['Enero', 'Febrero', 'Marzo', 'Abril', 'Mayo', 'Junio', 'Julio', 'Agosto', 'Septiembre', 'Octubre', 'Noviembre', 'Diciembre']
  return names[month - 1] ?? String(month)
}

function MonthlyReportResult({ data, currency }: { data: PaymentsMonthlyResponse; currency: string }) {
  const departmentCount = data.groups.filter((g) => g.paymentCount > 0).length
  const allOrders = data.groups
    .flatMap((g) => g.orders.map((o) => ({ ...o, dept: g.department })))
    .sort((a, b) => (b.paymentDate ?? b.paidAt ?? '0').localeCompare(a.paymentDate ?? a.paidAt ?? '0'))

  return (
    <div className="space-y-6 text-sm">
      <div className="grid grid-cols-2 gap-4">
        <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 text-center dark:border-slate-700 dark:bg-slate-800">
          <div className="text-xs font-semibold text-slate-500 uppercase dark:text-slate-400">Total recibido</div>
          <div className="mt-1 text-2xl font-bold text-emerald-700">{formatMoney(data.totalReceived)} {currency}</div>
        </div>
        <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 text-center dark:border-slate-700 dark:bg-slate-800">
          <div className="text-xs font-semibold text-slate-500 uppercase dark:text-slate-400">Departamentos con pagos</div>
          <div className="mt-1 text-2xl font-bold text-blue-700">{departmentCount}</div>
        </div>
      </div>

      <div>
        <div className="mb-2 text-xs font-semibold uppercase tracking-wider text-slate-500">Resumen por departamento</div>
        <div className="overflow-x-auto rounded-lg border border-slate-200 dark:border-slate-700">
          <table className="min-w-full text-sm">
            <thead className="bg-slate-50 dark:bg-slate-800">
              <tr>
                <th className="px-3 py-2 text-left font-semibold text-slate-700 dark:text-slate-300">Departamento</th>
                <th className="px-3 py-2 text-right font-semibold text-slate-700 dark:text-slate-300">Total recibido</th>
                <th className="px-3 py-2 text-right font-semibold text-slate-700 dark:text-slate-300"># Pagos</th>
                <th className="px-3 py-2 text-right font-semibold text-slate-700 dark:text-slate-300">Órdenes</th>
                <th className="px-3 py-2 text-right font-semibold text-slate-700 dark:text-slate-300"># Clientes</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 dark:divide-slate-700">
              {data.groups
                .filter((g) => g.paymentCount > 0)
                .sort((a, b) => b.totalReceived - a.totalReceived)
                .map((g) => {
                  const uniqueCustomers = new Set(g.orders.map((o) => o.customerId)).size
                  return (
                    <tr key={g.department ?? '__null__'}>
                      <td className="px-3 py-2 font-medium text-slate-900 dark:text-slate-200">{g.department ? g.department.toUpperCase() : '-'}</td>
                      <td className="px-3 py-2 text-right font-medium text-emerald-700">{formatMoney(g.totalReceived)} {currency}</td>
                      <td className="px-3 py-2 text-right text-slate-700 dark:text-slate-300">{g.paymentCount}</td>
                      <td className="px-3 py-2 text-right text-slate-700 dark:text-slate-300">{g.orders.length}</td>
                      <td className="px-3 py-2 text-right text-slate-700 dark:text-slate-300">{uniqueCustomers}</td>
                    </tr>
                  )
                })}
            </tbody>
          </table>
        </div>
      </div>

      <div>
        <div className="mb-2 text-xs font-semibold uppercase tracking-wider text-slate-500">Detalle de órdenes pagadas</div>
        <div className="overflow-x-auto rounded-lg border border-slate-200 dark:border-slate-700">
          <table className="min-w-full text-sm">
            <thead className="bg-slate-50 dark:bg-slate-800">
              <tr>
                <th className="px-2 py-2 text-left font-semibold text-slate-700 dark:text-slate-300">Orden</th>
                <th className="px-2 py-2 text-left font-semibold text-slate-700 dark:text-slate-300">Cliente</th>
                <th className="px-2 py-2 text-left font-semibold text-slate-700 dark:text-slate-300">Depto.</th>
                <th className="px-2 py-2 text-right font-semibold text-slate-700 dark:text-slate-300">Total</th>
                <th className="px-2 py-2 text-right font-semibold text-slate-700 dark:text-slate-300">Pagado</th>
                <th className="px-2 py-2 text-right font-semibold text-slate-700 dark:text-slate-300">Saldo</th>
                <th className="px-2 py-2 text-left font-semibold text-slate-700 dark:text-slate-300">Método</th>
                <th className="px-2 py-2 text-left font-semibold text-slate-700 dark:text-slate-300">Fecha pago</th>
                <th className="px-2 py-2 text-center font-semibold text-slate-700 dark:text-slate-300">Comprobante</th>
                <th className="px-2 py-2 text-left font-semibold text-slate-700 dark:text-slate-300">Estado</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 dark:divide-slate-700">
              {allOrders.map((o, idx) => (
                <tr key={`${o.number}-${idx}`}>
                  <td className="px-2 py-2 font-mono text-xs text-slate-900 dark:text-slate-200">{o.number}</td>
                  <td className="px-2 py-2 text-slate-900 dark:text-slate-200">{o.customerName}</td>
                  <td className="px-2 py-2 text-slate-600 dark:text-slate-400">{(o.customerDepartment || o.dept || '-').toString().toUpperCase()}</td>
                  <td className="px-2 py-2 text-right text-slate-600 dark:text-slate-400">{formatMoney(o.total)}</td>
                  <td className="px-2 py-2 text-right font-medium text-emerald-700">{formatMoney(o.paidAmount)}</td>
                  <td className="px-2 py-2 text-right text-slate-600 dark:text-slate-400">{formatMoney(o.remaining)}</td>
                  <td className="px-2 py-2 text-slate-700 dark:text-slate-300">{paymentMethodLabelShort(o.paymentMethod ?? o.paymentReceiptType)}</td>
                  <td className="px-2 py-2 text-slate-600 dark:text-slate-400">{o.paymentDate ? new Date(o.paymentDate).toLocaleDateString('es-BO') : (o.paidAt ? new Date(o.paidAt).toLocaleDateString('es-BO') : '-')}</td>
                  <td className="px-2 py-2 text-center text-slate-600 dark:text-slate-400">{o.hasReceipt ? 'Sí' : 'No'}</td>
                  <td className="px-2 py-2 text-slate-600 dark:text-slate-400">{o.remaining === 0 ? 'COMPLETO' : 'PARCIAL'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  )
}