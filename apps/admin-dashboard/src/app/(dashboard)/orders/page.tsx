'use client'

import { useEffect, useState, useMemo, useRef, useCallback } from 'react'
import { motion } from 'framer-motion'
import { supabase, logAuditClient } from '@/lib/supabase'
import DataTable from '@/components/ui/DataTable'
import Badge from '@/components/ui/Badge'
import Modal from '@/components/ui/Modal'
import CustomerPicker from '@/components/ui/CustomerPicker'
import LocationPicker from '@/components/ui/LocationPicker'
import {
  ClipboardList,
  Plus,
  Search,
  Eye,
  ArrowRight,
  CheckSquare,
  Calendar,
  RotateCcw,
  Printer,
  Pencil,
  Trash2,
} from 'lucide-react'
import { PageSkeleton } from '@/components/ui/Skeleton'
import { useToast } from '@/components/ui/Toast'
import Tooltip from '@/components/ui/Tooltip'
import PermissionGate from '@/components/ui/PermissionGate'
import { useAuth } from '@/lib/auth-context'
import { isValidEgyptianPhone } from '@/lib/utils'
import { ORDER_STATUS_LABELS, SERVICE_TYPE_LABELS } from '@cleano/shared-types'
import ItemPicker from '@/components/ui/ItemPicker'
import type { OrderStatus, ServiceType } from '@cleano/shared-types'

const statusVariant: Record<string, 'success' | 'warning' | 'danger' | 'info' | 'neutral' | 'purple'> = {
  scheduled: 'purple', pending: 'warning', assigned: 'info', arrived: 'info', picked_up: 'purple', processing: 'info',
  ready: 'success', delivering: 'purple', delivered: 'success', cancelled: 'danger', refunded: 'neutral',
}

const statusFlow: Record<string, string> = {
  scheduled: 'pending', pending: 'assigned', assigned: 'arrived', arrived: 'picked_up', picked_up: 'processing',
  processing: 'ready', ready: 'delivering', delivering: 'delivered',
}

const walkinStatusFlow: Record<string, string> = {
  pending: 'processing', assigned: 'processing', arrived: 'processing', picked_up: 'processing',
  processing: 'ready', ready: 'delivered',
}

