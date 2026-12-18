import { Cell, Pie, PieChart } from 'recharts'
import { ExportLegend } from './ExportLegend'
import { getChartColor } from './chartTheme'
import { formatInteger, formatMoney } from '../../lib/numberFormat'

export type SalesByDepartmentDocumentItem = {
  department: string
  ordersCount: number
  quantity: number
  amount: number
  paidOrdersCount?: number
  lastPaidAt?: string | null
  paymentModes?: string | null
  hasAnyReceipt?: boolean
  hasPartial?: boolean
  lastReceiptPhotoUrl?: string | null
}

export type SalesByDepartmentDocumentOrder = {
  id: string
  number: string
  status: string
  customerName: string
  total: number
  paidAmount?: number
  createdAt: string
  deliveredAt: string | null
  paidAt: string | null
  lastPaymentAt?: string | null
  paymentMethod?: string | null
  paymentReceiptType?: string | null
  paymentReceiptPhotoUrl?: string | null
}

export type SalesByDepartmentDocumentDetail = {
  department: string
  orders: SalesByDepartmentDocumentOrder[]
}

type SalesByDepartmentDocumentProps = {
  title: string
  from: string
  to: string
  currency: string
  statusLabel: string
  items: SalesByDepartmentDocumentItem[]
  details: SalesByDepartmentDocumentDetail[]
}

function money(n: number): string {
  return formatMoney(n)
}

function orderStatusLabel(status: string): string {
  if (status === 'DRAFT') return 'BORRADOR'
  if (status === 'CONFIRMED') return 'CONFIRMADO'
  if (status === 'FULFILLED') return 'ENTREGADO'
  if (status === 'CANCELLED') return 'ANULADO'
  return status
}

function paymentModeShort(m?: string | null): string {
  if (!m || !m.trim()) return '-'
  const parts = m.split(',').map((s) => s.trim().toUpperCase())
  const labels = parts.map((p) => {
    if (p === 'CASH') return 'Efectivo'
    if (p === 'TRANSFER_QR') return 'Transfer./QR'
    if (p === 'CHECK') return 'Cheque'
    return p
  })
  return labels.join(', ')
}

