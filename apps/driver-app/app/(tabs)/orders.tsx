import { useEffect, useState, useCallback, useRef } from 'react'
import { View, Text, StyleSheet, FlatList, TouchableOpacity, RefreshControl, Linking, AppState, ScrollView, Platform, TextInput, Image } from 'react-native'
import { useRouter } from 'expo-router'
import { LinearGradient } from 'expo-linear-gradient'
import Animated, { FadeInDown, FadeInRight } from 'react-native-reanimated'
import { Phone, MessageCircle, Navigation, MapPin, Package, Truck, Search, X } from 'lucide-react-native'
import * as Location from 'expo-location'
import { useAuth } from '../../src/contexts/AuthContext'
import { supabase } from '../../src/lib/supabase'
import { useRealtimeDriverOrders } from '../../src/hooks/useRealtimeOrders'
import { useDriverLocation } from '../../src/hooks/useDriverLocation'
import { colors } from '../../src/theme'
import { SkeletonOrderCard } from '../../src/components/Skeleton'
import { useCustomAlert } from '../../src/components/CustomAlert'
import { canTransitionTo } from '../../src/shared/utils'

function getDistanceKm(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const toRad = (v: number) => (v * Math.PI) / 180
  const R = 6371
  const dLat = toRad(lat2 - lat1)
  const dLng = toRad(lng2 - lng1)
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a))
}

type Point = { lat: number; lng: number }

function asPoint(loc: any): Point | null {
  return typeof loc?.lat === 'number' && typeof loc?.lng === 'number'
    ? { lat: loc.lat, lng: loc.lng }
    : null
}

/**
 * Chain the stops into a route instead of ranking each one from wherever the
 * driver happens to be standing.
 *
 * Ranking by distance-from-driver lists an 8 km stop, a 10 km stop and an 11 km
 * stop in that order even when the 8 and the 11 are next door to each other and
 * the 10 is the opposite way - so the driver crosses town and comes back. Taking
 * the nearest stop, then the nearest to THAT one, and so on, is not the shortest
 * route there is, but it removes nearly all of the doubling back.
 *
 * Stops with no usable coordinates keep their incoming order and go last, so a
 * missing location can never hide a job from the driver.
 *
 * Returns the ordered list and the last stop reached, so the next group of stops
 * can carry on from there rather than starting over from the driver.
 */
function routeFrom<T>(items: T[], start: Point | null, locOf: (item: T) => any): { ordered: T[]; end: Point | null } {
  const placed: T[] = []
  const unplaced: T[] = []
  for (const it of items) (asPoint(locOf(it)) ? placed : unplaced).push(it)

  if (!start || placed.length < 2) return { ordered: [...placed, ...unplaced], end: start }

  const remaining = [...placed]
  const ordered: T[] = []
  let cursor: Point = start

  while (remaining.length > 0) {
    let bestIndex = 0
    let bestDist = Infinity
    for (let i = 0; i < remaining.length; i++) {
      const p = asPoint(locOf(remaining[i]))!
      const d = getDistanceKm(cursor.lat, cursor.lng, p.lat, p.lng)
      if (d < bestDist) { bestDist = d; bestIndex = i }
    }
    const [next] = remaining.splice(bestIndex, 1)
    ordered.push(next)
    cursor = asPoint(locOf(next))!
  }

  return { ordered: [...ordered, ...unplaced], end: cursor }
}

/**
 * Status still decides which stops come first - an order the driver has already
 * arrived at must stay at the top. Within each status the stops are chained, and
 * the chain carries on into the next status instead of jumping back to the driver.
 */
function routeByStatus<T extends { status: string }>(
  items: T[],
  priority: Record<string, number>,
  start: Point | null,
  locOf: (item: T) => any,
): T[] {
  const statuses = [...new Set(items.map(o => o.status))]
    .sort((a, b) => (priority[a] ?? 9) - (priority[b] ?? 9))

  const out: T[] = []
  let cursor = start
  for (const st of statuses) {
    const { ordered, end } = routeFrom(items.filter(o => o.status === st), cursor, locOf)
    out.push(...ordered)
    cursor = end
  }
  return out
}

const statusConfig: Record<string, { label: string; color: string; icon: string }> = {
  assigned: { label: 'بانتظار الاستلام', color: '#3b82f6', icon: '📋' },
  arrived: { label: 'وصل لموقع العميل', color: '#6366f1', icon: '📍' },
  picked_up: { label: 'تم الاستلام', color: '#8b5cf6', icon: '📦' },
  processing: { label: 'جاري المعالجة', color: '#06b6d4', icon: '🔄' },
  ready: { label: 'جاهز للتوصيل', color: '#10b981', icon: '✅' },
  delivering: { label: 'جاري التوصيل', color: '#f59e0b', icon: '🛵' },
  delivered: { label: 'تم التوصيل', color: '#10b981', icon: '🎉' },
}

const nextAction: Record<string, { status: string; label: string }> = {
  assigned: { status: 'arrived', label: 'وصلت لموقع العميل' },
  arrived: { status: 'picked_up', label: 'تأكيد الاستلام من العميل' },
  picked_up: { status: 'processing', label: 'وصلت للمغسلة' },
  ready: { status: 'delivering', label: 'بدأت التوصيل' },
  delivering: { status: 'delivered', label: 'تم التسليم للعميل' },
}

const serviceLabel: Record<string, string> = {
  wash: 'غسيل', iron: 'كي', wash_iron: 'غسيل وكي', dry_clean: 'تنظيف جاف', housekeeping: 'تنظيف منازل', carpet: 'سجاد وبطاطين',
}

const paymentMethodLabel: Record<string, { label: string; icon: string }> = {
  cash: { label: 'كاش', icon: '💵' },
  visa: { label: 'فيزا', icon: '💳' },
  e_wallet: { label: 'محفظة', icon: '📱' },
  instapay: { label: 'إنستاباي', icon: '🏦' },
}