export default function OrdersPage() {
  const [orders, setOrders] = useState<any[]>([])
  const [loading, setLoading] = useState(true)
  const [search, setSearch] = useState('')
  const [statusFilter, setStatusFilter] = useState('all')
  const [detail, setDetail] = useState<any>(null)
  const [showAdd, setShowAdd] = useState(false)
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [bulkUpdating, setBulkUpdating] = useState(false)
  // طلبات حالتها بتتغير دلوقتي — القفل ضد الضغطة المكررة
  const advancing = useRef<Set<string>>(new Set())
  const [advancingIds, setAdvancingIds] = useState<Set<string>>(new Set())
  const [drivers, setDrivers] = useState<any[]>([])
  const [customers, setCustomers] = useState<any[]>([])
  const [custAddresses, setCustAddresses] = useState<any[]>([])
  const [saving, setSaving] = useState(false)
  const [form, setForm] = useState({ customer_id: '', notes: '', order_type: 'delivery' as 'delivery' | 'walkin', walkin_name: '', walkin_phone: '', discount: 0, discount_kind: 'amount' as 'amount' | 'percent', discount_label: '', address_id: '' })
  const [messages, setMessages] = useState<any[]>([])
  const [msgsLoading, setMsgsLoading] = useState(false)
  const [cancelModal, setCancelModal] = useState<{ id: string; orderNumber: string } | null>(null)
  // تأكيد تقديم الحالة. زرار واحد بيمشي في الحالات، فتلات دوسات ورا بعض
  // كانت بتاخد الطلب تلات خطوات: طلب #0093 عدى assigned→arrived→picked_up→processing
  // في ٤ ثواني من تلات دوسات بفارق ٢.٧ و١.١ ثانية. القفل اللي بيستنى رد
  // السيرفر مابيمنعش ده، لأن الرد بيكون وصل خلاص. تطبيق السائق فيه تأكيد
  // من الأصل، والداشبورد كان الحساب الوحيد اللي زراره من غير حماية.
  const [advanceConfirm, setAdvanceConfirm] = useState<{ id: string; orderNumber: string; from: string; to: string } | null>(null)
  const [cancelReason, setCancelReason] = useState('')
  const [cancelledByFilter, setCancelledByFilter] = useState<'all' | 'admin' | 'customer'>('all')
  const [deliveryFeeSetting, setDeliveryFeeSetting] = useState(0)
  const [prices, setPrices] = useState<{ item_type: string; service_type: string; price: number; unit?: string }[]>([])
  // `quantity` is pieces - one rug is one piece whatever its size. On a line the
  // catalogue prices by area, `area_m2` carries the measurement to the centimetre
  // and `size` is the length and width it was worked out from. The money is
  // price x area x pieces, which is what _price_items does on the server.
  const [orderItems, setOrderItems] = useState<{ name: string; service_type: string; quantity: number; price: number; size?: string; area_m2?: number }[]>([])
  const [pick, setPick] = useState<{ item_type: string; service_type: string; quantity: number; len: string; wid: string }>({ item_type: '', service_type: '', quantity: 1, len: '', wid: '' })
  const [page, setPage] = useState(0)
  const [totalCount, setTotalCount] = useState(0)
  // خصم الحملة الشغالة على العميل ده بالسلة دي — السيرفر هو اللي بيحسبه،
  // بنفس الدالة اللي بيتحسب بيها في التطبيق
  const [autoPromo, setAutoPromo] = useState<{ discount: number; name: string; promotion_id: string | null } | null>(null)
  // لو الموظف غيّر خصم الحملة لطلب معيّن. null = سايبه زي ما السيرفر حسبه.
  const [promoOverride, setPromoOverride] = useState<string | null>(null)
  // تعديل قطع طلب قائم — مسموح لحد قبل «جاري المعالجة»، والسيرفر بيفرض نفس الشرط
  const [itemsEdit, setItemsEdit] = useState<{ order: any; items: any[] } | null>(null)
  // محرّر السطر في شاشة تعديل القطع. idx = null يعني إضافة، ورقم يعني تعديل
  // السطر ده في مكانه — بالنوع والمقاس وعدد القطع.
  const EPICK0 = { idx: null as number | null, item_type: '', service_type: '', quantity: 1, len: '', wid: '' }
  const [ePick, setEPick] = useState(EPICK0)
  const [savingItems, setSavingItems] = useState(false)
  const [payFilter, setPayFilter] = useState('all')
  const [datePreset, setDatePreset] = useState<'all' | 'today' | 'week' | 'month' | 'custom'>('all')
  const [dateFrom, setDateFrom] = useState('')
  const [dateTo, setDateTo] = useState('')
  const [typeFilter, setTypeFilter] = useState('all')
  const { toast } = useToast()
  const { hasPermission } = useAuth()
  const PAGE_SIZE = 20

  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  // the realtime handler is registered once, so it must reach the CURRENT
  // loadOrders - otherwise a refresh would silently drop the active filters
  const loadRef = useRef<() => void>(() => {})
  const debouncedLoadOrders = useCallback(() => {
    if (debounceRef.current) clearTimeout(debounceRef.current)
    debounceRef.current = setTimeout(() => loadRef.current(), 2000)
  }, [])

  // البحث بيروح للسيرفر، فبنستنى المستخدم يخلص كتابة
  const [searchQ, setSearchQ] = useState('')
  useEffect(() => {
    const t = setTimeout(() => { setSearchQ(search); setPage(0) }, 350)
    return () => clearTimeout(t)
  }, [search])

  loadRef.current = loadOrders

  useEffect(() => {
    loadOrders()
    loadDriversCustomers()
    supabase.from('settings').select('value').eq('key', 'delivery_fee').single().then(({ data }) => {
      if (data) setDeliveryFeeSetting(Number(data.value) || 0)
    })
    supabase.from('prices').select('item_type, service_type, price, unit').eq('is_active', true).then(({ data }) => {
      if (data) setPrices(data.map((p: any) => ({ item_type: p.item_type, service_type: p.service_type, price: Number(p.price), unit: p.unit ?? 'piece' })))
    })
    const ch = supabase.channel('orders-rt')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'orders' }, () => debouncedLoadOrders())
      .subscribe((status, err) => {
        if (err) console.warn('orders-rt realtime error:', err.message)
      })
    return () => { supabase.removeChannel(ch); if (debounceRef.current) clearTimeout(debounceRef.current) }
  }, [])

  useEffect(() => { loadOrders(); setSelected(new Set()) }, [page, statusFilter, payFilter, typeFilter, datePreset, dateFrom, dateTo, searchQ, cancelledByFilter])

  function getDateRange(): { from: string | null; to: string | null } {
    const now = new Date()
    const todayStr = now.toISOString().split('T')[0]
    switch (datePreset) {
      case 'today': return { from: todayStr + 'T00:00:00', to: todayStr + 'T23:59:59' }
      case 'week': { const w = new Date(now); w.setDate(now.getDate() - 7); return { from: w.toISOString(), to: now.toISOString() } }
      case 'month': { const m = new Date(now); m.setDate(1); return { from: m.toISOString().split('T')[0] + 'T00:00:00', to: now.toISOString() } }
      case 'custom': return { from: dateFrom ? dateFrom + 'T00:00:00' : null, to: dateTo ? dateTo + 'T23:59:59' : null }
      default: return { from: null, to: null }
    }
  }

  async function loadOrders() {
    let query = supabase.from('orders')
      .select('id, order_number, status, service_type, items, items_count, total, delivery_fee, cancellation_fee, cancellation_reason, cancelled_by, refund_amount, price_difference, notes, payment_status, payment_method, subscription_id, customer_id, driver_id, order_type, created_at, is_scheduled, scheduled_at, cancelled_at, customer:users!orders_customer_id_fkey(name, phone, customer_code), driver:users!orders_driver_id_fkey(name, phone), subscription:subscriptions(items_used, items_limit)', { count: 'exact' })
      .order('created_at', { ascending: false })

    if (statusFilter !== 'all') query = query.eq('status', statusFilter)
    if (payFilter !== 'all') query = query.eq('payment_status', payFilter)
    if (typeFilter !== 'all') query = query.eq('order_type', typeFilter)

    const { from, to } = getDateRange()
    if (from) query = query.gte('created_at', from)
    if (to) query = query.lte('created_at', to)

    // «من ألغى» بيظهر لما الحالة ملغي أو مسترجع بس، فالشرط ده دايماً جوه الحالة دي.
    // isdistinct بيمسك كمان الصفوف اللي cancelled_by فيها NULL (إلغاء تلقائي من الـhousekeeping)
    if (cancelledByFilter === 'admin') query = query.eq('cancelled_by', 'admin')
    else if (cancelledByFilter === 'customer') query = query.filter('cancelled_by', 'isdistinct', 'admin')

    // البحث على كل الطلبات مش على الصفحة المعروضة بس.
    // اسم العميل في جدول تاني، فبنجيب الـids الأول وبعدين ندوّر بيها
    const term = searchQ.trim().replace(/[,()*%\\"']/g, '')
    if (term) {
      const { data: matchedCustomers } = await supabase.from('users')
        .select('id').ilike('name', `%${term}%`).limit(300)
      const ids = (matchedCustomers ?? []).map((c: any) => c.id)
      const parts = [`order_number.ilike.*${term}*`]
      if (ids.length) parts.push(`customer_id.in.(${ids.join(',')})`)
      query = query.or(parts.join(','))
    }

    query = query.range(page * PAGE_SIZE, (page + 1) * PAGE_SIZE - 1)

    const { data, count } = await query
    setOrders(data ?? [])
    setTotalCount(count ?? 0)
    setLoading(false)
  }

  async function loadAddresses(customerId: string) {
    if (!customerId) { setCustAddresses([]); return }
    // سياسة الجدول بتسمح للعميل نفسه بس (user_id = auth.uid())، فالقراءة
    // المباشرة بترجّع فاضي للموظف. الدالة دي بصلاحية أدمن ومقفولة على is_staff.
    const { data } = await supabase.rpc('admin_list_addresses', { p_user_id: customerId })
    setCustAddresses(Array.isArray(data) ? data : [])
  }

  useEffect(() => { loadAddresses(form.customer_id) }, [form.customer_id])

  async function loadDriversCustomers() {
    const [d, c] = await Promise.all([
      supabase.from('users').select('id, name, phone').eq('role', 'driver').eq('is_active', true),
      supabase.from('users').select('id, name, phone, customer_code, email').eq('role', 'customer'),
    ])
    setDrivers(d.data ?? [])
    setCustomers(c.data ?? [])
  }

  async function assignDriver(orderId: string, driverId: string) {
    const order = orders.find(o => o.id === orderId)
    if (order?.notes?.includes('[من المحل]')) { toast('طلب من المحل لا يحتاج سائق', 'error'); return }
    const driverInfo = drivers.find(d => d.id === driverId)
    const keepStatus = ['picked_up', 'processing', 'ready', 'delivering'].includes(order?.status ?? '')
    const newStatus = keepStatus ? order!.status : 'assigned'
    setOrders(prev => prev.map(o => o.id === orderId ? { ...o, driver_id: driverId, status: newStatus, driver: driverInfo } : o))
    setDetail((prev: any) => prev?.id === orderId ? { ...prev, driver_id: driverId, status: newStatus, driver: driverInfo ?? prev.driver } : prev)
    toast('تم تعيين السائق')
    const { error } = await supabase.from('orders').update({ driver_id: driverId, status: newStatus }).eq('id', orderId)
    if (error) { toast('حدث خطأ — جاري التحديث', 'error'); loadOrders(); return }
    await supabase.from('order_status_history').insert({ order_id: orderId, status: newStatus, changed_by: driverId })
  }

  // Customer notifications (in-app + push) are sent by the database on every status change.

  async function advanceStatus(order: any) {
    // الزرار بيتغير للحالة اللي بعدها فوراً، فضغطة تانية بعد جزء من الثانية
    // كانت بتاخد الطلب خطوة زيادة. الضغطة التانية دلوقتي بتتجاهل لحد ما
    // السيرفر يرد. طلب #0092 عدى ٣ حالات في ١.٤ ثانية من دبل كليك واحد.
    if (advancing.current.has(order.id)) return
    advancing.current.add(order.id)
    setAdvancingIds(new Set(advancing.current))
    try {
      await advanceStatusInner(order)
    } finally {
      advancing.current.delete(order.id)
      setAdvancingIds(new Set(advancing.current))
    }
  }

  async function advanceStatusInner(order: any) {
    const isWalkin = order.notes?.includes('[من المحل]')
    const flow = isWalkin ? walkinStatusFlow : statusFlow
    const next = flow[order.status]
    if (!next) return
    const needsDriver = ['assigned', 'arrived', 'picked_up', 'processing', 'ready', 'delivering', 'delivered']
    if (!isWalkin && needsDriver.includes(next) && !order.driver_id) {
      toast('لا يمكن تقديم الحالة — الطلب بدون سائق معين', 'error'); return
    }
    setOrders(prev => prev.map(o => o.id === order.id ? { ...o, status: next } : o))
    setDetail((prev: any) => prev ? { ...prev, status: next } : null)
    toast(`تم تحديث الحالة إلى: ${ORDER_STATUS_LABELS[next as OrderStatus]}`)
    const { error } = await supabase.from('orders').update({ status: next }).eq('id', order.id)
    if (error) { toast('حدث خطأ — جاري التحديث', 'error'); loadOrders(); return }
    await supabase.from('order_status_history').insert({ order_id: order.id, status: next })
    logAuditClient('update_order_status', 'order', order.id, { from: order.status, to: next })
    if (next === 'ready' && !isWalkin) {
      // The database picks the delivery driver (closest to the laundry, fewest orders) in the same update.
      const { data: handed } = await supabase.from('orders')
        .select('delivery_driver_id, driver:users!orders_driver_id_fkey(name)')
        .eq('id', order.id).single()
      if (handed?.delivery_driver_id) {
        toast(`تم تعيين سائق التوصيل تلقائياً: ${(handed.driver as any)?.name ?? ''}`)
      } else {
        toast('لا يوجد سائق متاح للتوصيل — يمكنك التعيين يدوياً', 'error')
      }
      loadOrders()
    }
  }

  async function bulkAdvanceStatus() {
    if (selected.size === 0) return
    const selectedOrders = orders.filter(o => selected.has(o.id))
    const advanceable = selectedOrders.filter(o => {
      const isWalkin = o.notes?.includes('[من المحل]')
      const flow = isWalkin ? walkinStatusFlow : statusFlow
      return !!flow[o.status]
    })
    if (advanceable.length === 0) { toast('لا توجد طلبات يمكن تقديم حالتها', 'error'); return }
    setBulkUpdating(true)
    for (const order of advanceable) {
      await advanceStatus(order)
    }
    setSelected(new Set())
    setBulkUpdating(false)
    toast(`تم تحديث ${advanceable.length} طلب`)
  }

  function toggleSelect(id: string) {
    setSelected(prev => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id); else next.add(id)
      return next
    })
  }

  function toggleSelectAll() {
    if (selected.size === filtered.length) {
      setSelected(new Set())
    } else {
      setSelected(new Set(filtered.map(o => o.id)))
    }
  }

  async function loadMessages(orderId: string) {
    setMsgsLoading(true)
    const { data } = await supabase.from('messages')
      .select('*, sender:users!messages_sender_id_fkey(name, role)')
      .eq('order_id', orderId)
      .order('created_at', { ascending: true })
    setMessages(data ?? [])
    setMsgsLoading(false)
  }

  function openItemsEdit(order: any) {
    setEPick(EPICK0)
    setItemsEdit({
      order,
      items: (Array.isArray(order.items) ? order.items : []).map((i: any) => ({ ...i })),
    })
  }

  async function saveItemsEdit() {
    if (!itemsEdit) return
    const { order, items } = itemsEdit
    if (items.length === 0) { toast('الطلب لازم يفضل فيه قطعة على الأقل', 'error'); return }

    const before = Number(order.total) || 0
    // بالمساحة زي السيرفر بالظبط — من غيرها السجادة بتتحسب متر واحد في المعاينة
    const after = items.reduce((s, i) => s + lineTotal(i), 0)
      + (Number(order.delivery_fee) || 0)
    // قفزة كبيرة غالبًا غلطة في العدد — نسأل قبل ما نحفظ
    const jump = after - before
    if (jump > 200 && jump > before * 0.5) {
      const ok = window.confirm(
        `الإجمالي كان ${before.toFixed(2)} وهيبقى حوالي ${after.toFixed(2)} — زيادة ${jump.toFixed(2)} ج.م.\n` +
        `(الرقم النهائي هيتحسب على السيرفر بعد الخصم.)\n\nتأكيد؟`)
      if (!ok) return
    }

    setSavingItems(true)
    const { data, error } = await supabase.rpc('edit_order_items_v2', {
      p_order_id: order.id,
      p_items: items.map(i => ({
        name: i.name, service_type: i.service_type, quantity: i.quantity,
        ...(i.size ? { size: i.size } : {}),
        // من غير المساحة السيرفر بيسعّر السطر قطعة واحدة: سجادة ٢.٤٢م² كانت
        // بترجع ٤٠ ج بدل ٩٦.٨٠ مع أي تعديل، حتى لو التعديل على صنف تاني خالص
        ...(i.area_m2 ? { area_m2: i.area_m2 } : {}),
      })),
      p_as_staff: true,
    })
    setSavingItems(false)

    if (error) {
      const m = error.message || ''
      toast(
        /cannot_edit/.test(m) ? 'الطلب دخل مرحلة مش مسموح فيها بالتعديل'
        : /min_items:(\d+)/.test(m) ? `الحد الأدنى ${m.match(/min_items:(\d+)/)![1]} قطع`
        : /unknown_item/.test(m) ? 'فيه صنف مش موجود في الأسعار'
        : 'حصل خطأ أثناء التعديل', 'error')
      return
    }
    const r = data as any
    setItemsEdit(null)
    setDetail(null)
    loadOrders()
    toast(`تم التعديل — ${r.items_count} قطعة، الإجمالي ${Number(r.total).toFixed(2)} ج.م`)
  }

  function openDetail(order: any) {
    setDetail(order)
    loadMessages(order.id)
  }

  function openCancelModal(id: string) {
    const order = orders.find(o => o.id === id)
    setCancelReason('')
    setCancelModal({ id, orderNumber: order?.order_number ?? '' })
  }

  async function cancelOrder() {
    if (!cancelModal) return
    const { id } = cancelModal
    const order = orders.find(o => o.id === id)
    const reason = cancelReason.trim()
    if (!reason) { toast('يرجى كتابة سبب الإلغاء', 'error'); return }

    setCancelModal(null)
    setOrders(prev => prev.map(o => o.id === id ? { ...o, status: 'cancelled' } : o))
    setDetail(null)

    // One transaction in the database: cancels, sets the fee, and returns to the plan only the
    // items the plan actually paid for (not the order's full item count).
    const { data: res, error } = await supabase.rpc('admin_cancel_order', { p_order_id: id, p_reason: reason })
    if (error) {
      toast(error.message?.includes('already_cancelled') ? 'الطلب ملغي بالفعل' : 'حدث خطأ — جاري التحديث', 'error')
      loadOrders()
      return
    }

    const fee = Number((res as any)?.cancellation_fee) || 0
    const returned = Number((res as any)?.returned_items) || 0

    await supabase.from('order_status_history').insert({ order_id: id, status: 'cancelled', changed_by: 'admin' })
    logAuditClient('cancel_order', 'order', id, { order_number: order?.order_number, reason, cancelled_by: 'admin', cancellation_fee: fee, returned_items: returned })

    toast(`تم إلغاء الطلب${fee > 0 ? ` (رسوم توصيل ${fee.toFixed(2)} ج.م)` : ''}${returned > 0 ? ` — رجّعنا ${returned} قطعة للباقة` : ''}`, 'warning')
    loadOrders()
  }

  // Itemised order builder (dashboard-created orders): distinct item types, the services
  // priced for a chosen item, and the running totals.
  // Billable units on a line: its area times its pieces, or just its pieces.
  const unitsOf = (i: { quantity: number; area_m2?: number }) => (i.area_m2 ?? 1) * i.quantity
  // Rounded per line and then summed, exactly as _price_items does, so the
  // figure the staff see here is the figure the server stores.
  const lineTotal = (i: { price: number; quantity: number; area_m2?: number }) =>
    Math.round(i.price * unitsOf(i) * 100) / 100
  const orderSubtotal = orderItems.reduce((sum, i) => sum + lineTotal(i), 0)
  // The minimum-order rule and the subscription allowance count units, not
  // pieces - a rug has always counted there as its square metres rounded up.
  const orderCount = orderItems.reduce((sum, i) => sum + Math.ceil(unitsOf(i)), 0)

  // نفس حساب التطبيق بالحرف: السيرفر بيسعّر الأصناف من جديد وبيرجّع الخصم
  // الخصم اليدوي: مبلغ زي ما هو، أو نسبة من قيمة الخدمات (التوصيل بره زي الحملات).
  // المحفوظ في الطلب مبلغ دايمًا — النسبة طريقة إدخال مش طريقة تخزين.
  const manualDiscount = (() => {
    const v = Math.max(Number(form.discount) || 0, 0)
    if (v <= 0) return 0
    const amount = form.discount_kind === 'percent' ? (orderSubtotal * Math.min(v, 100)) / 100 : v
    return Math.round(Math.min(amount, orderSubtotal) * 100) / 100
  })()

  // area_m2 goes with it: without it the server prices the cart by the piece and
  // the campaign discount comes back worked out on a total that is not the total.
  const promoKey = JSON.stringify(orderItems.map(i => ({
    name: i.name, service_type: i.service_type, quantity: i.quantity,
    ...(i.area_m2 ? { area_m2: i.area_m2 } : {}),
  })))

  // خصم الحملة اللي هيتحفظ فعلاً: اللي السيرفر حسبه، أو اللي الموظف كتبه بدله.
  const promoAuto = autoPromo?.discount ?? 0
  const promoFinal = (() => {
    if (promoOverride === null) return promoAuto
    const v = Number(promoOverride)
    if (!Number.isFinite(v) || v < 0) return 0
    return Math.round(Math.min(v, orderSubtotal) * 100) / 100
  })()
  const promoEdited = promoOverride !== null && promoFinal !== promoAuto
  useEffect(() => {
    let alive = true
    const items = JSON.parse(promoKey)
    if (!form.customer_id || items.length === 0) { setAutoPromo(null); return }
    ;(async () => {
      try {
        const { data, error } = await supabase.rpc('admin_promotion_items', {
          p_customer_id: form.customer_id, p_items: items,
        })
        if (!alive) return
        const d = Number((data as any)?.discount) || 0
        setAutoPromo(!error && d > 0
          ? { discount: d, name: String((data as any)?.name ?? ''), promotion_id: (data as any)?.promotion_id ?? null }
          : null)
        // السلة أو العميل اتغيروا، فالرقم المعدّل القديم مابقاش يخص الطلب ده
        setPromoOverride(null)
      } catch {
        if (alive) setAutoPromo(null)
      }
    })()
    return () => { alive = false }
  }, [form.customer_id, promoKey])

  function addPickToOrder() {
    if (!pick.item_type || !pick.service_type) { toast('اختر نوع القطعة ونوع الخدمة', 'error'); return }
    const row = prices.find(p => p.item_type === pick.item_type && p.service_type === pick.service_type)
    if (!row) { toast('لا يوجد سعر لهذه القطعة والخدمة', 'error'); return }
    // The staff type the measurement and the area follows from it, to the
    // centimetre. It is not rounded up any more: a 2.2 x 1.1 rug is 2.42 m2 and
    // is charged for 2.42, which is the same thing the customer app now sends.
    const bySqm = row.unit === 'sqm'
    const byMetre = row.unit === 'meter'
    const qty = Math.max(1, pick.quantity || 1)
    let size: string | undefined
    let area: number | undefined
    if (bySqm || byMetre) {
      const l = parseFloat(pick.len), w = parseFloat(pick.wid)
      if (!(l > 0 && l <= 30 && (!bySqm || (w > 0 && w <= 30)))) {
        toast(bySqm ? 'اكتب طول وعرض القطعة بالمتر' : 'اكتب عرض الستارة بالمتر', 'error'); return
      }
      area = Math.round((bySqm ? l * w : l) * 100) / 100
      if (!(area > 0)) { toast('المقاس مش مظبوط', 'error'); return }
      size = bySqm
        ? `${Math.round(l * 100) / 100}×${Math.round(w * 100) / 100}`
        : `${Math.round(l * 100) / 100}`
    }
    // The server refuses a line over 500 billable units, so refuse it here with
    // something the staff can read instead of letting the order fail on save.
    const addUnits = (area ?? 1) * qty
    if (addUnits > 500) { toast('المساحة أكبر من اللي الطلب الواحد يشيله', 'error'); return }
    setOrderItems(prev => {
      // Same item, same service, same measurement: one line, more pieces.
      const idx = prev.findIndex(i => i.name === pick.item_type && i.service_type === pick.service_type && i.size === size)
      if (idx >= 0) {
        const merged = prev[idx].quantity + qty
        if ((area ?? 1) * merged > 500) { toast('المساحة أكبر من اللي الطلب الواحد يشيله', 'error'); return prev }
        const next = [...prev]
        next[idx] = { ...next[idx], quantity: merged }
        return next
      }
      return [...prev, { name: pick.item_type, service_type: pick.service_type, quantity: qty, price: row.price, ...(size ? { size } : {}), ...(area ? { area_m2: area } : {}) }]
    })
    setPick({ item_type: '', service_type: '', quantity: 1, len: '', wid: '' })
  }

  /** "2.2×1.1" → {len:"2.2", wid:"1.1"} — عشان نرجّع المقاس القديم في الخانات */
  function splitSize(sz?: string) {
    const m = String(sz ?? '').match(/^\s*([0-9.]+)\s*(?:[x×*]\s*([0-9.]+))?\s*$/)
    return m ? { len: m[1], wid: m[2] ?? '' } : { len: '', wid: '' }
  }

  // نفس تحقّقات addPickToOrder بالحرف، بس بتكتب في سطور شاشة التعديل. ولو
  // ePick.idx مش null بتحطّ السطر مكانه بدل ما تضيف سطر جديد.
  function applyEPick() {
    if (!itemsEdit) return
    if (!ePick.item_type || !ePick.service_type) { toast('اختر نوع القطعة ونوع الخدمة', 'error'); return }
    const row = prices.find(p => p.item_type === ePick.item_type && p.service_type === ePick.service_type)
    if (!row) { toast('لا يوجد سعر لهذه القطعة والخدمة', 'error'); return }
    const bySqm = row.unit === 'sqm'
    const byMetre = row.unit === 'meter'
    const qty = Math.max(1, ePick.quantity || 1)
    let size: string | undefined
    let area: number | undefined
    if (bySqm || byMetre) {
      const l = parseFloat(ePick.len), w = parseFloat(ePick.wid)
      if (!(l > 0 && l <= 30 && (!bySqm || (w > 0 && w <= 30)))) {
        toast(bySqm ? 'اكتب طول وعرض القطعة بالمتر' : 'اكتب عرض الستارة بالمتر', 'error'); return
      }
      area = Math.round((bySqm ? l * w : l) * 100) / 100
      if (!(area > 0)) { toast('المقاس مش مظبوط', 'error'); return }
      size = bySqm
        ? `${Math.round(l * 100) / 100}×${Math.round(w * 100) / 100}`
        : `${Math.round(l * 100) / 100}`
    }
    if ((area ?? 1) * qty > 500) { toast('المساحة أكبر من اللي الطلب الواحد يشيله', 'error'); return }
    const line = {
      name: ePick.item_type, service_type: ePick.service_type, quantity: qty, price: row.price,
      ...(size ? { size } : {}), ...(area ? { area_m2: area } : {}),
    }
    const at = ePick.idx
    setItemsEdit(st => {
      if (!st) return st
      if (at !== null) return { ...st, items: st.items.map((x, j) => (j === at ? line : x)) }
      // نفس الصنف ونفس الخدمة ونفس المقاس: سطر واحد وعدد قطع أكتر
      const same = st.items.findIndex(x =>
        x.name === line.name && x.service_type === line.service_type && (x.size ?? undefined) === size)
      if (same >= 0) {
        const merged = st.items[same].quantity + qty
        if ((area ?? 1) * merged > 500) return st
        return { ...st, items: st.items.map((x, j) => (j === same ? { ...x, quantity: merged } : x)) }
      }
      return { ...st, items: [...st.items, line] }
    })
    setEPick(EPICK0)
  }

  // Pieces, not metres. The - and + used to move a rug's square metres while the
  // measurement printed beside it stayed put, so the line read 2.5x3 and charged
  // for seven. A rug is one piece; pressing + means a second rug the same size.
  function updateOrderItemQty(i: number, delta: number) {
    setOrderItems(prev => prev.map((it, idx) => {
      if (idx !== i) return it
      const q = Math.max(1, it.quantity + delta)
      if ((it.area_m2 ?? 1) * q > 500) return it
      return { ...it, quantity: q }
    }))
  }
  function removeOrderItem(i: number) {
    setOrderItems(prev => prev.filter((_, idx) => idx !== i))
  }

  async function handleAddOrder(e: React.FormEvent) {
    e.preventDefault()
    const isWalkin = form.order_type === 'walkin'
    if (!form.customer_id) { toast('اختر العميل أو أضف عميل جديد', 'error'); return }
    // من غير عنوان السائق مش هيعرف يروح فين، والتوزيع التلقائي مش هيلاقي أقرب سائق
    if (!isWalkin && !form.address_id) { toast('اختر عنوان الاستلام أو أضف واحد من لينك اللوكيشن', 'error'); return }
    if (orderItems.length === 0) { toast('أضف قطعة واحدة على الأقل', 'error'); return }

    const subtotal = orderSubtotal
    const fee = isWalkin ? 0 : deliveryFeeSetting
    // الخصم على قيمة الخدمات بس — التوصيل بره، زي الحملات بالظبط
    const manual = manualDiscount
    // السبب اختياري. لو الموظف ساب الخانة فاضية بنكتب وصف عام بدل ما
    // الطلب يفضل من غير أي تفسير للخصم في المالية وفي الفاتورة.
    const reason = form.discount_label.trim()
    // خصم الحملة بيتطبق لوحده زي ما بيحصل في التطبيق، والخصم اليدوي فوقه
    const promoDisc = promoFinal
    const discount = Math.min(promoDisc + manual, subtotal)
    // النسبة بتتسجّل في السبب عشان تفضل معروفة بعد الحفظ
    const manualLabel = manual > 0
      ? form.discount_kind === 'percent'
        ? `${reason || 'خصم يدوي'} (${Number(form.discount)}%)`
        : (reason || 'خصم يدوي')
      : null
    // لو الموظف غيّر خصم الحملة، الرقمين يفضلوا مكتوبين عشان المالية تعرف
    const promoLabel = promoDisc > 0 && autoPromo
      ? promoEdited
        ? `${autoPromo.name} (معدّل: ${promoAuto.toFixed(2)} ← ${promoDisc.toFixed(2)})`
        : autoPromo.name
      : null
    const label = [promoLabel, manualLabel].filter(Boolean).join(' + ') || null

    setSaving(true)
    const customerId = form.customer_id
    const picked = customers.find(c => c.id === customerId)
    const pickedAddr = !isWalkin ? custAddresses.find(a => a.id === form.address_id) : null
    const walkinNote = `[من المحل] ${picked?.name ?? ''} - ${picked?.phone ?? ''}`

    const { error } = await supabase.from('orders').insert({
      customer_id: customerId, service_type: orderItems[0].service_type,
      items: orderItems, items_count: orderCount,
      notes: isWalkin ? (form.notes ? walkinNote + '\n' + form.notes : walkinNote) : (form.notes || null),
      status: isWalkin ? 'processing' : 'pending',
      payment_status: 'pending', payment_method: 'cash',
      address_id: !isWalkin && form.address_id ? form.address_id : null,
      // التوزيع التلقائي بيدور على أقرب سائق بالإحداثيات دي، والسائق بيفتح الخريطة منها
      pickup_location: pickedAddr
        ? { lat: Number(pickedAddr.lat), lng: Number(pickedAddr.lng), label: pickedAddr.label }
        : {},
      subtotal, delivery_fee: fee,
      discount: discount || 0,
      discount_label: discount > 0 ? label : null,
      promotion_id: promoDisc > 0 ? autoPromo?.promotion_id ?? null : null,
      total: Math.max(0, subtotal + fee - discount),
      delivery_location: pickedAddr
        ? { lat: Number(pickedAddr.lat), lng: Number(pickedAddr.lng), label: pickedAddr.label }
        : {},
    })
    setSaving(false)
    if (!error) {
      // تغيير خصم حملة لطلب بعينه قرار بيتسجّل: مين عمله وإيه الرقمين
      if (promoEdited) {
        logAuditClient('override_campaign_discount', 'order', customerId, {
          customer_id: customerId, campaign: autoPromo?.name ?? null,
          computed: promoAuto, applied: promoDisc, subtotal,
        })
      }
      setShowAdd(false)
      setForm({ customer_id: '', notes: '', order_type: 'delivery', walkin_name: '', walkin_phone: '', discount: 0, discount_kind: 'amount', discount_label: '', address_id: '' })
      setOrderItems([]); setPick({ item_type: '', service_type: '', quantity: 1, len: '', wid: '' })
      setPromoOverride(null)
      loadOrders(); toast(isWalkin ? 'تم إضافة طلب من المحل' : 'تم إضافة الطلب')
    } else { console.error('Order insert error:', error); toast('حدث خطأ', 'error') }
  }

  // الحالات اللي الموظف يقدر يعدّل القطع فيها — مطابقة للي في edit_order_items_v2،
  // والسيرفر هو اللي بيفرضها فعليًا
  const EDITABLE_STATUSES = ['scheduled', 'pending', 'assigned', 'arrived', 'picked_up']
  const allStatuses = ['all', 'scheduled', 'pending', 'assigned', 'arrived', 'picked_up', 'processing', 'ready', 'delivering', 'delivered', 'cancelled', 'refunded']
  const totalPages = Math.ceil(totalCount / PAGE_SIZE)
  // البحث وفلتر «من ألغى» بقوا على السيرفر جوه loadOrders، فاللي راجع هو المطلوب بالظبط
  const filtered = orders

  const columns = [
    { key: 'select', label: '', render: (item: any) => (
      <input type="checkbox" checked={selected.has(item.id)} onChange={() => toggleSelect(item.id)}
        className="w-4 h-4 rounded border-gray-300 text-primary-500 focus:ring-primary-500/20 cursor-pointer" />
    )},
    { key: 'order_number', label: 'رقم الطلب', render: (item: any) => <span className="font-semibold text-navy-800">{item.order_number}{item.gift_included && ' 🎁'}</span> },
    { key: 'customer', label: 'العميل', render: (item: any) => (
      <div>
        <p className="font-medium text-gray-800">{item.customer?.name ?? '—'}</p>
        <p className="text-[10px] text-gray-400">{item.customer?.customer_code}</p>
      </div>
    )},
    { key: 'type', label: 'النوع', render: (item: any) => {
      if (item.notes?.includes('[من المحل]')) return <Badge variant="warning">من المحل</Badge>
      if (item.order_type === 'bag_offer') return <Badge variant="success">👜 شنطة</Badge>
      if (item.order_type === 'subscription' || item.subscription_id) return <Badge variant="info">باقة</Badge>
      return <Badge variant="neutral">عادي</Badge>
    }},
    { key: 'service_type', label: 'الخدمة', render: (item: any) => <span className="text-gray-600 text-xs">{SERVICE_TYPE_LABELS[item.service_type as ServiceType] ?? item.service_type}</span> },
    { key: 'items_count', label: 'القطع', render: (item: any) => (
      <div>
        <span className="text-gray-600">{item.items_count}</span>
        {item.subscription && (
          <p className="text-[10px] text-primary-500 font-medium">{item.subscription.items_used} من {item.subscription.items_limit}</p>
        )}
      </div>
    )},
    { key: 'total', label: 'المبلغ', render: (item: any) => (
      <div className="text-center">
        <span className="font-semibold text-gray-800">{item.total ? `${item.total.toFixed(2)} ج.م` : '—'}</span>
        {item.price_difference > 0 && <p className="text-[10px] text-red-500 font-medium">+{item.price_difference.toFixed(2)} فرق</p>}
        {item.price_difference < 0 && <p className="text-[10px] text-emerald-500 font-medium">{item.price_difference.toFixed(2)} استرداد</p>}
      </div>
    )},
    { key: 'payment', label: 'الدفع', render: (item: any) => {
      const pmLabels: Record<string, string> = { cash: 'كاش', visa: 'فيزا', e_wallet: 'محفظة', instapay: 'إنستاباي' }
      const psVariant: Record<string, 'success' | 'warning' | 'danger' | 'neutral'> = { confirmed: 'success', pending: 'warning', failed: 'danger' }
      const psLabels: Record<string, string> = { confirmed: 'مدفوع', pending: 'معلق', failed: 'فشل' }
      return (
        <div className="text-center">
          <Badge variant={psVariant[item.payment_status as string] as any ?? 'neutral'}>{psLabels[item.payment_status] ?? item.payment_status}</Badge>
          <p className="text-[10px] text-gray-400 mt-0.5">{pmLabels[item.payment_method] ?? item.payment_method}</p>
        </div>
      )
    }},
    { key: 'driver', label: 'السائق', render: (item: any) => item.notes?.includes('[من المحل]') ? <span className="text-gray-300">—</span> : (item.driver?.name ?? <span className="text-gray-300">—</span>) },
    { key: 'scheduled', label: 'الموعد', render: (item: any) => item.is_scheduled && item.scheduled_at ? (
      <span className="text-xs text-amber-500 font-medium">🕐 {new Date(item.scheduled_at).toLocaleDateString('ar-EG')} {new Date(item.scheduled_at).toLocaleTimeString('ar-EG', { hour: '2-digit', minute: '2-digit' })}</span>
    ) : <span className="text-gray-300 text-xs">فوري</span> },
    { key: 'status', label: 'الحالة', render: (item: any) => <Badge variant={statusVariant[item.status] ?? 'neutral'}>{ORDER_STATUS_LABELS[item.status as OrderStatus] ?? item.status}</Badge> },
    { key: 'actions', label: '', render: (item: any) => (
      <div className="flex items-center gap-0.5">
        <Tooltip content="عرض التفاصيل">
          <button onClick={() => openDetail(item)} className="p-1.5 hover:bg-surface-muted rounded-lg transition-colors">
            <Eye size={15} className="text-gray-400 hover:text-gray-600" />
          </button>
        </Tooltip>
        {/* تفتح في تبويب لوحدها عشان الطباعة ما تاخدش الجدول معاها */}
        <Tooltip content="طباعة الفاتورة">
          <button onClick={() => window.open(`/orders/${item.id}/receipt`, '_blank')}
            className="p-1.5 hover:bg-surface-muted rounded-lg transition-colors">
            <Printer size={15} className="text-gray-400 hover:text-gray-600" />
          </button>
        </Tooltip>
      </div>
    )},
  ]

  const inputClass = "w-full p-3 border border-surface-border rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-primary-500/15 focus:border-primary-500/30 transition-all"

  return (
    <PermissionGate permission="orders.view">
    <div className="space-y-5">
      <motion.div initial={{ opacity: 0, y: -5 }} animate={{ opacity: 1, y: 0 }} className="flex items-center justify-between">
        <div>
          <h2 className="text-xl font-bold text-gray-800 flex items-center gap-2">
            <ClipboardList className="w-5 h-5 text-primary-500" /> إدارة الطلبات
          </h2>
          <p className="text-sm text-gray-400 mt-0.5">{totalCount} طلب</p>
        </div>
        {hasPermission('orders.create') && (
          <button onClick={() => setShowAdd(true)}
            className="flex items-center gap-2 bg-gradient-to-l from-primary-500 to-primary-600 text-white px-4 py-2.5 rounded-xl text-sm font-medium hover:shadow-glow-green transition-all duration-300">
            <Plus size={16} /> طلب جديد
          </button>
        )}
      </motion.div>

      <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ delay: 0.1 }} className="space-y-3">
        <div className="flex flex-col sm:flex-row gap-3">
          <div className="relative flex-1">
            <Search size={16} className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-400" />
            <input type="text" placeholder="بحث برقم الطلب أو اسم العميل..." value={search} onChange={e => setSearch(e.target.value)}
              className="w-full pr-10 pl-4 py-2.5 bg-white border border-surface-border/60 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-primary-500/15 focus:border-primary-500/30 transition-all" />
          </div>
          {(statusFilter !== 'all' || payFilter !== 'all' || typeFilter !== 'all' || datePreset !== 'all') && (
            <button onClick={() => { setStatusFilter('all'); setPayFilter('all'); setTypeFilter('all'); setDatePreset('all'); setDateFrom(''); setDateTo(''); setPage(0) }}
              className="flex items-center gap-1.5 text-sm text-gray-500 hover:text-primary-500 transition-colors whitespace-nowrap">
              <RotateCcw size={14} /> إعادة تعيين
            </button>
          )}
        </div>
        <div className="flex gap-1.5 overflow-x-auto pb-1">
          {allStatuses.map(s => (
            <button key={s} onClick={() => { setStatusFilter(s); setPage(0); setCancelledByFilter('all') }}
              className={`px-3 py-2 rounded-lg text-[11px] font-medium transition-all whitespace-nowrap ${statusFilter === s ? 'bg-navy-900 text-white shadow-premium-md' : 'bg-white text-gray-500 hover:bg-surface-muted border border-surface-border/60'}`}>
              {s === 'all' ? 'الكل' : ORDER_STATUS_LABELS[s as OrderStatus] ?? s}
            </button>
          ))}
          {['cancelled', 'refunded'].includes(statusFilter) && (
            <div className="flex gap-1 mr-2 border-r border-surface-border pr-2">
              {([
                { key: 'all' as const, label: 'الكل' },
                { key: 'admin' as const, label: 'من الأدمن' },
                { key: 'customer' as const, label: 'من العميل' },
              ]).map(f => (
                <button key={f.key} onClick={() => { setCancelledByFilter(f.key); setPage(0) }}
                  className={`px-2.5 py-1.5 rounded-lg text-[10px] font-medium transition-all ${cancelledByFilter === f.key ? 'bg-red-500 text-white' : 'bg-red-50 text-red-500 border border-red-200'}`}>
                  {f.label}
                </button>
              ))}
            </div>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <div className="flex items-center gap-2">
            <Calendar size={14} className="text-gray-400" />
            <div className="flex gap-1.5">
              {([['all', 'الكل'], ['today', 'اليوم'], ['week', 'آخر أسبوع'], ['month', 'هذا الشهر'], ['custom', 'مخصص']] as const).map(([key, label]) => (
                <button key={key} onClick={() => { setDatePreset(key); setPage(0) }}
                  className={`px-3 py-2 rounded-lg text-[11px] font-medium transition-all whitespace-nowrap ${datePreset === key ? 'bg-navy-900 text-white shadow-premium-md' : 'bg-white text-gray-500 hover:bg-surface-muted border border-surface-border/60'}`}>
                  {label}
                </button>
              ))}
            </div>
            {datePreset === 'custom' && (
              <div className="flex items-center gap-2">
                <input type="date" value={dateFrom} onChange={e => { setDateFrom(e.target.value); setPage(0) }}
                  className="px-3 py-2 bg-white border border-surface-border/60 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-primary-500/15 transition-all" />
                <span className="text-gray-400 text-xs">إلى</span>
                <input type="date" value={dateTo} onChange={e => { setDateTo(e.target.value); setPage(0) }}
                  className="px-3 py-2 bg-white border border-surface-border/60 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-primary-500/15 transition-all" />
              </div>
            )}
          </div>
          <div className="flex gap-1.5">
            {[{ key: 'all', label: 'كل الدفع' }, { key: 'pending', label: 'معلق' }, { key: 'confirmed', label: 'مدفوع' }, { key: 'failed', label: 'فشل' }].map(f => (
              <button key={f.key} onClick={() => { setPayFilter(f.key); setPage(0) }}
                className={`px-3 py-2 rounded-lg text-[11px] font-medium transition-all whitespace-nowrap ${payFilter === f.key ? 'bg-navy-900 text-white shadow-premium-md' : 'bg-white text-gray-500 hover:bg-surface-muted border border-surface-border/60'}`}>
                {f.label}
              </button>
            ))}
          </div>
          <div className="flex gap-1.5">
            {[{ key: 'all', label: 'كل الأنواع' }, { key: 'regular', label: 'عادي' }, { key: 'subscription', label: 'باقة' }, { key: 'bag_offer', label: '👜 شنطة' }].map(f => (
              <button key={f.key} onClick={() => { setTypeFilter(f.key); setPage(0) }}
                className={`px-3 py-2 rounded-lg text-[11px] font-medium transition-all whitespace-nowrap ${typeFilter === f.key ? 'bg-navy-900 text-white shadow-premium-md' : 'bg-white text-gray-500 hover:bg-surface-muted border border-surface-border/60'}`}>
                {f.label}
              </button>
            ))}
          </div>
        </div>
      </motion.div>

      {selected.size > 0 && (
        <motion.div initial={{ opacity: 0, y: -5 }} animate={{ opacity: 1, y: 0 }}
          className="flex items-center gap-3 bg-primary-50 border border-primary-200 rounded-xl px-4 py-3">
          <input type="checkbox" checked={selected.size === filtered.length} onChange={toggleSelectAll}
            className="w-4 h-4 rounded border-gray-300 text-primary-500 focus:ring-primary-500/20 cursor-pointer" />
          <span className="text-sm font-medium text-primary-700">تم تحديد {selected.size} طلب</span>
          <button onClick={bulkAdvanceStatus} disabled={bulkUpdating}
            className="mr-auto flex items-center gap-2 bg-gradient-to-l from-primary-500 to-primary-600 text-white px-4 py-2 rounded-xl text-sm font-medium hover:shadow-glow-green transition-all disabled:opacity-50">
            <ArrowRight size={14} />
            {bulkUpdating ? 'جاري التحديث...' : 'تقديم الحالة للمحدد'}
          </button>
          <button onClick={() => setSelected(new Set())} className="text-sm text-gray-500 hover:text-gray-700 transition-colors">
            إلغاء التحديد
          </button>
        </motion.div>
      )}

      {loading ? (
        <PageSkeleton stats={0} tableRows={6} tableCols={6} />
      ) : (
        <>
          <DataTable columns={columns} data={filtered} emptyMessage="لا توجد طلبات" pageSize={PAGE_SIZE} />
          {totalPages > 1 && (
            <div className="flex items-center justify-between mt-3">
              <span className="text-xs text-gray-400">صفحة {page + 1} من {totalPages}</span>
              <div className="flex items-center gap-1">
                <button onClick={() => setPage(p => p - 1)} disabled={page === 0}
                  className="w-8 h-8 flex items-center justify-center rounded-lg hover:bg-surface-muted disabled:opacity-30 disabled:cursor-not-allowed transition-colors">
                  <span className="text-gray-600 text-sm">›</span>
                </button>
                {Array.from({ length: Math.min(totalPages, 5) }, (_, i) => {
                  const pageNum = totalPages <= 5 ? i : page < 3 ? i : page > totalPages - 4 ? totalPages - 5 + i : page - 2 + i
                  return (
                    <button key={pageNum} onClick={() => setPage(pageNum)}
                      className={`w-8 h-8 rounded-lg text-xs font-medium transition-all ${page === pageNum ? 'bg-navy-900 text-white shadow-premium-md' : 'text-gray-500 hover:bg-surface-muted'}`}>
                      {pageNum + 1}
                    </button>
                  )
                })}
                <button onClick={() => setPage(p => p + 1)} disabled={page >= totalPages - 1}
                  className="w-8 h-8 flex items-center justify-center rounded-lg hover:bg-surface-muted disabled:opacity-30 disabled:cursor-not-allowed transition-colors">
                  <span className="text-gray-600 text-sm">‹</span>
                </button>
              </div>
            </div>
          )}
        </>
      )}

      <Modal open={!!detail} onClose={() => setDetail(null)} title={`تفاصيل الطلب ${detail?.order_number ?? ''}`}>
        {detail && (
          <div className="space-y-4">
            <div className="grid grid-cols-2 gap-3">
              {[
                { label: 'العميل', value: <div><p>{detail.customer?.name}</p>{detail.customer?.phone && <p className="text-[11px] text-gray-400 font-normal mt-0.5" dir="ltr">{detail.customer.phone}</p>}</div> },
                { label: 'الحالة', value: <Badge variant={statusVariant[detail.status]}>{ORDER_STATUS_LABELS[detail.status as OrderStatus]}</Badge> },
                { label: 'المبلغ', value: `${detail.total?.toFixed(2) ?? '—'} ج.م` },
                ...(detail.discount > 0 ? [{ label: '🏷️ كوبون', value: <div><Badge variant="info">-{Number(detail.discount).toFixed(2)} ج.م</Badge>{detail.coupon_code && <p className="text-[10px] text-gray-400 mt-0.5 font-mono">{detail.coupon_code}</p>}</div> }] : []),
                ...(detail.gift_included ? [{ label: 'هدية ترحيبية', value: <Badge variant="success">🎁 يشمل هدية</Badge> }] : []),
                { label: 'الدفع', value: <div>
                  <Badge variant={detail.payment_status === 'confirmed' ? 'success' : detail.payment_status === 'failed' ? 'danger' : 'warning'}>
                    {detail.payment_status === 'confirmed' ? 'مدفوع' : detail.payment_status === 'failed' ? 'فشل' : 'معلق'}
                  </Badge>
                  <p className="text-[10px] text-gray-400 mt-0.5">
                    {{ cash: 'كاش', visa: 'فيزا', e_wallet: 'محفظة', instapay: 'إنستاباي' }[detail.payment_method as string] ?? detail.payment_method}
                  </p>
                </div> },
              ].map((item, i) => (
                <div key={i} className="bg-surface-muted/50 rounded-xl p-3">
                  <p className="text-[10px] text-gray-400 mb-0.5">{item.label}</p>
                  <div className="text-sm font-semibold text-gray-800">{item.value}</div>
                </div>
              ))}
            </div>

            {Array.isArray(detail.items) && detail.items.length > 0 && (
              <div className="bg-surface-muted/30 rounded-xl p-3 border border-surface-border/60">
                <div className="flex items-center justify-between mb-2">
                  <p className="text-[10px] text-gray-400 font-medium">القطع ({detail.items.length})</p>
                  {EDITABLE_STATUSES.includes(detail.status) ? (
                    <PermissionGate permission="orders.edit">
                      <button onClick={() => openItemsEdit(detail)}
                        className="text-[11px] text-blue-600 hover:underline font-medium flex items-center gap-1">
                        <Pencil size={11} /> عدّل القطع
                      </button>
                    </PermissionGate>
                  ) : (
                    <span className="text-[10px] text-gray-400">
                      مقفول — الطلب دخل {ORDER_STATUS_LABELS[detail.status as OrderStatus] ?? detail.status}
                    </span>
                  )}
                </div>
                <div className="space-y-1.5">
                  {detail.items.map((item: any, i: number) => (
                    <div key={i} className="flex items-center justify-between text-sm">
                      <div className="flex items-center gap-2">
                        <span className="text-gray-800 font-medium">{item.name}</span>
                        {item.size && (
                          <span className="text-[10px] text-sky-700 bg-sky-50 border border-sky-200 px-1.5 py-0.5 rounded whitespace-nowrap">
                            {item.size} م
                          </span>
                        )}
                        <span className="text-[10px] text-gray-400 bg-surface-muted px-1.5 py-0.5 rounded">
                          {SERVICE_TYPE_LABELS[item.service_type as ServiceType] ?? item.service_type}
                        </span>
                      </div>
                      <div className="flex items-center gap-3 text-gray-500">
                        <span className="text-xs">{item.area_m2
                          ? `${unitsOf(item)} ${/[x×*]/.test(item.size ?? '') ? 'م²' : 'م'}${item.quantity > 1 ? ` (${item.quantity} قطع)` : ''}`
                          : item.size ? `${item.quantity} ${/[x×*]/.test(item.size) ? 'م²' : 'م'}` : `×${item.quantity}`}</span>
                        <span className="font-semibold text-gray-700">{lineTotal(item).toFixed(2)} ج.م</span>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {detail.notes && (
              <div className="bg-amber-50/50 rounded-xl p-3 border border-amber-100">
                <p className="text-[10px] text-amber-600 mb-0.5">ملاحظات</p>
                <p className="text-sm text-amber-800">{detail.notes}</p>
              </div>
            )}

            {['cancelled', 'refunded'].includes(detail.status) && detail.cancellation_reason && (
              <div className="bg-red-50/50 rounded-xl p-3 border border-red-100">
                <div className="flex items-center gap-2 mb-1">
                  <p className="text-[10px] text-red-600">الإلغاء</p>
                  <span className={`text-[10px] px-2 py-0.5 rounded-full font-semibold ${detail.cancelled_by === 'admin' ? 'bg-orange-100 text-orange-600' : 'bg-red-100 text-red-600'}`}>
                    {detail.cancelled_by === 'admin' ? 'بواسطة الأدمن' : 'بواسطة العميل'}
                  </span>
                </div>
                <p className="text-sm text-red-800">{detail.cancellation_reason}</p>
                {detail.refund_amount > 0 && (
                  <p className="text-sm font-semibold text-red-700 mt-1">💰 مبلغ مسترد: {Number(detail.refund_amount).toFixed(2)} ج.م</p>
                )}
                {detail.cancellation_fee > 0 && (
                  <p className="text-sm font-semibold text-red-700 mt-1">💰 رسوم إلغاء: {Number(detail.cancellation_fee).toFixed(2)} ج.م</p>
                )}
                {detail.cancelled_at && (
                  <p className="text-[10px] text-red-400 mt-1">{new Date(detail.cancelled_at).toLocaleString('ar-EG')}</p>
                )}
              </div>
            )}

            {detail.payment_status !== 'confirmed' && !['cancelled', 'refunded'].includes(detail.status) && (
              <div className="flex gap-2">
                <button onClick={async () => {
                  await supabase.from('orders').update({ payment_status: 'confirmed' }).eq('id', detail.id)
                  logAuditClient('confirm_payment', 'order', detail.id, { order_number: detail.order_number })
                  setDetail({ ...detail, payment_status: 'confirmed' })
                  setOrders(prev => prev.map(o => o.id === detail.id ? { ...o, payment_status: 'confirmed' } : o))
                  toast('تم تأكيد الدفع')
                }} className="flex-1 flex items-center justify-center gap-2 bg-emerald-500 text-white p-2.5 rounded-xl font-semibold text-sm hover:bg-emerald-600 transition-colors">
                  تأكيد الدفع ✓
                </button>
                {detail.payment_status !== 'failed' && (
                  <button onClick={async () => {
                    await supabase.from('orders').update({ payment_status: 'failed' }).eq('id', detail.id)
                    logAuditClient('reject_payment', 'order', detail.id, { order_number: detail.order_number })
                    setDetail({ ...detail, payment_status: 'failed' })
                    setOrders(prev => prev.map(o => o.id === detail.id ? { ...o, payment_status: 'failed' } : o))
                    toast('تم رفض الدفع')
                  }} className="px-4 py-2.5 border border-red-200 text-red-500 rounded-xl text-sm font-medium hover:bg-red-50 transition-colors">
                    رفض
                  </button>
                )}
              </div>
            )}

            {['pending', 'assigned'].includes(detail.status) && !detail.notes?.includes('[من المحل]') && hasPermission('orders.assign') && (
              <div>
                <p className="text-xs font-medium text-gray-500 mb-1.5">{detail.driver_id ? 'تغيير السائق' : 'تعيين سائق'}</p>
                <select value={detail.driver_id ?? ''} onChange={e => { if (e.target.value && e.target.value !== detail.driver_id) assignDriver(detail.id, e.target.value) }} className={inputClass}>
                  {!detail.driver_id && <option value="">اختر سائق...</option>}
                  {drivers.map(d => <option key={d.id} value={d.id}>{d.name} — {d.phone}</option>)}
                </select>
              </div>
            )}

            {detail.driver && !detail.notes?.includes('[من المحل]') && (
              <div className="bg-blue-50/50 rounded-xl p-3 border border-blue-100">
                <p className="text-[10px] text-blue-600 mb-0.5">السائق الحالي</p>
                <p className="text-sm font-semibold text-blue-800">{detail.driver.name} — {detail.driver.phone}</p>
              </div>
            )}

            <div className="bg-surface-muted/30 rounded-xl p-3 border border-navy-100">
              <p className="text-[10px] text-gray-400 mb-2 font-medium">المحادثة</p>
              {msgsLoading ? (
                <p className="text-xs text-gray-400 text-center py-4">جاري التحميل...</p>
              ) : messages.length === 0 ? (
                <p className="text-xs text-gray-400 text-center py-4">لا توجد رسائل</p>
              ) : (
                <div className="space-y-2 max-h-60 overflow-y-auto">
                  {messages.map(msg => (
                    <div key={msg.id} className={`flex flex-col ${msg.sender?.role === 'driver' ? 'items-start' : 'items-end'}`}>
                      <p className="text-[10px] text-gray-400 mb-0.5">{msg.sender?.name} — {msg.sender?.role === 'driver' ? 'سائق' : 'عميل'}</p>
                      <div className={`px-3 py-2 rounded-xl max-w-[80%] text-sm ${msg.sender?.role === 'driver' ? 'bg-blue-50 text-blue-800' : 'bg-green-50 text-green-800'}`}>
                        {msg.body}
                      </div>
                      <p className="text-[9px] text-gray-300 mt-0.5">{new Date(msg.created_at).toLocaleString('ar-EG', { hour: '2-digit', minute: '2-digit', day: 'numeric', month: 'short' })}</p>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="flex gap-2 pt-2">
              {(() => {
                const isWalkin = detail.notes?.includes('[من المحل]')
                const flow = isWalkin ? walkinStatusFlow : statusFlow
                const next = flow[detail.status]
                return next && hasPermission('orders.edit') ? (
                  <button onClick={() => setAdvanceConfirm({
                      id: detail.id, orderNumber: detail.order_number,
                      from: detail.status, to: next,
                    })}
                    disabled={advancingIds.has(detail.id)}
                    className="flex-1 flex items-center justify-center gap-2 bg-gradient-to-l from-primary-500 to-primary-600 text-white p-3 rounded-xl font-semibold text-sm hover:shadow-glow-green transition-all disabled:opacity-60 disabled:cursor-not-allowed">
                    <ArrowRight size={16} /> {ORDER_STATUS_LABELS[next as OrderStatus]}
                  </button>
                ) : null
              })()}
              {!['delivered', 'cancelled', 'refunded'].includes(detail.status) && hasPermission('orders.delete') && (
                <button onClick={() => openCancelModal(detail.id)}
                  className="px-4 py-3 border border-red-200 text-red-500 rounded-xl text-sm font-medium hover:bg-red-50 transition-colors">
                  إلغاء
                </button>
              )}
            </div>
          </div>
        )}
      </Modal>

      {/* تعديل قطع طلب قائم. السعر النهائي والخصم بيتحسبوا على السيرفر —
          اللي هنا تقدير بيبان للموظف قبل ما يأكد. */}
      <Modal open={!!itemsEdit} onClose={() => setItemsEdit(null)}
        title={`تعديل قطع الطلب ${itemsEdit?.order?.order_number ?? ''}`}>
        {itemsEdit && (() => {
          const newSub = itemsEdit.items.reduce((s, i) => s + lineTotal(i), 0)
          const fee = Number(itemsEdit.order.delivery_fee) || 0
          const oldSub = Number(itemsEdit.order.subtotal) || 0
          const oldTotal = Number(itemsEdit.order.total) || 0
          const count = itemsEdit.items.reduce((s, i) => s + Math.ceil(unitsOf(i)), 0)
          // العدد هنا قطع؛ سطر بمقاس بيزيد قطعة تانية بنفس المقاس
          const setQty = (idx: number, q: number) => setItemsEdit(st => st && ({
            ...st, items: st.items.map((it, i) => {
              if (i !== idx) return it
              const next = Math.max(1, q)
              return unitsOf({ ...it, quantity: next }) > 500 ? it : { ...it, quantity: next }
            }),
          }))
          return (
            <div className="space-y-3">
              <div className="space-y-1.5 max-h-64 overflow-auto">
                {itemsEdit.items.map((it, i) => (
                  <div key={i} className={`flex items-center gap-2 border rounded-xl px-2.5 py-2 ${
                    ePick.idx === i ? 'border-sky-400 bg-sky-50/60' : 'border-surface-border'}`}>
                    <span className="flex-1 min-w-0">
                      <span className="text-sm font-medium block truncate">{it.name}</span>
                      <span className="text-[10px] text-gray-400">
                        {SERVICE_TYPE_LABELS[it.service_type as ServiceType] ?? it.service_type}
                        {' · '}{it.price} ج.م
                        {it.area_m2 ? ` × ${unitsOf(it)} ${/[x×*]/.test(it.size ?? '') ? 'م²' : 'م'}` : ''}
                      </span>
                    </span>
                    <div className="flex items-center gap-1 shrink-0">
                      <button type="button" onClick={() => setQty(i, it.quantity - 1)}
                        className="w-7 h-7 rounded-lg bg-surface-muted text-gray-600 font-bold">−</button>
                      <span className="w-8 text-center text-sm font-semibold">{it.quantity}</span>
                      <button type="button" onClick={() => setQty(i, it.quantity + 1)}
                        className="w-7 h-7 rounded-lg bg-surface-muted text-gray-600 font-bold">+</button>
                    </div>
                    <span className="w-20 text-left text-sm font-semibold shrink-0">
                      {lineTotal(it).toFixed(2)}
                    </span>
                    <button type="button" title="عدّل النوع أو المقاس"
                      onClick={() => setEPick({
                        idx: i, item_type: it.name, service_type: it.service_type,
                        quantity: Math.max(1, Number(it.quantity) || 1), ...splitSize(it.size),
                      })}
                      className="p-1 text-sky-600 hover:bg-sky-50 rounded-lg shrink-0">
                      <Pencil size={14} />
                    </button>
                    <button type="button" title="شيل الصنف"
                      onClick={() => {
                        // شيل سطر بيزحزح الفهارس، فالمحرّر لازم يقفل وإلا
                        // «احفظ السطر» هتكتب على سطر تاني غير اللي فتحته
                        setEPick(EPICK0)
                        setItemsEdit(st => st && ({ ...st, items: st.items.filter((_, j) => j !== i) }))
                      }}
                      className="p-1 text-rose-500 hover:bg-rose-50 rounded-lg shrink-0">
                      <Trash2 size={14} />
                    </button>
                  </div>
                ))}
              </div>

              <div>
                <label className="block text-[10px] text-gray-400 mb-1">
                  {ePick.idx === null ? 'أضف صنف' : 'تعديل السطر — غيّر النوع أو المقاس'}
                </label>
                <div className={`rounded-xl p-2.5 space-y-2 border ${ePick.idx === null
                  ? 'border-surface-border bg-white' : 'border-sky-300 bg-sky-50/50'}`}>
                  <ItemPicker prices={prices}
                    value={{ item_type: ePick.item_type, service_type: ePick.service_type }}
                    onChange={v => setEPick(st => ({ ...st, item_type: v.item_type, service_type: v.service_type, len: '', wid: '' }))} />
                  {(() => {
                    // نفس خانات شاشة إنشاء الطلب بالحرف: الموظف بيكتب المقاس
                    // والمساحة بتطلع منه بالكسر، والسعر بيتحسب قدامه قبل ما يضيف
                    const row = prices.find(p => p.item_type === ePick.item_type && p.service_type === ePick.service_type)
                    const bySqm = row?.unit === 'sqm'
                    const measured = bySqm || row?.unit === 'meter'
                    const l = parseFloat(ePick.len), w = parseFloat(ePick.wid)
                    const area = bySqm
                      ? (l > 0 && w > 0 ? Math.round(l * w * 100) / 100 : 0)
                      : (l > 0 ? Math.round(l * 100) / 100 : 0)
                    const uLabel = bySqm ? 'م²' : 'م'
                    const qty = Math.max(1, ePick.quantity || 1)
                    return (
                      <>
                        {measured && (
                          <div className="flex items-end gap-2">
                            <div className="flex-1">
                              <label className="block text-[10px] text-gray-400 mb-1">{bySqm ? 'الطول (متر)' : 'عرض الستارة (متر)'}</label>
                              <input type="number" min={0} max={30} step="0.1" dir="ltr" placeholder="0" className={inputClass}
                                value={ePick.len} onChange={e => setEPick(st => ({ ...st, len: e.target.value }))} />
                            </div>
                            {bySqm && <span className="pb-3 text-gray-400">×</span>}
                            {bySqm && (
                              <div className="flex-1">
                                <label className="block text-[10px] text-gray-400 mb-1">العرض (متر)</label>
                                <input type="number" min={0} max={30} step="0.1" dir="ltr" placeholder="0" className={inputClass}
                                  value={ePick.wid} onChange={e => setEPick(st => ({ ...st, wid: e.target.value }))} />
                              </div>
                            )}
                            <div className="pb-2.5 text-xs font-semibold text-gray-600 whitespace-nowrap">
                              {area > 0
                                ? `= ${Math.round(area * qty * 100) / 100} ${uLabel} · ${(Math.round(area * qty * (row?.price ?? 0) * 100) / 100).toFixed(2)} ج.م`
                                : `= — ${uLabel}`}
                            </div>
                          </div>
                        )}
                        <div className="flex gap-2">
                          <input type="number" min={1} aria-label="عدد القطع" className={inputClass + ' w-20'}
                            value={ePick.quantity} onChange={e => setEPick(st => ({ ...st, quantity: Math.max(1, +e.target.value || 1) }))} />
                          <button type="button" onClick={applyEPick} disabled={!ePick.item_type || !ePick.service_type}
                            className="flex-1 bg-primary-50 text-primary-600 border border-primary-200 rounded-xl text-sm font-semibold hover:bg-primary-100 disabled:opacity-40">
                            {ePick.idx === null ? '+ أضف للطلب' : '✓ احفظ السطر'}
                          </button>
                          {ePick.idx !== null && (
                            <button type="button" onClick={() => setEPick(EPICK0)}
                              className="px-3 border border-surface-border rounded-xl text-sm">إلغاء</button>
                          )}
                        </div>
                      </>
                    )
                  })()}
                </div>
              </div>

              <div className="border border-surface-border rounded-xl p-3 text-sm space-y-1 bg-surface-muted/20">
                <div className="flex justify-between text-gray-500">
                  <span>الخدمات</span>
                  <span>{oldSub.toFixed(2)} ← <b className="text-gray-800">{newSub.toFixed(2)}</b></span>
                </div>
                <div className="flex justify-between text-gray-500">
                  <span>عدد القطع</span>
                  <span>{itemsEdit.order.items_count} ← <b className="text-gray-800">{count}</b></span>
                </div>
                {fee > 0 && (
                  <div className="flex justify-between text-gray-500"><span>توصيل</span><span>{fee.toFixed(2)}</span></div>
                )}
                <p className="text-[10px] text-gray-400 pt-1">
                  الخصم هيتحسب من جديد على السيرفر وهيتطبق على القطع الجديدة كمان.
                  الإجمالي قبل الخصم: <b>{(newSub + fee).toFixed(2)}</b> — كان {oldTotal.toFixed(2)}
                </p>
              </div>

              <div className="flex gap-2">
                <button type="button" onClick={() => { setEPick(EPICK0); setItemsEdit(null) }}
                  className="flex-1 border border-surface-border rounded-xl py-2.5 text-sm">إلغاء</button>
                <button type="button" onClick={saveItemsEdit} disabled={savingItems}
                  className="flex-1 bg-navy-900 text-white rounded-xl py-2.5 text-sm font-semibold disabled:opacity-50">
                  {savingItems ? 'جاري الحفظ…' : 'احفظ التعديل'}
                </button>
              </div>
            </div>
          )
        })()}
      </Modal>

      <Modal open={showAdd} onClose={() => setShowAdd(false)} title="طلب جديد">
        <form onSubmit={handleAddOrder} className="space-y-4">
          <div>
            <label className="block text-xs font-medium text-gray-500 mb-1.5">نوع الطلب</label>
            <div className="flex gap-2">
              <button type="button" onClick={() => setForm({ ...form, order_type: 'delivery' })}
                className={`flex-1 p-2.5 rounded-xl text-sm font-semibold transition-all ${form.order_type === 'delivery' ? 'bg-primary-500 text-white' : 'bg-navy-50 text-gray-500 hover:bg-navy-100'}`}>
                توصيل
              </button>
              <button type="button" onClick={() => setForm({ ...form, order_type: 'walkin' })}
                className={`flex-1 p-2.5 rounded-xl text-sm font-semibold transition-all ${form.order_type === 'walkin' ? 'bg-accent-orange text-white' : 'bg-navy-50 text-gray-500 hover:bg-navy-100'}`}>
                من المحل
              </button>
            </div>
          </div>
          {form.order_type === 'delivery' ? (
          <div>
            <label className="block text-xs font-medium text-gray-500 mb-1.5">العميل <span className="text-red-400">*</span></label>
            <CustomerPicker customers={customers} value={form.customer_id}
              onChange={id => setForm({ ...form, customer_id: id, address_id: '' })}
              onCreated={loadDriversCustomers} />
            <div className="mt-3">
              <label className="block text-xs font-medium text-gray-500 mb-1.5">
                عنوان الاستلام <span className="text-red-400">*</span>
              </label>
              <LocationPicker
                customerId={form.customer_id || null}
                addresses={custAddresses}
                value={form.address_id || null}
                onChange={id => setForm({ ...form, address_id: id ?? '' })}
                onSaved={() => loadAddresses(form.customer_id)} />
            </div>
          </div>
          ) : (
          <div>
            <label className="block text-xs font-medium text-gray-500 mb-1.5">العميل <span className="text-red-400">*</span></label>
            <CustomerPicker customers={customers} value={form.customer_id}
              onChange={id => setForm({ ...form, customer_id: id })}
              onCreated={loadDriversCustomers} />
          </div>
          )}
          <div className="border border-surface-border rounded-xl p-3 space-y-3 bg-surface-muted/20">
            <label className="block text-xs font-semibold text-gray-600">القطع <span className="text-red-400">*</span></label>

            {orderItems.length > 0 && (
              <div className="space-y-1.5">
                {orderItems.map((it, i) => (
                  <div key={i} className="flex items-center gap-2 bg-white border border-surface-border/60 rounded-lg px-2.5 py-2">
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-1.5">
                        <span className="text-sm font-medium text-gray-800 truncate">{it.name}</span>
                        {it.size && <span className="text-[10px] text-sky-700 bg-sky-50 border border-sky-200 px-1.5 py-0.5 rounded whitespace-nowrap">{it.size} م</span>}
                        <span className="text-[10px] text-gray-400 bg-surface-muted px-1.5 py-0.5 rounded">{SERVICE_TYPE_LABELS[it.service_type as ServiceType] ?? it.service_type}</span>
                      </div>
                      <span className="text-[11px] text-gray-400">
                        {/* المساحة بتتحط هنا بالكسر زي ما هي، والضرب مكتوب كامل
                            عشان الموظف يشوف الرقم جه منين قبل ما يحفظ */}
                        {it.price} ج.م × {it.area_m2
                          ? `${it.area_m2} ${/[x×*]/.test(it.size ?? '') ? 'م²' : 'م'}${it.quantity > 1 ? ` × ${it.quantity}` : ''}`
                          : it.quantity} = {lineTotal(it).toFixed(2)} ج.م
                      </span>
                    </div>
                    <div className="flex items-center gap-1 flex-none">
                      <button type="button" onClick={() => updateOrderItemQty(i, -1)} className="w-7 h-7 rounded-lg bg-surface-muted text-gray-600 hover:bg-surface-border flex items-center justify-center">−</button>
                      <span className="w-6 text-center text-sm font-semibold">{it.quantity}</span>
                      <button type="button" onClick={() => updateOrderItemQty(i, 1)} className="w-7 h-7 rounded-lg bg-primary-500 text-white hover:bg-primary-600 flex items-center justify-center">+</button>
                      <button type="button" onClick={() => removeOrderItem(i)} className="w-7 h-7 rounded-lg bg-red-50 text-red-500 hover:bg-red-100 flex items-center justify-center">×</button>
                    </div>
                  </div>
                ))}
              </div>
            )}

            <div className="space-y-2">
              <div>
                <label className="block text-[10px] text-gray-400 mb-1">القطعة والخدمة</label>
                <ItemPicker
                  prices={prices}
                  value={{ item_type: pick.item_type, service_type: pick.service_type }}
                  onChange={v => setPick({ ...pick, item_type: v.item_type, service_type: v.service_type, len: '', wid: '' })}
                />
              </div>
              {(() => {
                const row = prices.find(p => p.item_type === pick.item_type && p.service_type === pick.service_type)
                const bySqm = row?.unit === 'sqm'
                const measured = bySqm || row?.unit === 'meter'
                const l = parseFloat(pick.len), w = parseFloat(pick.wid)
                // بالكسر زي ما الموظف كتبه — من غير تقريب لفوق
                const area = bySqm
                  ? (l > 0 && w > 0 ? Math.round(l * w * 100) / 100 : 0)
                  : (l > 0 ? Math.round(l * 100) / 100 : 0)
                const uLabel = bySqm ? 'م²' : 'م'
                return (
                  <>
                    {measured && (
                      <div className="flex items-end gap-2">
                        <div className="flex-1">
                          <label className="block text-[10px] text-gray-400 mb-1">{bySqm ? 'الطول (متر)' : 'عرض الستارة (متر)'}</label>
                          <input type="number" min={0} max={30} step="0.1" value={pick.len} onChange={e => setPick({ ...pick, len: e.target.value })} className={inputClass} placeholder="0" dir="ltr" />
                        </div>
                        {bySqm && <span className="pb-3 text-gray-400">×</span>}
                        {bySqm && (
                        <div className="flex-1">
                          <label className="block text-[10px] text-gray-400 mb-1">العرض (متر)</label>
                          <input type="number" min={0} max={30} step="0.1" value={pick.wid} onChange={e => setPick({ ...pick, wid: e.target.value })} className={inputClass} placeholder="0" dir="ltr" />
                        </div>
                        )}
                        <div className="pb-2.5 text-xs font-semibold text-gray-600 whitespace-nowrap">
                          {area > 0 ? `= ${area} ${uLabel} · ${(Math.round(area * (row?.price ?? 0) * 100) / 100).toFixed(2)} ج.م` : `= — ${uLabel}`}
                        </div>
                      </div>
                    )}
                    <div className="flex gap-2">
                      {!measured && (
                        <input type="number" min={1} value={pick.quantity} onChange={e => setPick({ ...pick, quantity: Math.max(1, +e.target.value || 1) })} className={inputClass + ' w-24'} aria-label="العدد" />
                      )}
                      <button type="button" onClick={addPickToOrder} className="flex-1 bg-primary-50 text-primary-600 border border-primary-200 rounded-xl text-sm font-semibold hover:bg-primary-100 transition-colors">+ أضف للطلب</button>
                    </div>
                  </>
                )
              })()}
            </div>

            {orderItems.length > 0 && (
              <div className="flex items-center justify-between pt-2 border-t border-surface-border/60 text-sm">
                <span className="text-gray-500">{orderCount} قطعة{form.order_type === 'delivery' && deliveryFeeSetting > 0 ? ` + توصيل ${deliveryFeeSetting} ج.م` : ''}</span>
                <span className="font-bold text-gray-800">
                  الإجمالي: {Math.max(0, orderSubtotal
                    + (form.order_type === 'delivery' ? deliveryFeeSetting : 0)
                    - Math.min(promoFinal + manualDiscount, orderSubtotal)
                  ).toFixed(2)} ج.م
                </span>
              </div>
            )}
          </div>
          {/* الحملة بتتطبق لوحدها زي التطبيق بالظبط — السطر ده عشان الموظف يشوفها قبل ما يحفظ */}
          {autoPromo && (
            <div className={`border rounded-xl px-3 py-2.5 ${promoEdited
              ? 'border-amber-300 bg-amber-50/70' : 'border-emerald-200 bg-emerald-50/60'}`}>
              <div className="flex items-center justify-between gap-2">
                <span className={`text-xs font-medium ${promoEdited ? 'text-amber-900' : 'text-emerald-800'}`}>
                  🎉 {autoPromo.name}
                  <span className="text-[11px] font-normal opacity-80">
                    {promoEdited ? ' — معدّل يدويًا' : ' — بيتطبق تلقائي'}
                  </span>
                </span>
                <span className="flex items-center gap-1 shrink-0">
                  <span className="text-xs text-gray-500">−</span>
                  <input type="number" min={0} max={orderSubtotal} dir="ltr"
                    value={promoOverride ?? promoAuto.toFixed(2)}
                    onChange={e => setPromoOverride(e.target.value)}
                    className={`w-24 border rounded-lg px-2 py-1 text-sm font-bold text-left ${
                      promoEdited ? 'border-amber-300 bg-white text-amber-800'
                                  : 'border-emerald-200 bg-white text-emerald-700'}`} />
                  <span className="text-xs text-gray-500">ج.م</span>
                </span>
              </div>
              {promoEdited && (
                <p className="text-[11px] text-amber-800 mt-1.5">
                  المحسوب تلقائي <b>{promoAuto.toFixed(2)}</b> — هيتسجّل الرقمين على الطلب
                  <button type="button" onClick={() => setPromoOverride(null)}
                    className="mr-2 underline hover:no-underline">رجّع الأصلي</button>
                </p>
              )}
            </div>
          )}
          <div className="border border-surface-border rounded-xl p-3 space-y-2.5 bg-surface-muted/20">
            <div className="flex items-center justify-between">
              <label className="text-xs font-medium text-gray-500">خصم إضافي (اختياري)</label>
              {(manualDiscount > 0 || promoFinal > 0) && (
                <span className="text-[11px] text-emerald-600 font-medium">
                  المطلوب: {Math.max(0, orderSubtotal + (form.order_type === 'walkin' ? 0 : deliveryFeeSetting) - Math.min(promoFinal + manualDiscount, orderSubtotal)).toFixed(2)} ج.م
                </span>
              )}
            </div>
            <div className="flex gap-2">
              {/* مبلغ أو نسبة — المحفوظ مبلغ في الحالتين */}
              <div className="flex rounded-xl border border-surface-border overflow-hidden shrink-0">
                {([['amount', 'ج.م'], ['percent', '%']] as const).map(([k, lbl]) => (
                  <button key={k} type="button"
                    onClick={() => setForm({ ...form, discount_kind: k })}
                    className={`px-3 text-xs font-semibold transition-colors ${
                      form.discount_kind === k
                        ? 'bg-navy-900 text-white'
                        : 'bg-white text-gray-500 hover:bg-surface-muted'}`}>
                    {lbl}
                  </button>
                ))}
              </div>
              <input type="number" min={0} max={form.discount_kind === 'percent' ? 100 : orderSubtotal}
                value={form.discount || ''}
                onChange={e => setForm({ ...form, discount: Number(e.target.value) || 0 })}
                className={inputClass + ' flex-1'} dir="ltr"
                placeholder={form.discount_kind === 'percent' ? 'النسبة' : 'المبلغ'} />
            </div>
            {/* السبب على سطره عشان يبان ويتكتب فيه براحة — واختياري */}
            <input type="text" value={form.discount_label}
              onChange={e => setForm({ ...form, discount_label: e.target.value })}
              className={inputClass} placeholder="سبب الخصم (اختياري) — مثال: عميل دائم" />
            {form.discount_kind === 'percent' && manualDiscount > 0 && (
              <p className="text-[11px] text-navy-700 font-medium">
                {Number(form.discount)}% من {orderSubtotal.toFixed(2)} = <b>{manualDiscount.toFixed(2)} ج.م</b>
              </p>
            )}
            <p className="text-[10px] text-gray-400 leading-relaxed">
              الخصم على قيمة الخدمات بس — رسوم التوصيل مش داخلة. السبب اختياري، ولو كتبته بيظهر للعميل وللسائق.
            </p>
          </div>
          <div>
            <label className="block text-xs font-medium text-gray-500 mb-1.5">ملاحظات</label>
            <textarea value={form.notes} onChange={e => setForm({ ...form, notes: e.target.value })} rows={2} className={inputClass + ' resize-none'} placeholder="اختياري" />
          </div>
          <button type="submit" disabled={saving}
            className="w-full bg-gradient-to-l from-primary-500 to-primary-600 text-white p-3 rounded-xl font-semibold hover:shadow-glow-green disabled:opacity-50 transition-all">
            {saving ? 'جاري الحفظ...' : 'إضافة الطلب'}
          </button>
        </form>
      </Modal>

      <Modal open={!!cancelModal} onClose={() => setCancelModal(null)} title={`إلغاء الطلب ${cancelModal?.orderNumber ?? ''}`}>
        <div className="space-y-4">
          {(() => {
            const order = orders.find(o => o.id === cancelModal?.id)
            const isPaid = order?.payment_status === 'confirmed'
            const driverArrived = ['arrived', 'picked_up'].includes(order?.status ?? '') || Number(order?.cancellation_fee) > 0
            const deliveryFee = Number(order?.delivery_fee) || 0
            return isPaid ? (
              <div className="bg-amber-50 border border-amber-200 rounded-xl p-3">
                <p className="text-sm font-semibold text-amber-700">⚠️ هذا الطلب مدفوع — يمكنك تأكيد الاسترداد لاحقاً من المالية</p>
                {driverArrived && <p className="text-xs text-amber-600 mt-1">السائق وصل — رسوم التوصيل ({deliveryFee.toFixed(2)} ج.م) ستُحتسب</p>}
              </div>
            ) : null
          })()}
          <div>
            <label className="block text-xs font-medium text-gray-500 mb-1.5">سبب الإلغاء <span className="text-red-400">*</span></label>
            <textarea
              value={cancelReason}
              onChange={e => setCancelReason(e.target.value)}
              placeholder="اكتب سبب الإلغاء..."
              rows={3}
              className="w-full px-4 py-3 rounded-xl border border-surface-border text-sm focus:ring-2 focus:ring-red-300 focus:border-red-400 outline-none resize-none"
            />
          </div>
          <div className="flex gap-2">
            <button onClick={cancelOrder}
              className="flex-1 bg-red-500 text-white p-3 rounded-xl font-semibold text-sm hover:bg-red-600 transition-colors">
              تأكيد الإلغاء
            </button>
            <button onClick={() => setCancelModal(null)}
              className="px-6 py-3 border border-surface-border rounded-xl text-sm font-medium text-gray-500 hover:bg-gray-50 transition-colors">
              تراجع
            </button>
          </div>
        </div>
      </Modal>

      {/* تأكيد تقديم الحالة. زرار التأكيد مش في نفس مكان الزرار الأصلي،
          عشان دوسة تانية بالغلط ماتقعش عليه. */}
      <Modal open={!!advanceConfirm} onClose={() => setAdvanceConfirm(null)}
        title={`تقديم حالة الطلب ${advanceConfirm?.orderNumber ?? ''}`}>
        {advanceConfirm && (
          <div className="space-y-4">
            <div className="flex items-center justify-center gap-3 py-2">
              <span className="px-3 py-2 rounded-xl bg-gray-100 text-gray-600 text-sm font-medium">
                {ORDER_STATUS_LABELS[advanceConfirm.from as OrderStatus] ?? advanceConfirm.from}
              </span>
              <ArrowRight size={18} className="text-gray-400" />
              <span className="px-3 py-2 rounded-xl bg-primary-50 text-primary-700 text-sm font-bold">
                {ORDER_STATUS_LABELS[advanceConfirm.to as OrderStatus] ?? advanceConfirm.to}
              </span>
            </div>
            <div className="flex gap-2">
              <button onClick={() => setAdvanceConfirm(null)}
                className="flex-1 px-6 py-3 border border-surface-border rounded-xl text-sm font-medium text-gray-500 hover:bg-gray-50 transition-colors">
                تراجع
              </button>
              <button
                onClick={() => {
                  const order = orders.find(o => o.id === advanceConfirm.id)
                    ?? (detail?.id === advanceConfirm.id ? detail : null)
                  setAdvanceConfirm(null)
                  if (order) advanceStatus(order)
                  else { toast('تعذّر قراءة الطلب — جاري التحديث', 'error'); loadOrders() }
                }}
                className="flex-1 bg-gradient-to-l from-primary-500 to-primary-600 text-white p-3 rounded-xl font-semibold text-sm hover:shadow-glow-green transition-all">
                تأكيد التقديم
              </button>
            </div>
          </div>
        )}
      </Modal>
    </div>
    </PermissionGate>
  )
}
