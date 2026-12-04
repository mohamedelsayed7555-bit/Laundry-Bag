import { createContext, useContext, useState, useEffect, useCallback, useMemo, ReactNode } from 'react'
import AsyncStorage from '@react-native-async-storage/async-storage'
import { useAuth } from './AuthContext'

const CART_PREFIX = 'cleano_cart_'

export type CartItem = {
  name: string
  service_type: string
  /** pieces. A rug is one piece whatever its size. */
  quantity: number
  price: number
  /** "2×3", only on an item priced by area */
  size?: string
  /** m² (or running metres) of ONE piece that size, to the centimetre */
  area_m2?: number
}

/** Billable units on a line: its measurement times its pieces, or just its pieces. */
export const unitsOf = (i: { quantity: number; area_m2?: number }) =>
  (i.area_m2 ?? 1) * i.quantity

/**
 * Rounded per line and then summed, which is exactly what _price_items does on
 * the server, so the figure in the app is the figure the customer is charged.
 */
export const lineTotal = (i: { price: number; quantity: number; area_m2?: number }) =>
  Math.round(i.price * unitsOf(i) * 100) / 100

/** The shape the server is sent. One definition, so no screen can leave a field out. */
export const toOrderItem = (i: CartItem) => ({
  name: i.name,
  service_type: i.service_type,
  quantity: i.quantity,
  size: i.size ?? null,
  ...(i.area_m2 ? { area_m2: i.area_m2 } : {}),
})

/**
 * A cart saved by an older build kept the line's quantity as its TOTAL area and
 * `area` as the whole square metres of one piece. Read as-is by this build, a
 * two-rug line would be six pieces of three metres each and price for triple.
 * So it is converted on the way in rather than trusted or thrown away; the
 * price it converts to is the price that build quoted.
 */
const fromStorage = (raw: any): CartItem => {
  if (raw && raw.area_m2 === undefined && typeof raw.area === 'number' && raw.area > 0) {
    return {
      name: raw.name, service_type: raw.service_type, price: raw.price, size: raw.size,
      quantity: Math.max(1, Math.round((Number(raw.quantity) || 0) / raw.area)),
      area_m2: raw.area,
    }
  }
  const { area: _legacy, ...rest } = raw ?? {}
  return rest as CartItem
}

/**
 * Two rugs of the same kind in different sizes are two different things to buy,
 * so the measurement is part of what makes a line its own line. Without this
 * they collapsed into one row and the second rug's size was lost.
 */
export const cartKeyOf = (i: Pick<CartItem, 'name' | 'service_type' | 'size'>) =>
  `${i.name}\u0000${i.service_type}\u0000${i.size ?? ''}`

type CartContextType = {
  cart: CartItem[]
  addItem: (item: CartItem) => void
  removeItem: (index: number) => void
  updateQuantity: (index: number, quantity: number) => void
  clearCart: () => void
  totalPrice: number
  totalItems: number
  lastAddedIndex: number | null
  clearLastAdded: () => void
}

const CartContext = createContext<CartContextType | null>(null)

export function CartProvider({ children }: { children: ReactNode }) {
  const { profile } = useAuth()
  const [cart, setCart] = useState<CartItem[]>([])
  const [loaded, setLoaded] = useState(false)
  const [lastAddedIndex, setLastAddedIndex] = useState<number | null>(null)
  const [currentUserId, setCurrentUserId] = useState<string | null>(null)

  const cartKey = profile?.id ? `${CART_PREFIX}${profile.id}` : null

  useEffect(() => {
    if (!cartKey) {
      if (currentUserId) {
        setCart([])
        setLoaded(false)
        setCurrentUserId(null)
      }
      return
    }
    if (cartKey === `${CART_PREFIX}${currentUserId}`) return

    // A visitor fills the cart before signing in; those items come along into the
    // account's cart instead of being replaced by it.
    const guestItems = currentUserId ? [] : cart
    setCurrentUserId(profile?.id ?? null)
    setLoaded(false)
    AsyncStorage.getItem(cartKey).then(raw => {
      let saved: CartItem[] = []
      if (raw) {
        try { saved = (JSON.parse(raw) as any[]).map(fromStorage) } catch { saved = [] }
      }
      const merged = [...saved]
      for (const item of guestItems) {
        const idx = merged.findIndex(c => cartKeyOf(c) === cartKeyOf(item))
        if (idx >= 0) merged[idx] = { ...merged[idx], quantity: merged[idx].quantity + item.quantity }
        else merged.push(item)
      }
      setCart(merged)
      setLoaded(true)
    })
  }, [cartKey])

  useEffect(() => {
    if (loaded && cartKey) {
      AsyncStorage.setItem(cartKey, JSON.stringify(cart))
    }
  }, [cart, loaded, cartKey])

  const addItem = useCallback((item: CartItem) => {
    setCart(prev => {
      const idx = prev.findIndex(c => cartKeyOf(c) === cartKeyOf(item))
      if (idx >= 0) {
        const updated = [...prev]
        updated[idx] = { ...updated[idx], quantity: updated[idx].quantity + item.quantity }
        setLastAddedIndex(idx)
        return updated
      }
      setLastAddedIndex(prev.length)
      return [...prev, item]
    })
  }, [])

  const removeItem = useCallback((index: number) => {
    setCart(prev => prev.filter((_, i) => i !== index))
  }, [])

  const updateQuantity = useCallback((index: number, quantity: number) => {
    if (quantity < 1) return
    setCart(prev => {
      const updated = [...prev]
      updated[index] = { ...updated[index], quantity }
      return updated
    })
  }, [])

  const clearCart = useCallback(() => {
    setCart([])
    if (cartKey) AsyncStorage.removeItem(cartKey)
  }, [cartKey])

  const clearLastAdded = useCallback(() => setLastAddedIndex(null), [])

  const totalPrice = useMemo(() => cart.reduce((s, i) => s + lineTotal(i), 0), [cart])
  // Units, not pieces: this is what the minimum-order rule and the subscription
  // allowance count on the server, and the screen has to say the same number.
  const totalItems = useMemo(() => cart.reduce((s, i) => s + Math.ceil(unitsOf(i)), 0), [cart])

  const value = useMemo(() => ({ cart, addItem, removeItem, updateQuantity, clearCart, totalPrice, totalItems, lastAddedIndex, clearLastAdded }), [cart, addItem, removeItem, updateQuantity, clearCart, totalPrice, totalItems, lastAddedIndex, clearLastAdded])

  return (
    <CartContext.Provider value={value}>
      {children}
    </CartContext.Provider>
  )
}

export function useCart() {
  const ctx = useContext(CartContext)
  if (!ctx) throw new Error('useCart must be used inside CartProvider')
  return ctx
}
