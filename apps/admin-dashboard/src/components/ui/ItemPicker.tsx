'use client'

import { useEffect, useMemo, useRef, useState } from 'react'
import { Search, X, Check } from 'lucide-react'
import { SERVICE_TYPE_LABELS, type ServiceType } from '@cleano/shared-types'

export interface PriceRow {
  item_type: string
  service_type: string
  price: number
  unit?: string
}

interface Props {
  prices: PriceRow[]
  /** القطعة والخدمة المختارة حالياً */
  value: { item_type: string; service_type: string }
  onChange: (v: { item_type: string; service_type: string }) => void
  placeholder?: string
}

/**
 * Arabic is written several ways for the same word, and staff type fast:
 * "عبايه" for "عباية", "ايشارب" for "أيشارب". Folding the variants into one
 * shape is what makes a search box usable here rather than annoying.
 */
export function normalizeAr(s: string): string {
  return (s ?? '')
    .replace(/[ً-ْٰـ]/g, '') // تشكيل وتطويل
    .replace(/[أإآٱ]/g, 'ا')
    .replace(/ى/g, 'ي')
    .replace(/ؤ/g, 'و')
    .replace(/ئ/g, 'ي')
    .replace(/ة/g, 'ه')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase()
}

const svcLabel = (s: string) => SERVICE_TYPE_LABELS[s as ServiceType] ?? s
// سقف أمان لو القائمة كبرت جداً — القائمة الحالية أصغر منه بكتير فبتظهر كاملة
const MAX_ROWS = 400

export default function ItemPicker({ prices, value, onChange, placeholder }: Props) {
  const [open, setOpen] = useState(false)
  const [q, setQ] = useState('')
  const [cursor, setCursor] = useState(0)
  const boxRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const listRef = useRef<HTMLDivElement>(null)

  // كل تركيبة (قطعة + خدمة) سطر لوحده، مرتبة بالاسم وبعدين بالسعر
  const rows = useMemo(() => {
    const out = prices.map(p => ({
      ...p,
      _hay: normalizeAr(`${p.item_type} ${svcLabel(p.service_type)}`),
    }))
    out.sort((a, b) =>
      a.item_type.localeCompare(b.item_type, 'ar') || Number(a.price) - Number(b.price))
    return out
  }, [prices])

  const matches = useMemo(() => {
    const needle = normalizeAr(q)
    if (!needle) return rows.slice(0, MAX_ROWS)
    // كل كلمة لازم تتواجد — يخلي "بنطلون كوي" يلاقي الصح
    const parts = needle.split(' ').filter(Boolean)
    return rows.filter(r => parts.every(p => r._hay.includes(p))).slice(0, MAX_ROWS)
  }, [rows, q])

  const total = useMemo(() => {
    const needle = normalizeAr(q)
    if (!needle) return rows.length
    const parts = needle.split(' ').filter(Boolean)
    return rows.filter(r => parts.every(p => r._hay.includes(p))).length
  }, [rows, q])

  useEffect(() => { setCursor(0) }, [q, open])

  // قفل القائمة لما تدوس بره
  useEffect(() => {
    if (!open) return
    function onDown(e: MouseEvent) {
      if (boxRef.current && !boxRef.current.contains(e.target as Node)) setOpen(false)
    }
    document.addEventListener('mousedown', onDown)
    return () => document.removeEventListener('mousedown', onDown)
  }, [open])

  // خلي السطر المحدد بالكيبورد باين
  useEffect(() => {
    if (!open || !listRef.current) return
    const el = listRef.current.querySelector<HTMLElement>(`[data-i="${cursor}"]`)
    el?.scrollIntoView({ block: 'nearest' })
  }, [cursor, open])

  function choose(r: PriceRow) {
    onChange({ item_type: r.item_type, service_type: r.service_type })
    setQ('')
    setOpen(false)
  }

  function onKeyDown(e: React.KeyboardEvent) {
    if (e.key === 'ArrowDown') { e.preventDefault(); setOpen(true); setCursor(c => Math.min(c + 1, matches.length - 1)) }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setCursor(c => Math.max(c - 1, 0)) }
    else if (e.key === 'Enter') {
      if (open && matches[cursor]) { e.preventDefault(); choose(matches[cursor]) }
    } else if (e.key === 'Escape') { setOpen(false) }
  }

  const selected = value.item_type && value.service_type
    ? prices.find(p => p.item_type === value.item_type && p.service_type === value.service_type)
    : undefined

  return (
    <div ref={boxRef} className="relative">
      {selected && !open ? (
        <button type="button" onClick={() => { setOpen(true); setTimeout(() => inputRef.current?.focus(), 0) }}
          className="w-full flex items-center gap-2 border border-primary-200 bg-primary-50/60 rounded-xl px-3 py-2 text-right">
          <Check size={14} className="text-primary-600 shrink-0" />
          <span className="flex-1 min-w-0 truncate text-sm font-medium">{selected.item_type}</span>
          <span className="text-[11px] text-gray-500 shrink-0">{svcLabel(selected.service_type)}</span>
          <span className="text-xs font-bold text-primary-600 shrink-0">{Number(selected.price)} ج.م</span>
          <span onClick={e => { e.stopPropagation(); onChange({ item_type: '', service_type: '' }) }}
            className="text-gray-400 hover:text-gray-600 shrink-0" aria-label="مسح الاختيار">
            <X size={14} />
          </span>
        </button>
      ) : (
        <div className="relative">
          <Search size={14} className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-400 pointer-events-none" />
          <input
            ref={inputRef}
            value={q}
            onChange={e => { setQ(e.target.value); setOpen(true) }}
            onFocus={() => setOpen(true)}
            onKeyDown={onKeyDown}
            placeholder={placeholder ?? 'ابحث باسم القطعة أو الخدمة…'}
            className="w-full border border-surface-border rounded-xl pr-9 pl-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-primary-100"
          />
        </div>
      )}

      {open && (
        <div ref={listRef}
          className="absolute z-50 mt-1 w-full max-h-72 overflow-auto rounded-xl border border-surface-border bg-white shadow-premium-lg">
          {matches.length === 0 ? (
            <p className="px-3 py-4 text-xs text-gray-400 text-center">مفيش نتائج لـ «{q}»</p>
          ) : (
            <>
              {/* فوق وثابت: تحت القائمة محدش بيشوفه */}
              <div className="sticky top-0 z-10 bg-white/95 backdrop-blur border-b border-surface-border/60 px-3 py-1.5 text-[11px] text-gray-400">
                {q
                  ? `${total} نتيجة`
                  : `${total} صنف وخدمة — اكتب للبحث أو انزل بالقائمة`}
                {total > matches.length && ` · بيعرض أول ${matches.length}`}
              </div>
              {matches.map((r, i) => (
                <button
                  key={`${r.item_type}|${r.service_type}`}
                  type="button"
                  data-i={i}
                  onMouseEnter={() => setCursor(i)}
                  onClick={() => choose(r)}
                  className={`w-full flex items-center gap-2 px-3 py-2 text-right transition-colors ${
                    i === cursor ? 'bg-primary-50' : 'hover:bg-surface-muted'}`}>
                  <span className="flex-1 min-w-0 truncate text-sm">{r.item_type}</span>
                  <span className="text-[11px] text-gray-400 shrink-0">{svcLabel(r.service_type)}</span>
                  <span className="text-xs font-semibold text-gray-700 shrink-0 w-16 text-left">
                    {Number(r.price)} ج.م
                  </span>
                </button>
              ))}
            </>
          )}
        </div>
      )}
    </div>
  )
}
