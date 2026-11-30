'use client'

import { useState } from 'react'
import { supabase } from '@/lib/supabase'
import { MapPin, Check, Loader2, ExternalLink } from 'lucide-react'
import { useToast } from '@/components/ui/Toast'

export interface SavedAddress {
  id: string
  label: string
  lat: number
  lng: number
  building?: string | null
  floor?: string | null
  apartment?: string | null
  landmark?: string | null
  is_default?: boolean | null
}

interface Props {
  /** العميل المختار — العناوين بتتحفظ عليه */
  customerId: string | null
  /** عناوينه المحفوظة */
  addresses: SavedAddress[]
  value: string | null
  onChange: (addressId: string | null) => void
  /** بعد حفظ عنوان جديد */
  onSaved?: () => void | Promise<void>
}

const inputCls = 'w-full border border-navy-100 rounded-xl px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-100'

export default function LocationPicker({ customerId, addresses, value, onChange, onSaved }: Props) {
  const [adding, setAdding] = useState(false)
  const [link, setLink] = useState('')
  const [point, setPoint] = useState<{ lat: number; lng: number } | null>(null)
  const [resolving, setResolving] = useState(false)
  const [saving, setSaving] = useState(false)
  const [f, setF] = useState({ label: '', building: '', floor: '', apartment: '', landmark: '' })
  const { toast } = useToast()

  async function resolve() {
    if (!link.trim()) { toast('الزق لينك اللوكيشن', 'error'); return }
    setResolving(true); setPoint(null)
    try {
      const res = await fetch('/api/resolve-location', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: link.trim() }),
      })
      const data = await res.json()
      if (!res.ok) { toast(data?.error ?? 'تعذّر قراءة اللينك', 'error'); return }
      setPoint({ lat: data.lat, lng: data.lng })
    } catch {
      toast('تعذّر الاتصال', 'error')
    } finally {
      setResolving(false)
    }
  }

  async function save() {
    if (!customerId) { toast('اختار العميل الأول', 'error'); return }
    if (!point) { toast('تحقق من اللينك الأول', 'error'); return }
    if (!f.label.trim()) { toast('اكتب وصف للمكان', 'error'); return }

    setSaving(true)
    const { data, error } = await supabase.from('addresses').insert({
      user_id: customerId,
      label: f.label.trim(),
      lat: point.lat, lng: point.lng,
      building: f.building.trim() || null,
      floor: f.floor.trim() || null,
      apartment: f.apartment.trim() || null,
      landmark: f.landmark.trim() || null,
      is_default: addresses.length === 0,
    }).select('id').single()
    setSaving(false)

    if (error || !data) { toast('حصل خطأ أثناء حفظ العنوان', 'error'); return }
    onChange(data.id)
    setAdding(false); setLink(''); setPoint(null)
    setF({ label: '', building: '', floor: '', apartment: '', landmark: '' })
    toast('تم حفظ العنوان')
    await onSaved?.()
  }

  const selected = addresses.find(a => a.id === value)

  return (
    <div className="space-y-2">
      {/* العناوين المحفوظة */}
      {addresses.length > 0 && !adding && (
        <div className="space-y-1.5">
          {addresses.map(a => (
            <button key={a.id} type="button" onClick={() => onChange(a.id)}
              className={`w-full text-right border rounded-xl px-3 py-2 text-sm transition-colors ${
                a.id === value ? 'border-blue-400 bg-blue-50' : 'border-navy-100 hover:border-blue-200'}`}>
              <div className="flex items-center justify-between gap-2">
                <span className="flex items-center gap-1.5 min-w-0">
                  <MapPin size={14} className={a.id === value ? 'text-blue-600' : 'text-slate-400'} />
                  <span className="font-medium truncate">{a.label}</span>
                </span>
                <a href={`https://www.google.com/maps?q=${a.lat},${a.lng}`} target="_blank" rel="noreferrer"
                   onClick={e => e.stopPropagation()}
                   className="text-[11px] text-blue-600 hover:underline flex items-center gap-0.5 shrink-0">
                  <ExternalLink size={11} /> خريطة
                </a>
              </div>
              {(a.building || a.floor || a.apartment || a.landmark) && (
                <p className="text-[11px] text-slate-400 mt-0.5">
                  {[a.building && `عمارة ${a.building}`, a.floor && `دور ${a.floor}`,
                    a.apartment && `شقة ${a.apartment}`, a.landmark].filter(Boolean).join(' · ')}
                </p>
              )}
            </button>
          ))}
        </div>
      )}

      {!adding ? (
        <button type="button" onClick={() => setAdding(true)} disabled={!customerId}
          className="w-full border border-dashed border-navy-200 rounded-xl py-2 text-xs text-blue-600 font-medium hover:bg-blue-50 disabled:opacity-40 disabled:cursor-not-allowed">
          {customerId ? '+ عنوان جديد من لينك اللوكيشن' : 'اختار العميل الأول'}
        </button>
      ) : (
        <div className="border border-navy-100 rounded-xl p-3 space-y-2.5 bg-navy-50/30">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold">عنوان جديد</span>
            <button type="button" onClick={() => { setAdding(false); setPoint(null); setLink('') }}
              className="text-slate-400 hover:text-slate-600 text-xs">إلغاء</button>
          </div>

          <div className="flex gap-2">
            <input value={link} onChange={e => setLink(e.target.value)} dir="ltr"
              placeholder="https://maps.app.goo.gl/…" className={inputCls} />
            <button type="button" onClick={resolve} disabled={resolving}
              className="shrink-0 bg-blue-600 text-white px-3 rounded-xl text-xs font-medium disabled:opacity-50 flex items-center gap-1">
              {resolving ? <Loader2 size={14} className="animate-spin" /> : <Check size={14} />} تحقق
            </button>
          </div>
          <p className="text-[10px] text-slate-400">
            الزق اللينك اللي العميل بعته على واتساب، أو اكتب الإحداثيات كده: 30.0016, 31.5513
          </p>

          {point && (
            <>
              <div className="bg-emerald-50 border border-emerald-200 rounded-xl p-2.5">
                <p className="text-xs text-emerald-800 font-medium mb-1.5">
                  ✅ اتقرا: {point.lat.toFixed(5)}, {point.lng.toFixed(5)}
                </p>
                <a href={`https://www.google.com/maps?q=${point.lat},${point.lng}`} target="_blank" rel="noreferrer"
                   className="text-[11px] text-blue-600 hover:underline flex items-center gap-1">
                  <ExternalLink size={11} /> افتح الخريطة وتأكد إن المكان صح قبل الحفظ
                </a>
              </div>

              <input value={f.label} onChange={e => setF({ ...f, label: e.target.value })}
                placeholder="وصف المكان — مثال: كمبوند ذا سكوير" className={inputCls} />
              <div className="grid grid-cols-3 gap-2">
                <input value={f.building} onChange={e => setF({ ...f, building: e.target.value })}
                  placeholder="عمارة" className={inputCls} />
                <input value={f.floor} onChange={e => setF({ ...f, floor: e.target.value })}
                  placeholder="دور" className={inputCls} />
                <input value={f.apartment} onChange={e => setF({ ...f, apartment: e.target.value })}
                  placeholder="شقة" className={inputCls} />
              </div>
              <input value={f.landmark} onChange={e => setF({ ...f, landmark: e.target.value })}
                placeholder="علامة مميزة (اختياري)" className={inputCls} />

              <button type="button" onClick={save} disabled={saving}
                className="w-full bg-blue-600 text-white py-2 rounded-xl text-sm font-medium disabled:opacity-50">
                {saving ? 'جاري الحفظ…' : 'حفظ العنوان واختياره'}
              </button>
            </>
          )}
        </div>
      )}

      {selected && (
        <p className="text-[11px] text-emerald-600">
          السائق هيشوف العنوان ده ويقدر يفتح الخريطة عليه.
        </p>
      )}
    </div>
  )
}
