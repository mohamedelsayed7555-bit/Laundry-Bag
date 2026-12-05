import { useState, useEffect, useMemo } from 'react'
import { View, Text, StyleSheet, TouchableOpacity, ScrollView, ActivityIndicator, Image, Animated } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { TriangleAlert, Shirt, Plus, Minus, Check, Ruler } from 'lucide-react-native'
import SizeSheet, { parseSize, type SizePick } from '../../src/components/SizeSheet'
import { byArabic } from '../../src/utils/arabicSort'
import { useBrand, Card, Chip, Stepper, IconButton, BackIcon, FlowLines, money, F, SIZE, HIT, useStickyHeader, StickyBar } from '../../src/components/brand'
import { PrimaryButton, SecondaryButton } from '../../src/components/auth/ui'
import { useLocalSearchParams, useRouter } from 'expo-router'
import { useAuth } from '../../src/contexts/AuthContext'
import { useCustomAlert } from '../../src/components/CustomAlert'
import { supabase } from '../../src/lib/supabase'
import { serverErrorMessage } from '../../src/lib/serverErrors'
import { useLanguage } from '../../src/contexts/LanguageContext'

const SUPABASE_URL = process.env.EXPO_PUBLIC_SUPABASE_URL || 'https://kjqtrmedkvqfofwymoni.supabase.co'

const servicesMap = [
// same order as the new-order screen, so editing an order looks like placing one
  { key: 'wash_iron', label: 'غسيل وكي', labelEn: 'Wash & Iron' },
  { key: 'wash', label: 'غسيل', labelEn: 'Wash' },
  { key: 'iron', label: 'كي فقط', labelEn: 'Iron Only' },
  { key: 'dry_clean', label: 'تنظيف جاف', labelEn: 'Dry Clean' },
  { key: 'carpet', label: 'سجاد وبطاطين', labelEn: 'Carpets & Blankets' },
  { key: 'housekeeping', label: 'تنظيف منازل', labelEn: 'House Keeping' },
  { key: 'accessories', label: 'منتجات وإكسسوارات', labelEn: 'Accessories & Products' },
]

const SERVICE_IMG: Record<string, any> = {
  wash: require('../../assets/services/wash.webp'),
  dry_clean: require('../../assets/services/dry.webp'),
  iron: require('../../assets/services/iron.webp'),
  wash_iron: require('../../assets/services/washiron.webp'),
  housekeeping: require('../../assets/services/home.webp'),
  carpet: require('../../assets/services/carpet.webp'),
  accessories: require('../../assets/services/shop.webp'),
}

type OrderItem = {
  name: string
  service_type: string
  /** pieces. A rug is one piece whatever its size. */
  quantity: number
  price: number
  size?: string
  /** m² (or running metres) of ONE piece that size, to the centimetre */
  area_m2?: number
}

/** true when the stored size names two sides, so the measurement is an area */
const isArea = (size?: string | null) => /[x×*]/.test(size ?? '')

/**
 * An order placed before rugs were charged by their real area stored the line's
 * quantity as its total square metres, rounded up, with no area of its own. Read
 * as-is it would look like a pile of pieces and reprice to many times the money
 * the customer agreed to, so it is converted on the way in. The area is worked
 * back out of the stored measurement exactly as that version rounded it, which
 * keeps the line at the price the order already carries.
 */
function normaliseItem(raw: any): OrderItem {
  const { area: legacyArea, ...rest } = raw ?? {}
  const item = rest as OrderItem
  if (item.area_m2 && item.area_m2 > 0) return item
  const { l, w } = parseSize(item.size)
  const oldArea = Number(legacyArea) > 0
    ? Number(legacyArea)
    : Math.ceil(w ? parseFloat(l) * parseFloat(w) : parseFloat(l))
  if (!Number.isFinite(oldArea) || oldArea <= 0) return item
  return {
    ...item,
    quantity: Math.max(1, Math.round((Number(item.quantity) || 0) / oldArea)),
    area_m2: oldArea,
  }
}

/** Billable units on a line: its measurement times its pieces, or just its pieces. */
const unitsOf = (i: { quantity: number; area_m2?: number }) => (i.area_m2 ?? 1) * i.quantity
/** Rounded per line, exactly as _price_items does on the server. */
const lineTotal = (i: OrderItem) => Math.round(i.price * unitsOf(i) * 100) / 100
const piecesOf = (item: OrderItem) => Math.max(1, item.quantity)

