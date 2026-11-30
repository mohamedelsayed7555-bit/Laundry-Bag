'use client'

import { useMemo, useRef, useState, useEffect } from 'react'
import { supabase } from '@/lib/supabase'
import { Search, UserPlus, X, Check } from 'lucide-react'
import { useToast } from '@/components/ui/Toast'

export interface PickerCustomer {
  id: string
  name: string
  phone?: string | null
  customer_code?: string | null
  email?: string | null
}

interface Props {
  customers: PickerCustomer[]
  value: string
  onChange: (id: string) => void
  /** بعد إضافة عميل جديد — عشان الصفحة تعيد تحميل القائمة */
  onCreated?: () => void | Promise<void>
  placeholder?: string
}

const isEgyptPhone = (p: string) => /^01[0125][0-9]{8}$/.test(p.trim())

/** عميل مضاف يدوياً من الداشبورد — إيميله لسه وهمي */
export const isManualCustomer = (c: { email?: string | null }) =>
  !!c.email && c.email.startsWith('walkin_') && c.email.endsWith('@cleano.local')

export default function CustomerPicker({ customers, value, onChange, onCreated, placeholder }: Props) {
  const [query, setQuery] = useState('')
  const [open, setOpen] = useState(false)
  const [adding, setAdding] = useState(false)
  const [newName, setNewName] = useState('')
  const [newPhone, setNewPhone] = useState('')
  const [saving, setSaving] = useState(false)
  const boxRef = useRef<HTMLDivElement>(null)
  const { toast } = useToast()

  const selected = useMemo(() => customers.find(c => c.id === value), [customers, value])

  // قفل القائمة لما تدوس بره
  useEffect(() => {
    function onDoc(e: MouseEvent) {
      if (boxRef.current && !boxRef.current.contains(e.target as Node)) setOpen(false)
    }
    document.addEventListener('mousedown', onDoc)
    return () => document.removeEventListener('mousedown', onDoc)
  }, [])

  const results = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!q) return customers.slice(0, 50)
    return customers.filter(c =>
      (c.name ?? '').toLowerCase().includes(q) ||
      (c.phone ?? '').includes(q) ||
      (c.customer_code ?? '').toLowerCase().includes(q)
    ).slice(0, 50)
  }, [customers, query])

  async function createCustomer() {
    const name = newName.trim()
    const phone = newPhone.trim()
    if (!name) { toast('اكتب اسم العميل', 'error'); return }
    if (!isEgyptPhone(phone)) { toast('رقم الموبايل غير صحيح — لازم يبدأ بـ 01 ويكون 11 رقم', 'error'); return }

    setSaving(true)
    // لو الرقم موجود بالفعل نختاره بدل ما نعمل عميل مكرر
    const { data: existing } = await supabase.from('users')
      .select('id, name, customer_code').eq('phone', phone).eq('role', 'customer').maybeSingle()

    if (existing) {
      setSaving(false)
      onChange(existing.id)
      setAdding(false); setOpen(false); setNewName(''); setNewPhone('')
      toast(`الرقم ده مسجل بالفعل باسم ${existing.name} — تم اختياره`)
      await onCreated?.()
      return
    }

    const { data: newId, error } = await supabase.rpc('create_walkin_customer', {
      p_name: name, p_phone: phone,
    })
    setSaving(false)
    if (error || !newId) { toast('حصل خطأ أثناء إضافة العميل', 'error'); return }

    onChange(newId as string)
    setAdding(false); setOpen(false); setNewName(''); setNewPhone('')
    toast('تم إضافة العميل')
    await onCreated?.()
  }

  const inputCls = 'w-full border border-navy-100 rounded-xl px-3 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-blue-100'

  return (
    <div ref={boxRef} className="relative">
      {/* المختار حالياً */}
      {selected && !open ? (
        <button type="button" onClick={() => { setOpen(true); setQuery('') }}
          className="w-full flex items-center justify-between gap-2 border border-navy-100 rounded-xl px-3 py-2.5 text-sm text-right hover:border-blue-300">
          <span className="flex items-center gap-2 min-w-0">
            <span className="font-medium truncate">{selected.name}</span>
            {selected.customer_code && <span className="text-slate-400 text-xs">({selected.customer_code})</span>}
            {isManualCustomer(selected) && (
              <span className="text-[10px] bg-amber-50 text-amber-700 border border-amber-200 px-1.5 py-0.5 rounded">مضاف يدوي</span>
            )}
          </span>
          <span className="text-slate-400 text-xs shrink-0" dir="ltr">{selected.phone}</span>
        </button>
      ) : (
        <div className="flex items-center gap-2">
          <div className="relative flex-1">
            <Search size={15} className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400" />
            <input
              value={query}
              onChange={e => { setQuery(e.target.value); setOpen(true) }}
              onFocus={() => setOpen(true)}
              placeholder={placeholder ?? 'ابحث بالاسم أو رقم الموبايل…'}
              className={inputCls + ' pr-9'}
            />
          </div>
          <button type="button" onClick={() => { setAdding(true); setOpen(true) }}
            title="إضافة عميل جديد"
            className="shrink-0 flex items-center gap-1 bg-blue-600 text-white px-3 py-2.5 rounded-xl text-xs font-medium hover:bg-blue-700">
            <UserPlus size={15} /> جديد
          </button>
        </div>
      )}

      {/* القائمة / فورم الإضافة */}
      {open && (
        <div className="absolute z-30 mt-1 w-full bg-white border border-navy-100 rounded-xl shadow-lg overflow-hidden">
          {adding ? (
            <div className="p-3 space-y-2.5">
              <div className="flex items-center justify-between">
                <span className="text-sm font-semibold">عميل جديد</span>
                <button type="button" onClick={() => setAdding(false)} className="text-slate-400 hover:text-slate-600">
                  <X size={16} />
                </button>
              </div>
              <input value={newName} onChange={e => setNewName(e.target.value)}
                placeholder="اسم العميل" className={inputCls} />
              <input value={newPhone} onChange={e => setNewPhone(e.target.value)}
                placeholder="01xxxxxxxxx" dir="ltr" className={inputCls} />
              <button type="button" onClick={createCustomer} disabled={saving}
                className="w-full bg-blue-600 text-white py-2 rounded-xl text-sm font-medium disabled:opacity-50 flex items-center justify-center gap-1.5">
                <Check size={15} /> {saving ? 'جاري الحفظ…' : 'إضافة واختيار'}
              </button>
              <p className="text-[11px] text-slate-400 leading-relaxed">
                لو الرقم مسجل قبل كده هيتم اختيار العميل الموجود بدل ما يتكرر.
              </p>
            </div>
          ) : (
            <div className="max-h-64 overflow-y-auto">
              {results.length === 0 ? (
                <div className="p-4 text-center">
                  <p className="text-sm text-slate-500 mb-2">مفيش عميل بالبحث ده</p>
                  <button type="button" onClick={() => setAdding(true)}
                    className="text-xs text-blue-600 font-medium hover:underline">
                    + إضافة عميل جديد
                  </button>
                </div>
              ) : results.map(c => (
                <button key={c.id} type="button"
                  onClick={() => { onChange(c.id); setOpen(false); setQuery('') }}
                  className={`w-full flex items-center justify-between gap-2 px-3 py-2.5 text-sm text-right hover:bg-navy-50 ${c.id === value ? 'bg-blue-50' : ''}`}>
                  <span className="flex items-center gap-2 min-w-0">
                    <span className="truncate">{c.name}</span>
                    {c.customer_code && <span className="text-slate-400 text-xs shrink-0">({c.customer_code})</span>}
                    {isManualCustomer(c) && (
                      <span className="text-[10px] bg-amber-50 text-amber-700 border border-amber-200 px-1.5 py-0.5 rounded shrink-0">يدوي</span>
                    )}
                  </span>
                  <span className="text-slate-400 text-xs shrink-0" dir="ltr">{c.phone}</span>
                </button>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  )
}