export function SalesByDepartmentDocument({ title, from, to, currency, statusLabel, items, details }: SalesByDepartmentDocumentProps) {
  const totalAmount = items.reduce((sum, item) => sum + item.amount, 0)
  const totalOrders = items.reduce((sum, item) => sum + item.ordersCount, 0)
  const totalQuantity = items.reduce((sum, item) => sum + item.quantity, 0)
  const leadDepartment = items[0]
  const chartItems = items.slice(0, 8)
  const chartLegendItems = chartItems.map((item, idx) => ({ label: item.department, color: getChartColor(idx, 'rainbow') }))

  return (
    <div className="mx-auto w-[1200px] bg-white px-10 py-8 text-slate-900">
      <div className="mb-6 rounded-2xl border border-slate-200 bg-slate-50 px-6 py-5">
        <div className="text-2xl font-bold tracking-tight">{title}</div>
        <div className="mt-2 text-sm text-slate-600">Periodo: {from} a {to}</div>
        <div className="text-sm text-slate-600">Estado considerado: {statusLabel}</div>
      </div>

      <div className="mb-8 grid grid-cols-4 gap-4">
        <div className="rounded-xl border border-slate-200 bg-white px-4 py-4">
          <div className="text-xs font-semibold uppercase tracking-wider text-slate-500">Departamentos activos</div>
          <div className="mt-2 text-3xl font-bold">{items.length}</div>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white px-4 py-4">
          <div className="text-xs font-semibold uppercase tracking-wider text-slate-500">Departamento lider</div>
          <div className="mt-2 text-xl font-bold">{leadDepartment?.department ?? '-'}</div>
          <div className="mt-1 text-sm text-slate-600">{money(leadDepartment?.amount ?? 0)} {currency}</div>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white px-4 py-4">
          <div className="text-xs font-semibold uppercase tracking-wider text-slate-500">Facturacion total</div>
          <div className="mt-2 text-3xl font-bold text-emerald-700">{money(totalAmount)}</div>
          <div className="mt-1 text-sm text-slate-600">{currency}</div>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white px-4 py-4">
          <div className="text-xs font-semibold uppercase tracking-wider text-slate-500">Volumen total</div>
          <div className="mt-2 text-3xl font-bold">{formatInteger(totalQuantity)}</div>
          <div className="mt-1 text-sm text-slate-600">{formatInteger(totalOrders)} ordenes</div>
        </div>
      </div>

      <div className="mb-8 grid grid-cols-[520px_minmax(0,1fr)] gap-6">
        <div className="rounded-2xl border border-slate-200 bg-white px-4 py-5">
          <div className="mb-4 text-sm font-semibold uppercase tracking-wider text-slate-600">Distribucion por departamento</div>
            <div className="flex justify-center">
            <PieChart width={460} height={320}>
              <Pie
                data={chartItems.map((item) => ({ name: item.department, value: item.amount }))}
                dataKey="value"
                nameKey="name"
                cx={180}
                cy={145}
                innerRadius={55}
                outerRadius={115}
                paddingAngle={3}
                labelLine={false}
                isAnimationActive={false}
              >
                {chartItems.map((_, idx) => (
                  <Cell key={idx} fill={getChartColor(idx, 'rainbow')} />
                ))}
              </Pie>
            </PieChart>
          </div>
          <ExportLegend items={chartLegendItems} className="mt-3 grid grid-cols-2 gap-x-4 gap-y-2 text-sm text-slate-700" />
        </div>

          <div className="rounded-2xl border border-slate-200 bg-white px-4 py-5">
          <div className="mb-4 text-sm font-semibold uppercase tracking-wider text-slate-600">Ranking de departamentos</div>
            <table className="w-full table-fixed border-collapse text-sm">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50 text-left text-xs uppercase tracking-wider text-slate-500">
                  <th className="px-3 py-2">Departamento</th>
                  <th className="px-3 py-2 text-right">Ordenes</th>
                  <th className="px-3 py-2 text-right">Cantidad</th>
                  <th className="px-3 py-2 text-right">Total</th>
                  <th className="px-3 py-2">Pago</th>
                  <th className="px-3 py-2">Metodo (comprobante)</th>
                  <th className="px-3 py-2 text-right">Participacion</th>
                </tr>
              </thead>
              <tbody>
                {items.map((item) => {
                const participation = totalAmount > 0 ? (item.amount / totalAmount) * 100 : 0
                const paid = item.paidOrdersCount ?? 0
                const ords = item.ordersCount ?? 0
                const payLabel = paid === 0 ? 'Pendiente' : paid >= ords ? `Completo ${paid}/${ords}` : `Parcial ${paid}/${ords}`
                const payDate = item.lastPaidAt ? new Date(item.lastPaidAt).toLocaleDateString('es-BO') : null
                const methods = paymentModeShort(item.paymentModes)
                return (
                  <tr key={item.department} className="border-b border-slate-100 align-top">
                    <td className="px-3 py-3 font-medium">{item.department}</td>
                    <td className="px-3 py-3 text-right tabular-nums">{formatInteger(item.ordersCount)}</td>
                    <td className="px-3 py-3 text-right tabular-nums">{formatInteger(item.quantity)}</td>
                    <td className="px-3 py-3 text-right font-semibold text-emerald-700 tabular-nums">{money(item.amount)} {currency}</td>
                    <td className="px-3 py-3">
                      <div>{payLabel}</div>
                      {payDate && <div className="text-xs text-slate-500">{payDate}</div>}
                    </td>
                    <td className="px-3 py-3">{methods}{item.hasAnyReceipt ? (item.lastReceiptPhotoUrl ? ' 📎 (web)' : ' 📎') : ''}</td>
                    <td className="px-3 py-3 text-right tabular-nums">{participation.toFixed(1)}%</td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      </div>

      <div className="mb-4 text-lg font-bold tracking-tight">Detalle de ordenes por departamento</div>
      <div className="space-y-6">
        {details.map((detail) => {
          const detailTotal = detail.orders.reduce((sum, order) => sum + order.total, 0)
          return (
            <section key={detail.department} className="overflow-hidden rounded-2xl border border-slate-200 bg-white">
              <div className="border-b border-slate-200 bg-slate-50 px-5 py-4">
                <div className="text-base font-semibold">{detail.department}</div>
                <div className="mt-1 text-sm text-slate-600">{detail.orders.length} ordenes, total {money(detailTotal)} {currency}</div>
              </div>

              {detail.orders.length === 0 ? (
                <div className="px-5 py-5 text-sm text-slate-500">Sin ordenes en este periodo.</div>
              ) : (
                <table className="w-full table-fixed border-collapse text-sm">
                  <thead>
                    <tr className="border-b border-slate-200 bg-white text-left text-xs uppercase tracking-wider text-slate-500">
                      <th className="w-[12%] px-4 py-3">Orden</th>
                      <th className="w-[24%] px-4 py-3">Cliente</th>
                      <th className="w-[12%] px-4 py-3">Estado</th>
                      <th className="w-[14%] px-4 py-3 text-right">Pagado / Total</th>
                      <th className="w-[10%] px-4 py-3">Fecha</th>
                      <th className="w-[16%] px-4 py-3">Método de pago</th>
                      <th className="w-[12%] px-4 py-3">Pago</th>
                    </tr>
                  </thead>
                  <tbody>
                    {detail.orders.map((order) => {
                      const paidAmt = order.paidAmount ?? (order.paidAt ? order.total : 0)
                      const remaining = Math.max(0, order.total - paidAmt)
                      const payState = remaining <= 0.00001 ? 'Completo' : paidAmt > 0.00001 ? 'Parcial' : 'Pendiente'
                      const lastPay = order.lastPaymentAt ?? order.paidAt
                      return (
                      <tr key={order.id} className="border-b border-slate-100 align-top">
                        <td className="px-4 py-3 font-mono text-xs">{order.number}</td>
                        <td className="px-4 py-3">{order.customerName}</td>
                        <td className="px-4 py-3">
                          <span
                            className={`inline-flex rounded-full px-2.5 py-1 text-xs font-semibold ${
                              order.status === 'FULFILLED'
                                ? 'bg-emerald-100 text-emerald-800'
                                : order.status === 'CANCELLED'
                                  ? 'bg-rose-100 text-rose-800'
                                  : order.status === 'CONFIRMED'
                                    ? 'bg-blue-100 text-blue-800'
                                    : 'bg-slate-100 text-slate-700'
                            }`}
                          >
                            {orderStatusLabel(order.status)}
                          </span>
                        </td>
                        <td className="px-4 py-3 text-right font-semibold text-emerald-700 tabular-nums">{money(paidAmt)} / {money(order.total)} {currency}</td>
                      <td className="px-4 py-3">{new Date(order.createdAt).toLocaleDateString()}</td>
                      <td className="px-4 py-3">
                        <div>{paymentModeShort(order.paymentMethod ?? order.paymentReceiptType ?? null)}</div>
                        {lastPay && <div className="text-xs text-slate-500">{new Date(lastPay).toLocaleDateString()}</div>}
                        {order.paymentReceiptPhotoUrl ? (
                          <a href={order.paymentReceiptPhotoUrl} target="_blank" rel="noreferrer" className="inline-block text-xs text-blue-600" title="Ver comprobante">📎 comprobante</a>
                        ) : null}
                      </td>
                      <td className="px-4 py-3">
                        <div>{payState}</div>
                        {payState === 'Parcial' && <div className="text-xs text-slate-500">Saldo: {money(remaining)} {currency}</div>}
                      </td>
                      </tr>
                    )})}
                  </tbody>
                </table>
              )}
            </section>
          )
        })}
      </div>
    </div>
  )
}