export default function EditOrderScreen() {
  const b = useBrand()
  const insets = useSafeAreaInsets()
  const { scrollY, onScroll } = useStickyHeader()
  const { t, locale } = useLanguage()
  const isEn = locale === 'en'
  const { id } = useLocalSearchParams<{ id: string }>()
  const { profile } = useAuth()
  const router = useRouter()
  const { showAlert, AlertComponent } = useCustomAlert()
  const [order, setOrder] = useState<any>(null)
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [cart, setCart] = useState<OrderItem[]>([])
  const [prices, setPrices] = useState<any[]>([])
  const [categories, setCategories] = useState<any[]>([])
  const [selectedService, setSelectedService] = useState('')
  const [activeCatId, setActiveCatId] = useState<string | null>(null)
  const [sizeFor, setSizeFor] = useState<{ itemType: string; index: number | null; service?: string } | null>(null)

  useEffect(() => {
    loadData()
  }, [id])

  async function loadData() {
    const [orderRes, pricesRes, catsRes] = await Promise.all([
      supabase.from('orders').select('id, order_number, status, items, items_count, subtotal, total, discount, delivery_fee, subscription_id, service_type, payment_method, payment_status').eq('id', id).eq('customer_id', profile!.id).single(),
      supabase.from('prices').select('id, item_type, service_type, price, category_id, unit').eq('is_active', true).limit(200),
      supabase.from('categories').select('id, name, icon, sort_order').eq('is_active', true).order('sort_order'),
    ])

    if (orderRes.data) {
      setOrder(orderRes.data)
      setCart(((orderRes.data.items ?? []) as any[]).map(normaliseItem))
      // Start on the order's own service so its items are front and centre.
      const svc = orderRes.data.service_type || (orderRes.data.items ?? [])[0]?.service_type || ''
      if (svc) setSelectedService(svc)
    }
    if (pricesRes.data) setPrices(pricesRes.data)
    if (catsRes.data) setCategories(catsRes.data)
    setLoading(false)
  }

  const getPrice = (itemType: string, serviceType: string) => {
    return prices.find(p => p.item_type === itemType && p.service_type === serviceType)?.price ?? 0
  }
  const getUnit = (itemType: string, serviceType: string) => {
    return prices.find(p => p.item_type === itemType && p.service_type === serviceType)?.unit ?? 'piece'
  }

  // Services that actually have prices, and the categories/items for the chosen service —
  // mirrors the new-order screen so editing feels like the same flow.
  const availableServicesForScreen = useMemo(() => {
    const keys = new Set(prices.map(p => p.service_type))
    return servicesMap.filter(s => keys.has(s.key))
  }, [prices])

  const categoriesWithItems = useMemo(() => {
    if (!selectedService) return [] as { id: string; name: string; icon: string | null; itemTypes: string[] }[]
    return categories
      .map(cat => ({
        id: cat.id as string,
        name: cat.name as string,
        icon: (cat.icon ?? null) as string | null,
        // same ordering as the new-order screen, so the two lists match
        itemTypes: ([...new Set(prices.filter(p => p.category_id === cat.id && p.service_type === selectedService).map((p: any) => p.item_type))] as string[])
          .sort(byArabic),
      }))
      .filter(c => c.itemTypes.length > 0)
  }, [selectedService, categories, prices])

  useEffect(() => {
    if (categoriesWithItems.length === 0) { setActiveCatId(null); return }
    setActiveCatId(prev => (prev && categoriesWithItems.some(c => c.id === prev)) ? prev : categoriesWithItems[0].id)
  }, [categoriesWithItems])

  const serviceLabel = (key: string) => {
    const svc = servicesMap.find(s => s.key === key)
    return svc ? (isEn ? svc.labelEn : svc.label) : key
  }
  const itemName = (name: string) => isEn ? (t(`item:${name}`) !== `item:${name}` ? t(`item:${name}`) : name) : name

  const addItemInline = (itemType: string) => {
    const unitPrice = getPrice(itemType, selectedService)
    if (!selectedService || unitPrice === 0) return
    setCart(prev => {
      // a by-area line is identified by its measurement too, so two rugs of the
      // same kind in different sizes stay two lines
      const existing = prev.findIndex(c => c.name === itemType && c.service_type === selectedService && !c.size)
      if (existing >= 0) {
        const updated = [...prev]
        updated[existing] = { ...updated[existing], quantity: updated[existing].quantity + 1 }
        return updated
      }
      return [...prev, { name: itemType, service_type: selectedService, quantity: 1, price: unitPrice }]
    })
  }

  const removeFromCart = (index: number) => setCart(cart.filter((_, i) => i !== index))

  /** `delta` is in pieces. A second rug the same size is one more piece. */
  const updateQty = (index: number, delta: number) => {
    setCart(prev => prev.map((item, i) => {
      if (i !== index) return item
      const newQty = item.quantity + delta
      if (newQty < 1 || unitsOf({ ...item, quantity: newQty }) > 500) return item
      return { ...item, quantity: newQty }
    }))
  }

  const handleSizePick = ({ size, area, count }: SizePick) => {
    const target = sizeFor
    setSizeFor(null)
    // سطر بيتعدّل بيفضل على خدمته هو، مش على التبويب المفتوح دلوقتي
    const svc = target?.service ?? selectedService
    if (!target || !svc) return
    const unitPrice = getPrice(target.itemType, svc)
    if (unitPrice === 0) return
    setCart(prev => {
      const rest = target.index !== null ? prev.filter((_, i) => i !== target.index) : prev
      const line: OrderItem = {
        name: target.itemType, service_type: svc,
        quantity: count, price: unitPrice, size, area_m2: area,
      }
      const same = rest.findIndex(c => c.name === line.name && c.service_type === line.service_type && c.size === line.size)
      if (same >= 0) {
        const updated = [...rest]
        updated[same] = { ...updated[same], quantity: Math.min(500, updated[same].quantity + line.quantity) }
        return updated
      }
      return [...rest, line]
    })
  }

  const totalPrice = cart.reduce((sum, item) => sum + lineTotal(item), 0)
  // Units, not pieces — the server counts a plan's allowance the same way.
  const totalItems = cart.reduce((sum, item) => sum + Math.ceil(unitsOf(item)), 0)

  const fee = order ? (order.delivery_fee ?? 0) : 0
  const isSubOrder = !!order?.subscription_id
  const oldTotal = order?.total ?? 0
  const newTotal = isSubOrder ? 0 : Math.max(0, totalPrice + fee - Number(order?.discount ?? 0))
  const priceDiff = newTotal - oldTotal

  async function handleSave() {
    if (cart.length === 0) { showAlert({ title: isEn ? 'Notice' : 'تنبيه', message: isEn ? 'Add at least one item' : 'أضف قطعة واحدة على الأقل', type: 'warning' }); return }

    // If subscription order, check quota — allow partial overflow
    if (isSubOrder) {
      const { data: sub } = await supabase.from('subscriptions').select('items_used, items_limit').eq('id', order.subscription_id).single()
      if (sub) {
        const oldItems = order.items_count ?? 0
        const available = sub.items_limit - sub.items_used + oldItems
        if (totalItems > available) {
          const overflow = totalItems - available
          const overflowPrice = cart.slice().reverse().reduce((acc: { remaining: number; total: number }, item) => {
            if (acc.remaining <= 0) return acc
            const take = Math.min(Math.ceil(unitsOf(item)), acc.remaining)
            return { remaining: acc.remaining - take, total: acc.total + take * item.price }
          }, { remaining: overflow, total: 0 }).total
          showAlert({
            title: isEn ? 'Plan limit exceeded' : 'تجاوز رصيد الباقة',
            message: isEn
              ? `Your plan covers ${available} items. The extra ${overflow} items (${overflowPrice.toFixed(2)} EGP) will be charged separately. Continue?`
              : `باقتك تغطي ${available} قطعة. الزيادة ${overflow} قطعة (${overflowPrice.toFixed(2)} ج.م) هتتحاسب منفصلة. متأكد؟`,
            type: 'warning',
            buttons: [
              { text: isEn ? 'Cancel' : 'إلغاء', style: 'cancel' },
              { text: isEn ? 'Continue' : 'متابعة', onPress: () => doSave() },
            ],
          })
          return
        }
      }
    }

    // For regular orders with price increase, confirm the difference
    if (!isSubOrder && priceDiff > 0 && order.payment_status === 'confirmed') {
      showAlert({
        title: isEn ? 'Additional payment required' : 'مطلوب دفع إضافي',
        message: isEn
          ? `The new total is ${newTotal.toFixed(2)} EGP (was ${oldTotal.toFixed(2)} EGP). You'll need to pay the difference of ${priceDiff.toFixed(2)} EGP. Continue?`
          : `الإجمالي الجديد ${newTotal.toFixed(2)} ج.م (كان ${oldTotal.toFixed(2)} ج.م). محتاج تدفع الفرق ${priceDiff.toFixed(2)} ج.م. متأكد؟`,
        type: 'warning',
        buttons: [
          { text: isEn ? 'Cancel' : 'إلغاء', style: 'cancel' },
          { text: isEn ? 'Continue' : 'متابعة', onPress: () => doSave() },
        ],
      })
      return
    }

    doSave()
  }

  async function doSave() {
    setSaving(true)

    // The server re-prices the items, adjusts the plan balance and works out any amount still due.
    const { data: result, error } = await supabase.rpc('edit_order_items', {
      p_order_id: id,
      p_items: cart.map(i => ({
        name: i.name, service_type: i.service_type, quantity: i.quantity,
        size: i.size ?? null, ...(i.area_m2 ? { area_m2: i.area_m2 } : {}),
      })),
    })

    if (error || !result) {
      setSaving(false)
      showAlert({ title: isEn ? 'Error' : 'خطأ', message: serverErrorMessage(error?.message, isEn), type: 'error' })
      return
    }

    const amountToPay = Number(result.amount_to_pay ?? 0)
    const isOnlineMethod = ['visa', 'e_wallet', 'wallet'].includes(order.payment_method)

    // If online payment and there's a difference to pay, open payment gateway
    if (amountToPay > 0 && isOnlineMethod) {
      try {
        const session = (await supabase.auth.getSession()).data.session
        const res = await fetch(`${SUPABASE_URL}/functions/v1/paymob-pay`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Authorization': `Bearer ${session?.access_token}`,
          },
          body: JSON.stringify({
            order_id: id,
            payment_method: order.payment_method === 'visa' ? 'card' : 'wallet',
            ...(order.payment_method === 'e_wallet' ? { wallet_phone: order.wallet_phone } : {}),
          }),
        })
        const paymentData = await res.json()
        setSaving(false)
        if (paymentData.iframe_url) {
          router.push({ pathname: '/payment', params: { url: paymentData.iframe_url, kind: 'order', id } })
        } else if (paymentData.error) {
          showAlert({ title: isEn ? 'Error' : 'خطأ', message: paymentData.error, type: 'error', onConfirm: () => router.back() })
        }
      } catch (e) {
        setSaving(false)
        showAlert({ title: isEn ? 'Error' : 'خطأ', message: isEn ? 'Payment service error' : 'خطأ في خدمة الدفع', type: 'error', onConfirm: () => router.back() })
      }
      return
    }

    setSaving(false)
    const diffMsg = amountToPay > 0
      ? (isEn ? `\nAdditional ${amountToPay.toFixed(2)} EGP will be collected on delivery` : `\nسيتم تحصيل ${amountToPay.toFixed(2)} ج.م إضافي عند الاستلام`)
      : ''
    showAlert({ title: isEn ? 'Done' : 'تم', message: (isEn ? 'Order updated successfully' : 'تم تعديل الطلب بنجاح') + diffMsg, type: 'success', buttons: [
      { text: isEn ? 'OK' : 'حسناً', onPress: () => router.back() },
    ] })
  }

  if (loading) {
    return <View style={[n.container, { backgroundColor: b.page, justifyContent: 'center', alignItems: 'center' }]}><ActivityIndicator size="large" color={b.primary} /></View>
  }

  const isPaidOnline = order && ['visa', 'e_wallet', 'wallet'].includes(order.payment_method) && order.payment_status === 'confirmed'

  if (!order || !['pending', 'assigned'].includes(order.status) || isPaidOnline) {
    return (
      <View style={[n.container, { backgroundColor: b.page, justifyContent: 'center', alignItems: 'center', padding: 32 }]}>
        <View style={[n.blockIcon, { backgroundColor: b.warnTint }]}>
          <TriangleAlert size={30} color={b.warnText} />
        </View>
        <Text style={[n.blockText, { color: b.ink }]}>
          {isPaidOnline ? (isEn ? 'Cannot edit a paid order — contact support' : 'لا يمكن تعديل طلب مدفوع إلكترونياً — تواصل مع الدعم') : (isEn ? 'This order cannot be edited' : 'لا يمكن تعديل هذا الطلب')}
        </Text>
        <SecondaryButton title={isEn ? 'Back' : 'رجوع'} onPress={() => router.back()} style={{ alignSelf: 'stretch', marginTop: 18 }} />
      </View>
    )
  }

  const cur = isEn ? 'EGP' : 'ج.م'

  return (
    <>
    <View style={[n.container, { backgroundColor: b.page }]}>
      <Animated.ScrollView
        contentContainerStyle={[n.content, { paddingTop: insets.top + 10 }]}
        keyboardShouldPersistTaps="handled"
        onScroll={onScroll}
        scrollEventThrottle={16}
      >
        <FlowLines height={260} />

        <View style={n.header}>
          <IconButton onPress={() => router.back()} label={isEn ? 'Back' : 'رجوع'}><BackIcon color={b.ink} /></IconButton>
          <Text style={[n.title, { color: b.ink }]} numberOfLines={1}>{isEn ? 'Edit Order' : 'تعديل الطلب'}</Text>
          <View style={[n.numPill, { backgroundColor: b.tint }]}>
            <Text style={[n.numPillText, { color: b.tintText }]}>{'⁦'}#{String(order.order_number ?? '').replace(/^#+/, '')}{'⁩'}</Text>
          </View>
        </View>

        {/* Current items */}
        <Card style={n.card}>
          <Text style={[n.eyebrow, { color: b.muted }]}>{isEn ? `Items (${totalItems})` : `القطع (${totalItems})`}</Text>
          {cart.map((item, i) => {
            const pieces = piecesOf(item)
            return (
              <View key={i} style={[n.item, i > 0 && { borderTopWidth: 1, borderTopColor: b.divider }]}>
                <View style={[n.thumb, { backgroundColor: b.iconTile }]}><Shirt size={18} color={b.accentIcon} /></View>
                {/* سطر ليه مقاس: دوسة عليه بتفتح شاشة المقاس بأرقامه عشان
                    المقاس نفسه يتعدّل، مش القطع بس */}
                {item.area_m2 ? (
                  <TouchableOpacity
                    style={n.itemInfo}
                    onPress={() => setSizeFor({ itemType: item.name, index: i, service: item.service_type })}
                    accessibilityRole="button"
                    accessibilityLabel={isEn ? 'Change the size' : 'غيّر المقاس'}
                  >
                    <Text style={[n.itemName, { color: b.ink }]} numberOfLines={1}>
                      {itemName(item.name)}{item.size ? ` · ${item.size} ${isEn ? 'm' : 'م'}` : ''} — {serviceLabel(item.service_type)}
                    </Text>
                    <Text style={[n.itemSub, { color: b.muted }]}>
                      {unitsOf(item)} {isArea(item.size) ? (isEn ? 'm²' : 'م²') : (isEn ? 'm' : 'م')} × {money(item.price)} = {money(lineTotal(item))} {cur}
                    </Text>
                    <Text style={[n.itemSub, { color: b.primary }]}>
                      {isEn ? 'Tap to change the size' : 'دوس لتغيير المقاس'}
                    </Text>
                  </TouchableOpacity>
                ) : (
                  <View style={n.itemInfo}>
                    <Text style={[n.itemName, { color: b.ink }]} numberOfLines={1}>
                      {itemName(item.name)} — {serviceLabel(item.service_type)}
                    </Text>
                    <Text style={[n.itemSub, { color: b.muted }]}>
                      {item.quantity} × {money(item.price)} = {money(lineTotal(item))} {cur}
                    </Text>
                  </View>
                )}
                <Stepper
                  qty={pieces}
                  // سطر بمقاس: آخر قطعة + ناقص = شيل السطر. بند بالقطعة بيقف عند ١ زي ما كان.
                  onMinus={() => { if (item.area_m2 && pieces <= 1) removeFromCart(i); else updateQty(i, -1) }}
                  onPlus={() => updateQty(i, 1)}
                  onRemove={() => removeFromCart(i)}
                />
              </View>
            )
          })}
        </Card>

        {/* Service type */}
        <View style={n.secRow}>
          <View style={[n.secDot, { backgroundColor: b.primary }]} />
          <Text style={[n.secTitle, { color: b.ink }]}>{isEn ? 'Service type' : 'نوع الخدمة'}</Text>
        </View>
        <ScrollView horizontal showsHorizontalScrollIndicator={false} style={n.bleed} contentContainerStyle={n.svcRow}>
          {availableServicesForScreen.map(svc => {
            const on = selectedService === svc.key
            const name = isEn ? svc.labelEn : svc.label
            return (
              <TouchableOpacity
                key={svc.key}
                onPress={() => setSelectedService(svc.key)}
                activeOpacity={0.85}
                accessibilityRole="button"
                accessibilityState={{ selected: on }}
                accessibilityLabel={name}
                style={n.svcCol}
              >
                <View style={[n.svcPhoto, { borderColor: on ? b.primary : 'transparent', backgroundColor: b.iconTile }]}>
                  {SERVICE_IMG[svc.key] ? <Image source={SERVICE_IMG[svc.key]} style={n.svcImg} resizeMode="cover" /> : null}
                </View>
                {on ? (
                  <View style={[n.svcCheck, { backgroundColor: b.primary, borderColor: b.page }]}>
                    <Check size={11} color="#fff" />
                  </View>
                ) : null}
                <Text style={[n.svcName, { color: on ? b.primary : b.ink2 }]} numberOfLines={2}>{name}</Text>
              </TouchableOpacity>
            )
          })}
        </ScrollView>

        {/* Choose item */}
        {selectedService && categoriesWithItems.length > 0 && (
          <>
            <View style={n.secRow}>
              <View style={[n.secDot, { backgroundColor: b.primary }]} />
              <Text style={[n.secTitle, { color: b.ink }]}>{isEn ? 'Choose item' : 'اختر القطعة'}</Text>
            </View>
            <ScrollView horizontal showsHorizontalScrollIndicator={false} style={n.bleed} contentContainerStyle={n.catRow}>
              {categoriesWithItems.map(cat => (
                <Chip
                  key={cat.id}
                  label={cat.name}
                  active={activeCatId === cat.id}
                  onPress={() => setActiveCatId(cat.id)}
                  icon={cat.icon ? <Text style={n.catEmoji}>{cat.icon}</Text> : undefined}
                />
              ))}
            </ScrollView>
            {categoriesWithItems.filter(cat => cat.id === activeCatId).map(cat => (
              <Card key={cat.id} pad={false} style={n.itemsCard}>
                {cat.itemTypes.map((itemType, idx) => {
                  const price = getPrice(itemType, selectedService)
                  const unit = getUnit(itemType, selectedService)
                  const bySqm = unit === 'sqm' || unit === 'meter'
                  // a by-area item's lines live in the "Items" card above, each
                  // with its own measurement, so this row only opens the picker
                  const inCartIdx = bySqm
                    ? -1
                    : cart.findIndex(c => c.name === itemType && c.service_type === selectedService && !c.size)
                  const inCart = inCartIdx >= 0 ? cart[inCartIdx] : null
                  const used = bySqm
                    ? cart.some(c => c.name === itemType && c.service_type === selectedService)
                    : !!inCart
                  return (
                    <View key={itemType} style={[n.pickRow, idx > 0 && { borderTopWidth: 1, borderTopColor: b.divider }, used ? { backgroundColor: b.isDark ? 'rgba(14,165,233,0.08)' : '#F0F8FF' } : null]}>
                      <View style={n.pickBody}>
                        <Text style={[n.pickName, { color: b.ink }]} numberOfLines={1}>{itemName(itemType)}</Text>
                        <Text style={[n.pickPrice, { color: b.muted }]} numberOfLines={1}>
                          <Text style={[n.pickPriceNum, { color: b.isDark ? '#38BDF8' : '#0284C7' }]}>{money(price)}</Text> {cur} · {unit === 'sqm'
                            ? (isEn ? 'per square metre' : 'للمتر المربع')
                            : unit === 'meter'
                            ? (isEn ? 'per metre' : 'للمتر')
                            : (isEn ? 'per piece' : 'لكل قطعة')}
                        </Text>
                      </View>
                      {bySqm ? (
                        <TouchableOpacity
                          onPress={() => setSizeFor({ itemType, index: null })}
                          hitSlop={HIT}
                          accessibilityRole="button"
                          accessibilityLabel={`${isEn ? 'Choose size' : 'اختار المقاس'} — ${itemName(itemType)}`}
                          style={[n.sizeBtn, { backgroundColor: b.primary }]}
                        >
                          <Ruler size={14} color="#fff" />
                          <Text style={n.sizeBtnText}>{isEn ? 'Choose size' : 'اختار المقاس'}</Text>
                        </TouchableOpacity>
                      ) : inCart ? (
                        <Stepper
                          qty={inCart.quantity}
                          onMinus={() => updateQty(inCartIdx, -1)}
                          onPlus={() => updateQty(inCartIdx, 1)}
                          onRemove={() => removeFromCart(inCartIdx)}
                        />
                      ) : (
                        <TouchableOpacity
                          onPress={() => addItemInline(itemType)}
                          hitSlop={HIT}
                          accessibilityRole="button"
                          accessibilityLabel={`+ ${itemName(itemType)}`}
                          style={[n.plusBtn, { backgroundColor: b.primary }]}
                        >
                          <Plus size={18} color="#fff" />
                        </TouchableOpacity>
                      )}
                    </View>
                  )
                })}
              </Card>
            ))}
          </>
        )}

        <View style={{ height: 8 }} />
      </Animated.ScrollView>

      <StickyBar scrollY={scrollY} title={isEn ? 'Edit Order' : 'تعديل الطلب'} onBack={() => router.back()} />

      {/* Total + save */}
      <View style={[n.foot, { backgroundColor: b.card, borderTopColor: b.cardBorder, paddingBottom: Math.max(insets.bottom, 10) + 10 }]}>
        {!isSubOrder && priceDiff !== 0 && (
          <View style={[n.diff, { backgroundColor: priceDiff > 0 ? b.warnTint : b.okTint }]}>
            {priceDiff > 0 ? <Plus size={14} color={b.warnText} /> : <Minus size={14} color={b.okText} />}
            <Text style={[n.diffText, { color: priceDiff > 0 ? b.warnText : b.okText }]}>
              {priceDiff > 0
                ? (isEn ? `You will pay ${money(priceDiff)} ${cur} more after saving` : `هتدفع فرق ${money(priceDiff)} ${cur} بعد الحفظ`)
                : (isEn ? `${money(Math.abs(priceDiff))} ${cur} will be refunded` : `هيترد لك ${money(Math.abs(priceDiff))} ${cur}`)}
            </Text>
          </View>
        )}
        <View style={n.footRow}>
          <View style={{ flex: 1 }}>
            <Text style={[n.totalLabel, { color: b.muted }]}>{isEn ? 'New total' : 'الإجمالي الجديد'}</Text>
            <Text style={[n.totalValue, { color: b.accentIcon }]} numberOfLines={1}>
              {isSubOrder ? (isEn ? 'Free (Plan)' : 'مجاناً (باقة)') : `${money(newTotal)} ${cur}`}
            </Text>
          </View>
          <PrimaryButton
            title={isEn ? 'Save Changes' : 'حفظ التعديلات'}
            loadingTitle={isEn ? 'Saving...' : 'جاري الحفظ...'}
            loading={saving}
            disabled={cart.length === 0}
            onPress={handleSave}
            style={{ flex: 0, width: 160 }}
          />
        </View>
      </View>
    </View>
    {sizeFor ? (
      <SizeSheet
        visible
        itemName={itemName(sizeFor.itemType)}
        unitPrice={getPrice(sizeFor.itemType, sizeFor.service ?? selectedService)}
        unit={getUnit(sizeFor.itemType, sizeFor.service ?? selectedService) === 'meter' ? 'meter' : 'sqm'}
        initial={sizeFor.index !== null && cart[sizeFor.index]
          ? { size: cart[sizeFor.index].size, count: piecesOf(cart[sizeFor.index]) }
          : null}
        onAdd={handleSizePick}
        onDismiss={() => setSizeFor(null)}
      />
    ) : null}
    {AlertComponent}
    </>
  )
}

