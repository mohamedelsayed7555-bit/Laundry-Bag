'use client'

import { useEffect, useState } from 'react'
import { supabase } from '@/lib/supabase'
import { MapPin, Check, Loader2, ExternalLink, TriangleAlert, Pencil, Lock } from 'lucide-react'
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
  // العنوان اللي بنعدّله دلوقتي — null يعني إحنا بنضيف جديد
  const [editing, setEditing] = useState<SavedAddress | null>(null)
  // عنوان عليه طلب شغال: السائق ماسك إحداثياته، فتعديله بيبعته مكان
  // والتطبيق يوريه مكان تاني. نفس القفل الموجود في تطبيق العميل.
  const [locks, setLocks] = useState<Record<string, string>>({})
  // العنوان اتحفظ بس طلع بره نطاق التغطية — قرار المشي بيه قرار الأدمن
  const [outOfZone, setOutOfZone] = useState<{ id: string; km: number } | null>(null)
  const { toast } = useToast()
  // عنوان اتسجل قبل كده ممكن يكون بره التغطية برضه — نفحصهم كلهم مرة واحدة
  const [zones, setZones] = useState<Record<string, boolean>>({})
  useEffect(() => {
    let alive = true
    if (addresses.length === 0) { setZones({}); return }
    ;(async () => {
      const out: Record<string, boolean> = {}
      await Promise.all(addresses.map(async a => {
        const { data } = await supabase.rpc('is_point_in_zone', {
          p_lat: Number(a.lat), p_lng: Number(a.lng),
        })
        out[a.id] = data !== false
      }))
      if (alive) setZones(out)
    })()
    return () => { alive = false }
  }, [addresses])

  // أنهي عناوين عليها طلب شغال — السيرفر هو اللي بيقرر، والزرار بيتعطّل على أساسه
  useEffect(() => {
    let alive = true
    if (!customerId) { setLocks({}); return }
    ;(async () => {
      const { data } = await supabase.rpc('admin_address_locks', { p_user_id: customerId })
      if (!alive) return
      const map: Record<string, string> = {}
      for (const r of (data as any[]) ?? []) map[r.address_id] = r.order_number
      setLocks(map)
    })()
    return () => { alive = false }
  }, [customerId, addresses])

  // عنوان واحد أو عنوان افتراضي: يتحدد لوحده بدل ضغطة من غير فايدة
  useEffect(() => {
    if (value || addresses.length === 0) return
    const pick = addresses.find(a => a.is_default) ?? (addresses.length === 1 ? addresses[0] : null)
    if (pick) onChange(pick.id)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [addresses, value])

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
      // لينك «مكان» مافيهوش دبوس، فالإحداثيات اتفكّت من الـPlus Code: دقتها
      // حوالي ١٤ متر. نقول كده بصراحة عشان الموظف يتأكد من الخريطة قبل الحفظ.
      if (data.approx) toast('اتقرا من الـPlus Code — تأكد من الخريطة، الدقة حوالي ١٤ متر', 'warning')
    } catch {
      toast('تعذّر الاتصال', 'error')
    } finally {
      setResolving(false)
    }
  }

  function reset() {
    setAdding(false); setEditing(null); setLink(''); setPoint(null)
    setF({ label: '', building: '', floor: '', apartment: '', landmark: '' })
  }

  function openEdit(a: SavedAddress) {
    if (locks[a.id]) return
    setEditing(a); setAdding(true); setLink('')
    setPoint({ lat: Number(a.lat), lng: Number(a.lng) })
    setF({
      label: a.label ?? '', building: a.building ?? '', floor: a.floor ?? '',
      apartment: a.apartment ?? '', landmark: a.landmark ?? '',
    })
  }

  async function save() {
    if (!customerId) { toast('اختار العميل الأول', 'error'); return }
    if (!point) { toast('تحقق من اللينك الأول', 'error'); return }
    if (!f.label.trim()) { toast('اكتب وصف للمكان', 'error'); return }

    setSaving(true)
    // الحفظ بيعدي على دالة بصلاحية أدمن: سياسة الجدول بتسمح للعميل بنفسه بس.
    // والتعديل بيترفض على السيرفر لو العنوان عليه طلب شغال، مهما عملت الواجهة.
    const { data, error } = editing
      ? await supabase.rpc('admin_update_address', {
          p_address_id: editing.id,
          p_label: f.label.trim(),
          p_lat: point.lat, p_lng: point.lng,
          p_building: f.building.trim() || null,
          p_floor: f.floor.trim() || null,
          p_apartment: f.apartment.trim() || null,
          p_landmark: f.landmark.trim() || null,
        })
      : await supabase.rpc('admin_add_address', {
          p_user_id: customerId,
          p_label: f.label.trim(),
          p_lat: point.lat, p_lng: point.lng,
          p_building: f.building.trim() || null,
          p_floor: f.floor.trim() || null,
          p_apartment: f.apartment.trim() || null,
          p_landmark: f.landmark.trim() || null,
        })
    setSaving(false)

    const res = data as any
    if (error) { toast('حصل خطأ أثناء حفظ العنوان', 'error'); return }

    if (editing) {
      if (res?.ok !== true) {
        toast(res?.reason === 'locked'
          ? `مينفعش — العنوان ده على الطلب ${res.order_number} وهو لسه شغال`
          : 'حصل خطأ أثناء التعديل', 'error')
        return
      }
    } else if (!res?.id) {
      toast('حصل خطأ أثناء حفظ العنوان', 'error'); return
    }

    const savedId = editing ? editing.id : res.id
    const wasEditing = !!editing
    onChange(savedId)
    reset()
    if (res.in_zone === false) {
      setOutOfZone({ id: savedId, km: Number(res.distance_km) || 0 })
      toast(`${wasEditing ? 'اتعدّل' : 'اتحفظ'} — بس بره نطاق التغطية (${res.distance_km} كم)`, 'error')
    } else {
      setOutOfZone(null)
      toast(wasEditing ? 'تم تعديل العنوان' : 'تم حفظ العنوان')
    }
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
                  {zones[a.id] === false && (
                    <span className="text-[10px] bg-amber-50 text-amber-700 border border-amber-200 px-1.5 py-0.5 rounded shrink-0">
                      بره التغطية
                    </span>
                  )}
                </span>
                <span className="flex items-center gap-2 shrink-0">
                  {locks[a.id] ? (
                    <span title={`على الطلب ${locks[a.id]} وهو لسه شغال`}
                      className="text-[10px] text-slate-400 flex items-center gap-0.5">
                      <Lock size={10} /> مقفول
                    </span>
                  ) : (
                    <span role="button" tabIndex={0}
                      onClick={e => { e.stopPropagation(); openEdit(a) }}
                      onKeyDown={e => { if (e.key === 'Enter') { e.stopPropagation(); openEdit(a) } }}
                      className="text-[11px] text-slate-500 hover:text-blue-600 flex items-center gap-0.5 cursor-pointer">
                      <Pencil size={11} /> تعديل
                    </span>
                  )}
                  <a href={`https://www.google.com/maps?q=${a.lat},${a.lng}`} target="_blank" rel="noreferrer"
                     onClick={e => e.stopPropagation()}
                     className="text-[11px] text-blue-600 hover:underline flex items-center gap-0.5">
                    <ExternalLink size={11} /> خريطة
                  </a>
                </span>
              </div>
              {locks[a.id] && (
                <p className="text-[10px] text-slate-400 mt-0.5">
                  عليه الطلب {locks[a.id]} — السائق ماسك إحداثياته، فمينفعش يتعدّل دلوقتي
                </p>
              )}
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
            <span className="text-xs font-semibold">{editing ? `تعديل: ${editing.label}` : 'عنوان جديد'}</span>
            <button type="button" onClick={reset}
              className="text-slate-400 hover:text-slate-600 text-xs">إلغاء</button>
          </div>

          {editing && (
            <p className="text-[10px] text-amber-700 bg-amber-50 border border-amber-200 rounded-lg px-2 py-1.5">
              التعديل ده هيظهر للعميل في تطبيقه. سيب خانة اللينك فاضية لو المكان زي ما هو
              وإنت بتصحّح الوصف بس.
            </p>
          )}

          <div className="flex gap-2">
            <input value={link} onChange={e => setLink(e.target.value)} dir="ltr"
              placeholder="https://maps.app.goo.gl/…" className={inputCls} />
            <button type="button" onClick={resolve} disabled={resolving}
              className="shrink-0 bg-blue-600 text-white px-3 rounded-xl text-xs font-medium disabled:opacity-50 flex items-center gap-1">
              {resolving ? <Loader2 size={14} className="animate-spin" /> : <Check size={14} />} تحقق
            </button>
          </div>
          <p className="text-[10px] text-slate-400">
            الزق اللينك اللي العميل بعته على واتساب، أو الإحداثيات كده: 30.0016, 31.5513، أو الـPlus Code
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
                {saving ? 'جاري الحفظ…' : editing ? 'احفظ التعديل' : 'حفظ العنوان واختياره'}
              </button>
            </>
          )}
        </div>
      )}

      {selected && outOfZone?.id === selected.id ? (
        <div className="flex items-start gap-2 bg-amber-50 border border-amber-200 rounded-xl p-2.5">
          <TriangleAlert size={15} className="text-amber-600 shrink-0 mt-0.5" />
          <p className="text-[11px] text-amber-800 leading-relaxed">
            <b>العنوان ده بره نطاق التغطية</b> — على بُعد {outOfZone.km} كم من المغسلة.
            التطبيق كان هيرفضه. تقدر تكمّل لو إنت موافق توصّله، بس خد بالك من المسافة.
          </p>
        </div>
      ) : selected ? (
        <p className="text-[11px] text-emerald-600">
          السائق هيشوف العنوان ده ويقدر يفتح الخريطة عليه.
        </p>
      ) : null}
    </div>
  )
}