const paymentStatusLabel: Record<string, { label: string; color: string }> = {
  pending: { label: 'معلق', color: '#f59e0b' },
  confirmed: { label: 'مؤكد', color: '#10b981' },
  paid: { label: 'مدفوع', color: '#10b981' },
  failed: { label: 'فشل', color: '#ef4444' },
  refunded: { label: 'مسترد', color: '#8b5cf6' },
}

type Filter = 'pickup' | 'delivery' | 'completed'
type DateRange = '7' | '14' | '30' | 'all'
const dateRangeLabels: Record<DateRange, string> = { '7': 'آخر 7 أيام', '14': 'آخر 14 يوم', '30': 'آخر 30 يوم', all: 'الكل' }

export default function DriverOrdersScreen() {
  const { profile } = useAuth()
  const router = useRouter()
  const { showAlert, AlertComponent } = useCustomAlert()
  const [orders, setOrders] = useState<any[]>([])
  const [loading, setLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)
  const [filter, setFilter] = useState<Filter>('pickup')
  const [dateRange, setDateRange] = useState<DateRange>('14')
  const [showDatePicker, setShowDatePicker] = useState(false)
  const [pickupSub, setPickupSub] = useState<'all' | 'waiting' | 'picked_up'>('all')
  const [query, setQuery] = useState('')
  // The card showed a bare count ("9 قطعة"), so a driver at the door had no way
  // to check what he was collecting. The list folds out of that same chip rather
  // than sitting open, because a shift can hold a dozen orders at once and a
  // card per order with fifteen lines in it is a list nobody can scroll.
  const [openItems, setOpenItems] = useState<Record<string, boolean>>({})
  const toggleItems = useCallback((id: string) => {
    setOpenItems(prev => ({ ...prev, [id]: !prev[id] }))
  }, [])
  const driverLocRef = useRef<Point | null>(null)
  // طلبات حالتها بتتبعت دلوقتي — القفل ضد الدوسة المكررة
  const updating = useRef<Set<string>>(new Set())
  const [updatingIds, setUpdatingIds] = useState<Set<string>>(new Set())
  const lastLoadRef = useRef(0)
  const lastLocRef = useRef(0)

  // The ref is what loadOrders reads (keeping it out of its deps, so refreshing
  // the position can never retrigger a load). The state is what the route sort
  // reads, so a position that arrives after the first paint actually re-sorts
  // the list instead of sitting in a ref nothing re-renders for.
  const [driverLoc, setDriverLoc] = useState<Point | null>(null)
  const applyDriverLoc = useCallback((p: Point) => {
    driverLocRef.current = p
    setDriverLoc(prev => (prev && prev.lat === p.lat && prev.lng === p.lng ? prev : p))
  }, [])

  const refreshDriverLoc = useCallback(async () => {
    // GPS first; the last position we stored for this driver is the fallback.
    try {
      const loc = await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Balanced })
      applyDriverLoc({ lat: loc.coords.latitude, lng: loc.coords.longitude })
      return
    } catch {}
    if (!profile) return
    try {
      const { data: dl } = await supabase.from('driver_locations').select('lat, lng').eq('driver_id', profile.id).single()
      if (dl && typeof dl.lat === 'number' && typeof dl.lng === 'number') applyDriverLoc({ lat: dl.lat, lng: dl.lng })
    } catch {}
  }, [profile, applyDriverLoc])

  useEffect(() => {
    if (!profile) return
    refreshDriverLoc()
  }, [profile, refreshDriverLoc])

  const loadOrders = useCallback(async (force = false) => {
    if (!profile) return
    if (!force && Date.now() - lastLoadRef.current < 10000) return
    lastLoadRef.current = Date.now()
    // The driver moves between stops, so a position read once at launch makes the
    // route wrong for the rest of the shift. Refresh it alongside a forced reload
    // (pull-to-refresh, or a status change), throttled so realtime bursts cannot
    // hammer the GPS. Deliberately not awaited: the list must not wait on a fix.
    if (!driverLocRef.current || (force && Date.now() - lastLocRef.current > 60000)) {
      lastLocRef.current = Date.now()
      refreshDriverLoc()
    }
    const { data } = await supabase
      .from('orders')
      .select('id, order_number, status, service_type, items, items_count, total, notes, payment_method, payment_status, order_type, pickup_location, delivery_location, created_at, is_scheduled, scheduled_at, rating_driver, rating_note, gift_included, customer:users!orders_customer_id_fkey(name, phone, customer_code, avatar_url), address:addresses(label, building, floor, apartment, landmark, lat, lng)')
      .eq('driver_id', profile.id)
      .not('status', 'in', '("scheduled","cancelled","refunded")')
      .order('created_at', { ascending: false })
      .limit(50)
    setOrders(data ?? [])
    setLoading(false)
    setRefreshing(false)
  }, [profile])

  useEffect(() => { loadOrders() }, [loadOrders])
  const forceLoad = useCallback(() => loadOrders(true), [loadOrders])
  useRealtimeDriverOrders(profile?.id, forceLoad)

  useEffect(() => {
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active') loadOrders()
    })
    return () => sub.remove()
  }, [loadOrders])
  const hasActive = orders.some(o => !['delivered'].includes(o.status))
  useDriverLocation(profile?.id, hasActive)

  const onRefresh = () => { setRefreshing(true); loadOrders(true) }

  // Pickup: status first, then chained into a route rather than ranked by how far
  // each stop is from the driver (which sent him across town and back).
  const pickupOrders = routeByStatus(
    orders.filter(o => ['assigned', 'arrived', 'picked_up'].includes(o.status)),
    { arrived: 0, assigned: 1, picked_up: 2 },
    driverLoc,
    o => o.pickup_location,
  )

  // Delivery: same rule, chained over the delivery addresses.
  const deliveryOrders = routeByStatus(
    orders.filter(o => ['ready', 'delivering'].includes(o.status)),
    { ready: 0, delivering: 1 },
    driverLoc,
    o => o.delivery_location,
  )

  const completedOrders = orders.filter(o => {
    if (o.status !== 'delivered') return false
    if (dateRange === 'all') return true
    const daysAgo = new Date()
    daysAgo.setDate(daysAgo.getDate() - Number(dateRange))
    return new Date(o.created_at) >= daysAgo
  })

  const visiblePickup = pickupSub === 'all' ? pickupOrders : pickupSub === 'waiting' ? pickupOrders.filter(o => ['assigned', 'arrived'].includes(o.status)) : pickupOrders.filter(o => o.status === 'picked_up')
  const tabOrders = filter === 'pickup' ? visiblePickup : filter === 'delivery' ? deliveryOrders : completedOrders

  // One box for four things the driver might have in front of him: a name, a
  // customer code, an order number or a phone. Digits are normalised so an
  // Arabic-Indic number typed on an Arabic keyboard still matches, and
  // separators are dropped so "010 0664" finds "01006646641".
  const norm = (v: string) =>
    (v ?? '')
      .replace(/[٠-٩]/g, c => String(c.charCodeAt(0) - 0x0660))
      .replace(/[۰-۹]/g, c => String(c.charCodeAt(0) - 0x06F0))
      .toLowerCase()
      .trim()
  const digits = (v: string) => norm(v).replace(/\D/g, '')

  const q = norm(query)
  const qd = digits(query)
  const filteredOrders = !q ? tabOrders : tabOrders.filter(o => {
    const name = norm(o.customer?.name ?? '')
    const code = norm(o.customer?.customer_code ?? '')
    const num = norm(o.order_number ?? '')
    const tel = digits(o.customer?.phone ?? '')
    if (name.includes(q) || code.includes(q) || num.includes(q)) return true
    return qd.length >= 3 && (tel.includes(qd) || digits(num).includes(qd) || digits(code).includes(qd))
  })

  async function updateStatus(orderId: string, newStatus: string) {
    // دوسة مكررة على «تأكيد» كانت بتبعت نفس التغيير مرتين: طلب #0007 اتسجل
    // «تم الاستلام» مرتين بفرق ٠.١٥ ثانية. الفحص تحت بيقرا الحالة من الستيت،
    // والستيت لسه متغيرتش في اللحظة دي، فالاتنين كانوا بيعدوا. القفل في ref
    // عشان يتكتب فوراً من غير ما يستنى رندر.
    if (updating.current.has(orderId)) return
    updating.current.add(orderId)
    setUpdatingIds(new Set(updating.current))
    try {
      await updateStatusInner(orderId, newStatus)
    } finally {
      updating.current.delete(orderId)
      setUpdatingIds(new Set(updating.current))
    }
  }

  async function updateStatusInner(orderId: string, newStatus: string) {
    // Validate transition and ownership
    const currentOrder = orders.find(o => o.id === orderId)
    if (currentOrder && !canTransitionTo(currentOrder.status as any, newStatus as any)) {
      showAlert({ title: 'خطأ', message: 'لا يمكن الانتقال لهذه الحالة', type: 'error' })
      return
    }
    const { error } = await supabase.from('orders').update({ status: newStatus }).eq('id', orderId).eq('driver_id', profile?.id)
    if (error) {
      showAlert({ title: 'خطأ', message: 'حدث خطأ أثناء تحديث الحالة', type: 'error' })
    } else {
      // Reflect the new status right away: the list is sorted by status, so waiting on the
      // refetch would leave the order sitting in its old position behind the alert.
      setOrders(prev => prev.map(o => (o.id === orderId ? { ...o, status: newStatus } : o)))
      await supabase.from('order_status_history').insert({
        order_id: orderId, status: newStatus, changed_by: profile?.id,
      })
      // force: we just changed this data ourselves, so the 10s read throttle must not skip it.
      if (newStatus === 'delivered') {
        showAlert({ title: 'تم التسليم', message: 'تم تسليم الطلب للعميل بنجاح', type: 'success', buttons: [
          { text: 'حسناً', onPress: () => loadOrders(true) },
        ] })
      } else {
        const statusMsg = statusConfig[newStatus]?.label ?? newStatus
        showAlert({ title: 'تم', message: `تم تحديث الحالة: ${statusMsg}`, type: 'success' })
        loadOrders(true)
      }
    }
  }

  // The customer is notified by the database on every status change.

  function openNavigation(loc: any) {
    if (!loc?.lat || !loc?.lng) {
      showAlert({ title: 'خطأ', message: 'لا يوجد موقع محدد لهذا العنوان', type: 'error' })
      return
    }
    const url = `https://www.google.com/maps/dir/?api=1&destination=${loc.lat},${loc.lng}`
    Linking.openURL(url)
  }

  function getRelevantLocation(item: any) {
    // After pickup the driver heads to the laundry (known place) — no customer destination.
    if (item.status === 'picked_up') return { loc: null, label: '', phase: 'laundry' }
    const isPickupPhase = ['assigned', 'arrived'].includes(item.status)
    if (isPickupPhase) {
      return { loc: item.pickup_location ?? item.address ?? item.delivery_location, label: '📦 عنوان الاستلام', phase: 'pickup' }
    }
    return { loc: item.delivery_location ?? item.address ?? item.pickup_location, label: '🚗 عنوان التسليم', phase: 'delivery' }
  }

  const renderOrder = ({ item, index }: { item: any; index: number }) => {
    const status = statusConfig[item.status] ?? { label: item.status, color: '#999', icon: '❓' }
    const action = nextAction[item.status]
    const { loc: relevantLoc, label: locLabel, phase: locPhase } = getRelevantLocation(item)
    // On the way to the laundry: no customer address / navigation
    const addr = locPhase === 'laundry' ? null : item.address

    return (
      <Animated.View entering={FadeInRight.duration(400).delay(index * 80)}>
        <View style={[s.orderCard, item.status !== 'delivered' && { borderColor: status.color + '40' }]}>
          <View style={s.orderHeader}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
              <Text style={s.orderNumber}>{item.gift_included ? '🎁 ' : ''}{item.order_number}</Text>
              {item.order_type === 'bag_offer' && (
                <View style={{ backgroundColor: '#05966920', paddingHorizontal: 8, paddingVertical: 2, borderRadius: 8 }}>
                  <Text style={{ fontSize: 10, color: '#059669', fontWeight: '700' }}>👜 شنطة</Text>
                </View>
              )}
              {item.order_type === 'subscription' && (
                <View style={{ backgroundColor: '#8b5cf620', paddingHorizontal: 8, paddingVertical: 2, borderRadius: 8 }}>
                  <Text style={{ fontSize: 10, color: '#8b5cf6', fontWeight: '700' }}>👑 باقة</Text>
                </View>
              )}
            </View>
            <View style={[s.statusBadge, { backgroundColor: status.color + '20' }]}>
              <Text style={{ fontSize: 12 }}>{status.icon}</Text>
              <Text style={[s.statusText, { color: status.color }]}>{status.label}</Text>
            </View>
          </View>

          <Text style={{ fontSize: 11, color: colors.navy[400], marginTop: 4 }}>📅 {new Date(item.created_at).toLocaleDateString('ar-EG', { year: 'numeric', month: 'short', day: 'numeric' })} — {new Date(item.created_at).toLocaleTimeString('ar-EG', { hour: '2-digit', minute: '2-digit' })}</Text>

          {item.is_scheduled && item.scheduled_at && (
            <View style={s.scheduleBadge}>
              <Text style={s.scheduleBadgeText}>🕐 موعد: {new Date(item.scheduled_at).toLocaleDateString('ar-EG')} - {new Date(item.scheduled_at).toLocaleTimeString('ar-EG', { hour: '2-digit', minute: '2-digit' })}</Text>
            </View>
          )}

          <View style={s.divider} />

          <View style={s.customerInfo}>
            {/* The photo when the customer has one, their initial when not: a
                face is quicker to match at the door than a name. A broken or
                slow image falls back to the letter underneath it. */}
            <View style={s.customerAvatar}>
              <Text style={s.customerAvatarText}>{item.customer?.name?.[0] ?? '؟'}</Text>
              {item.customer?.avatar_url ? (
                <Image source={{ uri: item.customer.avatar_url }} style={s.customerAvatarImg} />
              ) : null}
            </View>
            <View style={{ flex: 1 }}>
              <View style={s.customerNameRow}>
                <Text style={s.customerName} numberOfLines={1}>{item.customer?.name}</Text>
                {/* The code the bag is labelled with, so the driver can match bag to customer. */}
                {item.customer?.customer_code && (
                  <Text style={s.customerCode}>{item.customer.customer_code}</Text>
                )}
              </View>
              {item.customer?.phone && <Text style={s.customerPhone}>{item.customer.phone}</Text>}
            </View>
            {item.customer?.phone && (
              <TouchableOpacity style={s.quickCallBtn} onPress={() => Linking.openURL(`tel:${item.customer.phone}`)}>
                <Phone size={16} color={colors.primary} />
              </TouchableOpacity>
            )}
          </View>

          {/* Address — shows pickup or delivery based on order phase */}
          {(relevantLoc?.lat || addr?.lat) && (
            <View style={s.addressBox}>
              <View style={s.addressHeader}>
                <Text style={s.addressLabel}>{locLabel} {relevantLoc?.label || addr?.label || ''}</Text>
                <TouchableOpacity style={s.navBtn} onPress={() => openNavigation(relevantLoc || addr)}>
                  <Navigation size={14} color={colors.primary} />
                  <Text style={s.navBtnText}>اتجاهات</Text>
                </TouchableOpacity>
              </View>
              {addr && ['assigned', 'arrived', 'picked_up'].includes(item.status) && (
                <>
                  <Text style={s.addressDetail}>
                    {[addr.building && `مبنى ${addr.building}`, addr.floor && `ط${addr.floor}`, addr.apartment && `ش${addr.apartment}`].filter(Boolean).join(' - ')}
                  </Text>
                  {addr.landmark && <Text style={s.addressDetail}>📌 {addr.landmark}</Text>}
                </>
              )}
            </View>
          )}

          {/* Show both addresses summary for context */}
          {item.status !== 'delivered' && item.pickup_location?.lat && item.delivery_location?.lat && (
            <View style={s.routeSummary}>
              <TouchableOpacity style={s.routePoint} onPress={() => openNavigation(item.pickup_location)}>
                <Text style={s.routeIcon}>📦</Text>
                <Text style={s.routeText} numberOfLines={1}>{item.pickup_location.label || 'الاستلام'}</Text>
              </TouchableOpacity>
              <Text style={s.routeArrow}>→</Text>
              <TouchableOpacity style={s.routePoint} onPress={() => openNavigation(item.delivery_location)}>
                <Text style={s.routeIcon}>🏠</Text>
                <Text style={s.routeText} numberOfLines={1}>{item.delivery_location.label || 'التسليم'}</Text>
              </TouchableOpacity>
            </View>
          )}

          <View style={s.orderDetails}>
            <View style={s.detailChip}>
              <Text style={s.detailChipLabel}>{item.service_type?.includes('+') ? item.service_type.split('+').map((s: string) => serviceLabel[s.trim()] ?? s.trim()).join(' + ') : (serviceLabel[item.service_type] ?? item.service_type)}</Text>
            </View>
            {(() => {
              const lines = Array.isArray(item.items) ? item.items : []
              const open = !!openItems[item.id]
              // nothing to fold out for an order saved without its item list
              if (lines.length === 0) {
                return (
                  <View style={s.detailChip}>
                    <Text style={s.detailChipLabel}>{item.items_count} قطعة</Text>
                  </View>
                )
              }
              return (
                <TouchableOpacity
                  onPress={() => toggleItems(item.id)}
                  activeOpacity={0.7}
                  accessibilityRole="button"
                  accessibilityState={{ expanded: open }}
                  accessibilityLabel={`${item.items_count} قطعة، ${open ? 'إخفاء' : 'عرض'} التفاصيل`}
                  style={[s.detailChip, s.itemsChip, open && s.itemsChipOpen]}
                >
                  <Text style={[s.detailChipLabel, open && { color: colors.primary }]}>{item.items_count} قطعة</Text>
                  <Text style={[s.itemsChevron, open && { color: colors.primary }]}>{open ? '⌃' : '⌄'}</Text>
                </TouchableOpacity>
              )
            })()}
            <View style={[s.detailChip, { backgroundColor: colors.primaryGlow, borderColor: colors.primary + '30' }]}>
              <Text style={[s.detailChipLabel, { color: colors.primary }]}>{item.total?.toFixed(2)} ج.م</Text>
            </View>
          </View>

          {openItems[item.id] && Array.isArray(item.items) && item.items.length > 0 ? (
            <ScrollView
              style={s.itemsBox}
              contentContainerStyle={s.itemsBoxInner}
              nestedScrollEnabled
              showsVerticalScrollIndicator={false}
            >
              {item.items.map((line: any, i: number) => (
                <View key={i} style={[s.itemLine, i > 0 && s.itemLineDivided]}>
                  <Text style={s.itemLineName} numberOfLines={2}>{line?.name ?? '—'}</Text>
                  {/* a rug is sold by the square metre, so its measurement is the
                      thing the driver has to check, not a piece count */}
                  {line?.size ? <Text style={s.itemLineSize}>{line.size} م</Text> : null}
                  <Text style={s.itemLineQty}>
                    {/* المساحة = مساحة القطعة × عدد القطع. قبل كده الكمية نفسها
                        كانت المساحة؛ دلوقتي بقت عدد القطع، فلازم الضرب. */}
                    {line?.area_m2
                      ? `${(Number(line.area_m2) || 0) * (Number(line.quantity) || 0)} م²`
                      : line?.size ? `${line?.quantity ?? 0} م²` : `×${line?.quantity ?? 0}`}
                  </Text>
                </View>
              ))}
            </ScrollView>
          ) : null}

          <View style={s.paymentRow}>
            <View style={s.paymentItem}>
              <Text style={s.paymentLabel}>الدفع</Text>
              <Text style={s.paymentValue}>
                {paymentMethodLabel[item.payment_method]?.icon ?? '💰'} {paymentMethodLabel[item.payment_method]?.label ?? item.payment_method}
              </Text>
            </View>
            <View style={s.paymentItem}>
              <Text style={s.paymentLabel}>الحالة</Text>
              <View style={[s.paymentStatusBadge, { backgroundColor: (paymentStatusLabel[item.payment_status]?.color ?? '#999') + '20' }]}>
                <Text style={[s.paymentStatusText, { color: paymentStatusLabel[item.payment_status]?.color ?? '#999' }]}>
                  {paymentStatusLabel[item.payment_status]?.label ?? item.payment_status}
                </Text>
              </View>
            </View>
          </View>

          {item.order_type === 'subscription' && item.total > 0 && (
            <View style={{ backgroundColor: '#f59e0b15', borderColor: '#f59e0b30', borderWidth: 1, borderRadius: 10, padding: 10, marginTop: 6 }}>
              <Text style={{ fontSize: 12, fontWeight: '700', color: '#f59e0b' }}>💰 مطلوب تحصيل: {item.total.toFixed(2)} ج.م</Text>
              <Text style={{ fontSize: 10, color: colors.navy[400], marginTop: 2 }}>خدمات خارج الباقة</Text>
            </View>
          )}

          {item.notes && <Text style={s.notes}>📝 {item.notes}</Text>}

          {item.status === 'delivered' && item.rating_driver != null && (
            <View style={s.ratingRow}>
              <Text style={s.ratingLabel}>تقييم العميل:</Text>
              <Text style={s.ratingStars}>{'⭐'.repeat(item.rating_driver)}</Text>
              {item.rating_note ? <Text style={s.ratingNote}>{item.rating_note}</Text> : null}
            </View>
          )}

          {action && (
            <TouchableOpacity
              style={[s.actionBtnWrap, updatingIds.has(item.id) && s.actionBtnBusy]}
              disabled={updatingIds.has(item.id)}
              onPress={() => showAlert({ title: 'تأكيد', message: `${action.label}؟`, type: 'confirm', buttons: [
                { text: 'إلغاء', style: 'cancel' },
                { text: 'تأكيد', onPress: () => updateStatus(item.id, action.status) },
              ] })}
              activeOpacity={0.8}
            >
              <LinearGradient
                colors={[status.color, status.color + 'cc']}
                start={{ x: 0, y: 0 }}
                end={{ x: 1, y: 1 }}
                style={s.actionBtn}
              >
                <Text style={s.actionText}>{action.label}</Text>
              </LinearGradient>
            </TouchableOpacity>
          )}

          <View style={s.contactRow}>
            {(relevantLoc?.lat || addr?.lat) && (
              <TouchableOpacity style={s.mapBtn} onPress={() => openNavigation(relevantLoc || addr)} activeOpacity={0.7}>
                <MapPin size={16} color="#f59e0b" />
                <Text style={s.mapBtnText}>الخريطة</Text>
              </TouchableOpacity>
            )}
            <TouchableOpacity style={s.msgBtn} onPress={() => router.push(`/chat/${item.id}`)} activeOpacity={0.7}>
              <MessageCircle size={16} color={colors.primary} />
              <Text style={s.msgBtnText}>رسالة</Text>
            </TouchableOpacity>
            {item.customer?.phone && (
              <TouchableOpacity style={s.callBtn} onPress={() => Linking.openURL(`tel:${item.customer.phone}`)} activeOpacity={0.7}>
                <Phone size={16} color={colors.accent} />
                <Text style={s.callBtnText}>اتصال</Text>
              </TouchableOpacity>
            )}
          </View>
        </View>
      </Animated.View>
    )
  }

  return (
    <>
    <View style={s.container}>
      <Animated.View entering={FadeInDown.duration(500)} style={s.header}>
        <View>
          <Text style={s.title}>الطلبات</Text>
          <Text style={s.subtitle}>{pickupOrders.length} استلام · {orders.filter(o => o.status === 'processing').length} مغسلة · {deliveryOrders.length} توصيل · {completedOrders.length} مكتمل</Text>
        </View>
        <View style={s.headerAvatar}>
          <Text style={s.headerAvatarText}>{profile?.name?.[0] ?? '؟'}</Text>
        </View>
      </Animated.View>

      <Animated.View entering={FadeInDown.duration(500).delay(100)} style={s.filterRow}>
        <TouchableOpacity style={[s.filterBtn, filter === 'pickup' && s.filterActive]} onPress={() => { setFilter('pickup'); setPickupSub('all') }}>
          <View style={s.filterInner}>
            <Package size={14} color={filter === 'pickup' ? colors.primary : colors.navy[300]} />
            <Text style={[s.filterText, filter === 'pickup' && s.filterTextActive]}>استلام</Text>
            {pickupOrders.length > 0 && <View style={s.filterBadge}><Text style={s.filterBadgeText}>{pickupOrders.length}</Text></View>}
          </View>
        </TouchableOpacity>
        <TouchableOpacity style={[s.filterBtn, filter === 'delivery' && { backgroundColor: '#10b98120', borderColor: '#10b981' }]} onPress={() => setFilter('delivery')}>
          <View style={s.filterInner}>
            <Truck size={14} color={filter === 'delivery' ? '#10b981' : colors.navy[300]} />
            <Text style={[s.filterText, filter === 'delivery' && { color: '#10b981' }]}>توصيل</Text>
            {deliveryOrders.length > 0 && <View style={[s.filterBadge, { backgroundColor: '#10b981' }]}><Text style={s.filterBadgeText}>{deliveryOrders.length}</Text></View>}
          </View>
        </TouchableOpacity>
        <TouchableOpacity style={[s.filterBtn, filter === 'completed' && { backgroundColor: colors.navy[600] + '40', borderColor: colors.navy[400] }]} onPress={() => setFilter('completed')}>
          <Text style={[s.filterText, filter === 'completed' && { color: colors.navy[100] }]}>مكتمل</Text>
        </TouchableOpacity>
      </Animated.View>

      <View style={s.searchRow}>
        <Search size={16} color={colors.navy[300]} />
        <TextInput
          style={s.searchInput}
          value={query}
          onChangeText={setQuery}
          placeholder="اسم العميل · كود العميل · رقم الطلب · الموبايل"
          placeholderTextColor={colors.navy[300]}
          textAlign="right"
          returnKeyType="search"
          autoCorrect={false}
        />
        {query.length > 0 && (
          <TouchableOpacity onPress={() => setQuery('')} hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}>
            <X size={16} color={colors.navy[300]} />
          </TouchableOpacity>
        )}
      </View>

      {filter === 'pickup' && pickupOrders.length > 0 && (
        <View style={s.subFilterRow}>
          {([
            { key: 'all' as const, label: 'الكل', count: pickupOrders.length },
            { key: 'waiting' as const, label: 'بانتظار الاستلام', count: pickupOrders.filter(o => ['assigned', 'arrived'].includes(o.status)).length },
            { key: 'picked_up' as const, label: 'للمغسلة', count: pickupOrders.filter(o => o.status === 'picked_up').length },
          ]).filter(f => f.count > 0 || f.key === 'all').map(f => (
            <TouchableOpacity key={f.key} onPress={() => setPickupSub(f.key)}
              style={[s.subFilterBtn, { flex: 1 }, pickupSub === f.key && s.subFilterBtnActive]}>
              <Text style={[s.subFilterText, pickupSub === f.key && s.subFilterTextActive]}>{f.label} ({f.count})</Text>
            </TouchableOpacity>
          ))}
        </View>
      )}

      {filter === 'completed' && (
        <View style={s.dateFilterRow}>
          <TouchableOpacity style={s.dateFilterBtn} onPress={() => setShowDatePicker(!showDatePicker)}>
            <Text style={s.dateFilterBtnText}>📅 {dateRangeLabels[dateRange]}</Text>
            <Text style={s.dateFilterArrow}>{showDatePicker ? '▲' : '▼'}</Text>
          </TouchableOpacity>
          {showDatePicker && (
            <View style={s.dateDropdown}>
              {(Object.keys(dateRangeLabels) as DateRange[]).map(key => (
                <TouchableOpacity key={key} style={[s.dateDropdownItem, dateRange === key && s.dateDropdownItemActive]}
                  onPress={() => { setDateRange(key); setShowDatePicker(false) }}>
                  <Text style={[s.dateDropdownText, dateRange === key && s.dateDropdownTextActive]}>{dateRangeLabels[key]}</Text>
                </TouchableOpacity>
              ))}
            </View>
          )}
        </View>
      )}

      {loading ? (
        <Animated.View entering={FadeInDown.duration(400).delay(300)} style={{ gap: 12 }}>
          <SkeletonOrderCard />
          <SkeletonOrderCard />
          <SkeletonOrderCard />
        </Animated.View>
      ) : filteredOrders.length === 0 ? (
        <Animated.View entering={FadeInDown.duration(500).delay(300)} style={s.emptyCard}>
          {/* An empty search is a different dead end from an empty tab, and the
              driver needs to know which one he is looking at. */}
          <Text style={s.emptyIcon}>{q ? '🔍' : filter === 'pickup' ? '📦' : filter === 'delivery' ? '🚗' : '📋'}</Text>
          <Text style={s.emptyText}>{q
            ? `مفيش نتيجة لـ "${query.trim()}"`
            : filter === 'pickup' ? 'لا توجد طلبات للاستلام' : filter === 'delivery' ? 'لا توجد طلبات للتوصيل' : 'لا توجد طلبات مكتملة'}</Text>
          {q ? (
            <Text style={s.emptyHint}>البحث بيدوّر في تبويب «{filter === 'pickup' ? 'استلام' : filter === 'delivery' ? 'توصيل' : 'مكتمل'}» بس — جرّب تبويب تاني</Text>
          ) : null}
          {filter === 'delivery' && orders.some(o => o.status === 'processing') && (
            <Text style={s.emptyHint}>⏳ {orders.filter(o => o.status === 'processing').length} طلبات في المغسلة — ستظهر هنا لما تجهز</Text>
          )}
        </Animated.View>
      ) : (
        <FlatList
          data={filteredOrders}
          renderItem={renderOrder}
          extraData={updatingIds}
          keyExtractor={item => item.id}
          contentContainerStyle={{ gap: 14, paddingBottom: 100 }}
          refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={colors.primary} />}
          showsVerticalScrollIndicator={false}
        />
      )}
    </View>
    {AlertComponent}
    </>
  )
}