const n = StyleSheet.create({
  container: { flex: 1 },
  content: { paddingHorizontal: 16, paddingBottom: 30 },
  header: { flexDirection: 'row', alignItems: 'center', gap: 10, marginBottom: 12 },
  title: { flex: 1, fontSize: 18, fontFamily: F.display },
  numPill: { height: 28, paddingHorizontal: 11, borderRadius: 14, justifyContent: 'center' },
  numPillText: { fontSize: 12.5, fontFamily: F.bold },
  card: { marginBottom: 12, padding: 14 },
  eyebrow: { fontSize: 11, fontFamily: F.bold, marginBottom: 6 },
  item: { flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 54, paddingVertical: 6 },
  thumb: { width: 40, height: 40, borderRadius: 12, alignItems: 'center', justifyContent: 'center' },
  itemInfo: { flex: 1, minWidth: 0 },
  itemName: { fontSize: 13, fontFamily: F.bold },
  itemSub: { fontSize: 11, fontFamily: F.regular, marginTop: 1 },
  label: { fontSize: 12, fontFamily: F.semibold, marginTop: 12, marginHorizontal: 2 },
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: 7, marginTop: 8 },
  tile: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, minWidth: '31%', flexGrow: 1, height: SIZE.M, borderRadius: SIZE.rM, borderWidth: 1, paddingHorizontal: 8 },
  tileDot: { width: 6, height: 6, borderRadius: 3 },
  tileText: { fontSize: 12.5, fontFamily: F.bold, flexShrink: 1 },
  svcTile: { alignItems: 'center', justifyContent: 'center', gap: 1, minWidth: '31%', flexGrow: 1, minHeight: SIZE.M + 10, borderRadius: SIZE.rM, borderWidth: 1, paddingHorizontal: 8, paddingVertical: 6 },
  svcPrice: { fontSize: 11, fontFamily: F.semibold },
  addRow: { flexDirection: 'row', alignItems: 'center', gap: 10, marginTop: 14 },
  addBtn: { flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, height: SIZE.M, borderRadius: SIZE.rM },
  addBtnText: { fontSize: 13.5, fontFamily: F.bold },
  foot: { borderTopWidth: 1, paddingHorizontal: 16, paddingTop: 11 },
  footRow: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  diff: { flexDirection: 'row', alignItems: 'center', gap: 7, borderRadius: 12, paddingHorizontal: 10, paddingVertical: 8, marginBottom: 10 },
  diffText: { flex: 1, fontSize: 11.5, fontFamily: F.bold, lineHeight: 18 },
  totalLabel: { fontSize: 10.5, fontFamily: F.regular },
  totalValue: { fontSize: 19, fontFamily: F.display },
  blockIcon: { width: 70, height: 70, borderRadius: 35, alignItems: 'center', justifyContent: 'center', marginBottom: 14 },
  blockText: { fontSize: 14.5, fontFamily: F.semibold, textAlign: 'center', lineHeight: 24 },
  secRow: { flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 18, marginBottom: 10, marginHorizontal: 2 },
  secDot: { width: 9, height: 9, borderRadius: 5 },
  secTitle: { fontFamily: F.display, fontSize: 16 },
  bleed: { marginHorizontal: -16 },
  svcRow: { gap: 10, paddingHorizontal: 16, paddingTop: 4, paddingBottom: 2 },
  svcCol: { width: 76, alignItems: 'center' },
  svcPhoto: { width: 76, height: 76, borderRadius: 18, borderWidth: 2, overflow: 'hidden' },
  svcImg: { width: '100%', height: '100%' },
  svcCheck: { position: 'absolute', top: -4, start: -4, width: 20, height: 20, borderRadius: 10, borderWidth: 2, alignItems: 'center', justifyContent: 'center' },
  svcName: { fontSize: 11.5, fontFamily: F.semibold, lineHeight: 16, textAlign: 'center', marginTop: 6 },
  catRow: { gap: 7, paddingHorizontal: 16, paddingVertical: 2 },
  catEmoji: { fontSize: 13 },
  itemsCard: { marginTop: 12, overflow: 'hidden' },
  pickRow: { flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 58, paddingHorizontal: 12, paddingVertical: 9 },
  pickBody: { flex: 1, minWidth: 0 },
  pickName: { fontSize: 14, fontFamily: F.bold, flexShrink: 1 },
  pickPrice: { fontSize: 11.5, fontFamily: F.medium, marginTop: 2 },
  pickPriceNum: { fontSize: 13.5, fontFamily: F.display },
  plusBtn: { width: 36, height: 36, borderRadius: 12, alignItems: 'center', justifyContent: 'center' },
  sizeBtn: { flexDirection: 'row', alignItems: 'center', gap: 5, height: 36, borderRadius: 12, paddingHorizontal: 11 },
  sizeBtnText: { color: '#fff', fontSize: 12.5, fontFamily: F.bold },
})