const s = StyleSheet.create({
  container: { flex: 1, backgroundColor: colors.navy[900], padding: 20, paddingTop: 56 },
  header: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 16 },
  title: { fontSize: 24, fontWeight: '800', color: '#fff' },
  subtitle: { fontSize: 13, color: colors.navy[300], marginTop: 2 },
  headerAvatar: {
    width: 44, height: 44, borderRadius: 22,
    backgroundColor: colors.accent, justifyContent: 'center', alignItems: 'center',
  },
  headerAvatarText: { fontSize: 18, color: '#fff', fontWeight: '800' },

  searchRow: {
    flexDirection: 'row', alignItems: 'center', gap: 10,
    backgroundColor: colors.navy[800], borderWidth: 1, borderColor: colors.navy[700],
    borderRadius: 14, paddingHorizontal: 14, height: 46, marginBottom: 10,
  },
  searchInput: { flex: 1, color: '#fff', fontSize: 13.5, padding: 0 },
  filterRow: { flexDirection: 'row', gap: 8, marginBottom: 10 },
  filterBtn: { flex: 1, paddingVertical: 10, borderRadius: 14, alignItems: 'center', backgroundColor: colors.navy[800], borderWidth: 1, borderColor: colors.navy[700] },
  filterActive: { backgroundColor: colors.primary + '20', borderColor: colors.primary },
  filterInner: { flexDirection: 'row', alignItems: 'center', gap: 5 },
  filterText: { fontSize: 13, color: colors.navy[300], fontWeight: '600' },
  filterTextActive: { color: colors.primary },
  filterBadge: { backgroundColor: colors.primary, borderRadius: 10, minWidth: 20, height: 20, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 5 },
  filterBadgeText: { fontSize: 10, color: '#fff', fontWeight: '800' },

  orderCard: {
    backgroundColor: colors.navy[800], borderRadius: 22, padding: 20,
    borderWidth: 1, borderColor: colors.navy[700],
  },
  orderHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  orderNumber: { fontSize: 16, fontWeight: '800', color: '#fff' },
  statusBadge: { flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 12, paddingVertical: 5, borderRadius: 20 },
  statusText: { fontSize: 11, fontWeight: '700' },

  divider: { height: 1, backgroundColor: colors.navy[700], marginVertical: 14 },

  customerInfo: {
    flexDirection: 'row', alignItems: 'center', marginBottom: 12, gap: 10,
  },
  customerAvatar: {
    width: 40, height: 40, borderRadius: 20,
    backgroundColor: colors.accent + '25', justifyContent: 'center', alignItems: 'center',
  },
  customerAvatarText: { fontSize: 16, fontWeight: '700', color: colors.accent },
  customerAvatarImg: { ...StyleSheet.absoluteFillObject, borderRadius: 20 },
  customerNameRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  customerName: { fontSize: 14, color: '#fff', fontWeight: '700', flexShrink: 1 },
  // Monospaced so CLN-00007 and CLN-00070 cannot be misread off a bag label.
  customerCode: {
    fontSize: 11, fontWeight: '800', color: colors.primary,
    fontFamily: Platform.OS === 'ios' ? 'Menlo' : 'monospace',
    backgroundColor: 'rgba(255,255,255,0.10)',
    paddingHorizontal: 6, paddingVertical: 2, borderRadius: 6, overflow: 'hidden',
  },
  customerPhone: { fontSize: 12, color: colors.navy[300], marginTop: 2 },
  quickCallBtn: {
    width: 36, height: 36, borderRadius: 18,
    backgroundColor: colors.primaryGlow, justifyContent: 'center', alignItems: 'center',
  },

  addressBox: {
    backgroundColor: colors.navy[700] + '40', borderRadius: 14, padding: 14, marginBottom: 12,
    borderWidth: 1, borderColor: colors.navy[600],
  },
  addressHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4 },
  addressLabel: { fontSize: 13, color: '#fff', fontWeight: '600', flex: 1 },
  navBtn: { flexDirection: 'row', alignItems: 'center', gap: 4, backgroundColor: colors.primaryGlow, paddingHorizontal: 12, paddingVertical: 5, borderRadius: 10 },
  navBtnText: { fontSize: 11, color: colors.primary, fontWeight: '700' },
  addressDetail: { fontSize: 11, color: colors.navy[200], marginTop: 2 },

  routeSummary: {
    flexDirection: 'row', alignItems: 'center', gap: 6, marginBottom: 12,
    backgroundColor: colors.navy[700] + '30', borderRadius: 10, padding: 10,
  },
  routePoint: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 4 },
  routeIcon: { fontSize: 14 },
  routeText: { fontSize: 11, color: colors.navy[200], flex: 1 },
  routeArrow: { fontSize: 14, color: colors.navy[400] },

  orderDetails: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginBottom: 8 },
  detailChip: {
    backgroundColor: colors.navy[700], paddingHorizontal: 12, paddingVertical: 6,
    borderRadius: 10, borderWidth: 1, borderColor: colors.navy[600],
  },
  detailChipLabel: { fontSize: 12, color: colors.navy[100], fontWeight: '600' },
  itemsChip: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  itemsChipOpen: { backgroundColor: colors.primaryGlow, borderColor: colors.primary + '40' },
  itemsChevron: { fontSize: 13, lineHeight: 15, color: colors.navy[200], fontWeight: '700' },

  // capped so a twenty-line order scrolls inside the card instead of stretching it
  itemsBox: { maxHeight: 190, marginBottom: 8, backgroundColor: colors.navy[700] + '55', borderRadius: 12, borderWidth: 1, borderColor: colors.navy[600] },
  itemsBoxInner: { paddingHorizontal: 12, paddingVertical: 4 },
  itemLine: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 8 },
  itemLineDivided: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.navy[600] },
  itemLineName: { flex: 1, minWidth: 0, fontSize: 12.5, color: colors.navy[100], fontWeight: '600' },
  itemLineSize: { fontSize: 11.5, color: colors.primary, fontWeight: '700' },
  itemLineQty: { fontSize: 12, color: colors.navy[200], fontWeight: '700', minWidth: 46, textAlign: 'left' },

  paymentRow: {
    flexDirection: 'row', gap: 12, marginTop: 8, marginBottom: 4,
    backgroundColor: colors.navy[700] + '40', borderRadius: 12, padding: 12,
  },
  paymentItem: { flex: 1, gap: 4 },
  paymentLabel: { fontSize: 10, color: colors.navy[400], fontWeight: '600' },
  paymentValue: { fontSize: 13, color: '#fff', fontWeight: '700' },
  paymentStatusBadge: { alignSelf: 'flex-start', paddingHorizontal: 10, paddingVertical: 3, borderRadius: 8 },
  paymentStatusText: { fontSize: 12, fontWeight: '700' },

  scheduleBadge: {
    backgroundColor: '#f59e0b15', borderRadius: 10, paddingHorizontal: 12, paddingVertical: 6, marginTop: 8,
    borderWidth: 1, borderColor: '#f59e0b30',
  },
  scheduleBadgeText: { fontSize: 12, color: '#f59e0b', fontWeight: '600' },
  notes: { fontSize: 12, color: colors.navy[200], marginTop: 4, marginBottom: 4 },
  ratingRow: { flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 6, paddingTop: 6, borderTopWidth: 1, borderTopColor: colors.navy[700] },
  ratingLabel: { fontSize: 11, color: colors.navy[300] },
  ratingStars: { fontSize: 12 },
  ratingNote: { fontSize: 11, color: colors.navy[300], fontStyle: 'italic', flex: 1 },

  actionBtnWrap: { borderRadius: 16, overflow: 'hidden', marginTop: 12 },
  actionBtnBusy: { opacity: 0.6 },
  actionBtn: { padding: 14, alignItems: 'center', borderRadius: 16 },
  actionText: { fontSize: 15, fontWeight: '800', color: '#fff' },

  contactRow: { flexDirection: 'row', gap: 10, marginTop: 10 },
  msgBtn: {
    flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6,
    borderWidth: 1.5, borderColor: colors.primary + '40', borderRadius: 14, padding: 11,
    backgroundColor: colors.primaryGlow,
  },
  msgBtnText: { fontSize: 13, color: colors.primary, fontWeight: '700' },
  callBtn: {
    flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6,
    borderWidth: 1.5, borderColor: colors.accent + '40', borderRadius: 14, padding: 11,
    backgroundColor: colors.accentGlow,
  },
  callBtnText: { fontSize: 13, color: colors.accent, fontWeight: '700' },
  mapBtn: {
    flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6,
    borderWidth: 1.5, borderColor: '#f59e0b40', borderRadius: 14, padding: 11,
    backgroundColor: '#f59e0b10',
  },
  mapBtnText: { fontSize: 13, color: '#f59e0b', fontWeight: '700' },

  emptyCard: {
    backgroundColor: colors.navy[800], borderRadius: 22, padding: 40,
    alignItems: 'center', borderWidth: 1, borderColor: colors.navy[700],
  },
  emptyIcon: { fontSize: 40, marginBottom: 12 },
  emptyText: { fontSize: 14, color: colors.navy[300] },
  emptyHint: { fontSize: 12, color: colors.navy[400], marginTop: 8, textAlign: 'center' },

  subFilterRow: { flexDirection: 'row', gap: 6, marginBottom: 10 },
  subFilterBtn: {
    paddingHorizontal: 8, paddingVertical: 7, borderRadius: 10, alignItems: 'center',
    backgroundColor: colors.navy[800], borderWidth: 1, borderColor: colors.navy[700],
  },
  subFilterBtnActive: { backgroundColor: colors.primary + '20', borderColor: colors.primary },
  subFilterText: { fontSize: 11, color: colors.navy[300], fontWeight: '600' },
  subFilterTextActive: { color: colors.primary },

  dateFilterRow: { marginBottom: 12, zIndex: 10 },
  dateFilterBtn: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
    backgroundColor: colors.navy[800], borderRadius: 12, paddingHorizontal: 14, paddingVertical: 10,
    borderWidth: 1, borderColor: colors.navy[700],
  },
  dateFilterBtnText: { fontSize: 13, color: colors.navy[200], fontWeight: '600' },
  dateFilterArrow: { fontSize: 10, color: colors.navy[400] },
  dateDropdown: {
    backgroundColor: colors.navy[800], borderRadius: 12, marginTop: 6,
    borderWidth: 1, borderColor: colors.navy[700], overflow: 'hidden',
  },
  dateDropdownItem: { paddingHorizontal: 14, paddingVertical: 11, borderBottomWidth: 1, borderBottomColor: colors.navy[700] },
  dateDropdownItemActive: { backgroundColor: colors.primary + '20' },
  dateDropdownText: { fontSize: 13, color: colors.navy[200], fontWeight: '600' },
  dateDropdownTextActive: { color: colors.primary },
})
