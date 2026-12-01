'use client'

import { useEffect, useMemo, useState } from 'react'
import { supabase } from '@/lib/supabase'
import DataTable from '@/components/ui/DataTable'
import Badge from '@/components/ui/Badge'
import Modal from '@/components/ui/Modal'
import { Plus, Edit2, Power, Trash2, Megaphone, Users, User, Search } from 'lucide-react'
import { motion } from 'framer-motion'
import { useToast } from '@/components/ui/Toast'
import PermissionGate from '@/components/ui/PermissionGate'
import { useAuth } from '@/lib/auth-context'
import { SERVICE_TYPE_LABELS, type ServiceType } from '@cleano/shared-types'

const svcLabel = (s: string) => SERVICE_TYPE_LABELS[s as ServiceType] ?? s

type PromoType = 'percentage' | 'fixed' | 'per_service'

interface PromoForm {
  name: string
  type: PromoType
  value: number
  max_discount: number | null
  scope: 'all' | 'customer'
  customer_ids: string[]
  starts_at: string
  ends_at: string
  /** نسبة لكل خدمة — تستخدم مع per_service بس. الخدمة اللي مش هنا مفيش عليها خصم */
  rates: Record<string, number>
}

// الافتراضي: يبدأ دلوقتي وينتهي بعد 3 أيام
function localInput(d: Date) {
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`
}
const emptyForm = (): PromoForm => {
  const now = new Date()
  const end = new Date(now.getTime() + 3 * 24 * 60 * 60 * 1000)
  return {
    name: '', type: 'percentage', value: 50, max_discount: null,
    scope: 'all', customer_ids: [], rates: {},
    starts_at: localInput(now), ends_at: localInput(end),
  }
}

/** الصفوف اللي فيها نسبة فعلاً — ده اللي بيتبعت للسيرفر */
function cleanRates(rates: Record<string, number>): Record<string, number> {
  const out: Record<string, number> = {}
  for (const [k, v] of Object.entries(rates)) {
    const n = Number(v)
    if (Number.isFinite(n) && n > 0) out[k] = n
  }
  return out
}

export default function PromotionsPage() {
  const [rows, setRows] = useState<any[]>([])
  const [customers, setCustomers] = useState<any[]>([])
  const [loading, setLoading] = useState(true)
  const [showAdd, setShowAdd] = useState(false)
  const [editItem, setEditItem] = useState<any>(null)
  const [saving, setSaving] = useState(false)
  const [form, setForm] = useState<PromoForm>(emptyForm())
  const [deleteConfirm, setDeleteConfirm] = useState<any>(null)
  const [custQuery, setCustQuery] = useState('')
  // الخدمات بتتقرا من جدول الأسعار نفسه، فأي خدمة جديدة بتظهر لوحدها
  const [serviceTypes, setServiceTypes] = useState<string[]>([])

  function toggleCustomer(id: string) {
    setForm(f => ({
      ...f,
      customer_ids: f.customer_ids.includes(id)
        ? f.customer_ids.filter(x => x !== id)
        : [...f.customer_ids, id],
    }))
  }

  const filteredCustomers = useMemo(() => {
    const q = custQuery.trim().toLowerCase()
    if (!q) return customers.slice(0, 60)
    return customers.filter(c =>
      (c.name ?? '').toLowerCase().includes(q) ||
      (c.phone ?? '').includes(q) ||
      (c.customer_code ?? '').toLowerCase().includes(q)
    ).slice(0, 60)
  }, [customers, custQuery])
  const { toast } = useToast()
  const { hasPermission } = useAuth()

  useEffect(() => { loadData() }, [])

  async function loadData() {
    const [{ data: promos }, { data: custs }, { data: svc }] = await Promise.all([
      supabase.from('promotions')
        .select('*, customer:users!promotions_customer_id_fkey(name, phone, customer_code)')
        .order('created_at', { ascending: false }),
      supabase.from('users').select('id, name, phone, customer_code')
        .eq('role', 'customer').order('name'),
      supabase.from('prices').select('service_type').eq('is_active', true),
    ])
    setRows(promos ?? [])
    setCustomers(custs ?? [])
    setServiceTypes([...new Set((svc ?? []).map((p: any) => p.service_type as string))].sort())
    setLoading(false)
  }

  function buildPayload() {
    const perService = form.type === 'per_service'
    return {
      name: form.name.trim(),
      type: form.type,
      // حملة بالخدمة النسب بتاعتها جوه rates، فالقيمة صفر
      value: perService ? 0 : Number(form.value),
      rates: perService ? cleanRates(form.rates) : null,
      max_discount: form.type !== 'fixed' && form.max_discount ? Number(form.max_discount) : null,
      scope: form.scope,
      customer_id: null,
      customer_ids: form.scope === 'customer' ? form.customer_ids : null,
      starts_at: new Date(form.starts_at).toISOString(),
      ends_at: new Date(form.ends_at).toISOString(),
    }
  }

  function validate() {
    if (!form.name.trim()) { toast('اكتب اسم الحملة — ده اللي العميل هيشوفه', 'error'); return false }
    if (form.type === 'per_service') {
      const r = cleanRates(form.rates)
      if (Object.keys(r).length === 0) { toast('حط نسبة على خدمة واحدة على الأقل', 'error'); return false }
      if (Object.values(r).some(v => v > 100)) { toast('النسبة مينفعش تزيد عن 100%', 'error'); return false }
    } else {
      if (!(Number(form.value) > 0)) { toast('قيمة الخصم لازم تكون أكبر من صفر', 'error'); return false }
      if (form.type === 'percentage' && Number(form.value) > 100) { toast('النسبة مينفعش تزيد عن 100%', 'error'); return false }
    }
    if (form.scope === 'customer' && form.customer_ids.length === 0) { toast('اختار عميل واحد على الأقل', 'error'); return false }
    if (new Date(form.ends_at) <= new Date(form.starts_at)) { toast('تاريخ النهاية لازم يكون بعد البداية', 'error'); return false }
    return true
  }

  async function handleAdd(e: React.FormEvent) {
    e.preventDefault()
    if (!validate()) return
    setSaving(true)
    const { error } = await supabase.from('promotions').insert({ ...buildPayload(), is_active: true })
    setSaving(false)
    if (!error) { setShowAdd(false); setForm(emptyForm()); loadData(); toast('تم إنشاء الحملة') }
    else { toast('حدث خطأ: ' + error.message, 'error') }
  }

  async function handleEdit(e: React.FormEvent) {
    e.preventDefault()
    if (!editItem || !validate()) return
    setSaving(true)
    const { error } = await supabase.from('promotions').update(buildPayload()).eq('id', editItem.id)
    setSaving(false)
    if (!error) { setEditItem(null); loadData(); toast('تم تعديل الحملة') }
    else { toast('حدث خطأ أثناء التعديل', 'error') }
  }

  async function toggleActive(id: string, current: boolean) {
    await supabase.from('promotions').update({ is_active: !current }).eq('id', id)
    loadData()
    toast(current ? 'تم إيقاف الحملة' : 'تم تفعيل الحملة')
  }

  async function handleDelete(id: string) {
    const { error } = await supabase.from('promotions').delete().eq('id', id)
    setDeleteConfirm(null)
    if (!error) { loadData(); toast('تم حذف الحملة') }
    else { toast('مينفعش تحذف حملة مرتبطة بأوردرات — أوقفها بدل الحذف', 'error') }
  }

  function openEdit(item: any) {
    setForm({
      name: item.name, type: item.type, value: Number(item.value),
      max_discount: item.max_discount ? Number(item.max_discount) : null,
      scope: item.scope,
      customer_ids: item.customer_ids ?? (item.customer_id ? [item.customer_id] : []),
      rates: (item.rates ?? {}) as Record<string, number>,
      starts_at: localInput(new Date(item.starts_at)),
      ends_at: localInput(new Date(item.ends_at)),
    })
    setCustQuery('')
    setEditItem(item)
  }

  function statusOf(r: any) {
    const now = Date.now()
    if (!r.is_active) return { label: 'موقوفة', variant: 'neutral' as const }
    if (new Date(r.starts_at).getTime() > now) return { label: 'لسه مابدأتش', variant: 'warning' as const }
    if (new Date(r.ends_at).getTime() < now) return { label: 'انتهت', variant: 'neutral' as const }
    return { label: 'شغّالة دلوقتي', variant: 'success' as const }
  }

  const fmt = (d: string) => new Date(d).toLocaleString('ar-EG', {
    day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit',
  })

  const columns = [
    { key: 'name', label: 'الحملة', render: (r: any) => (
      <div>
        <div className="font-semibold">{r.name}</div>
        <div className="text-[11px] text-slate-400">
          {r.type === 'per_service'
            ? Object.entries((r.rates ?? {}) as Record<string, number>)
                .map(([k, v]) => `${svcLabel(k)} ${Number(v)}%`).join(' · ')
            : r.type === 'percentage' ? `${Number(r.value)}%` : `${Number(r.value)} ج.م`}
          {r.max_discount ? ` — بحد أقصى ${Number(r.max_discount)} ج.م` : ''}
        </div>
      </div>
    )},
    { key: 'scope', label: 'لمين', render: (r: any) => {
      if (r.scope === 'all') {
        return <span className="inline-flex items-center gap-1 text-emerald-600 text-xs font-medium"><Users size={13}/> كل العملاء</span>
      }
      const ids: string[] = r.customer_ids ?? (r.customer_id ? [r.customer_id] : [])
      const names = ids.map(id => customers.find(c => c.id === id)?.name).filter(Boolean) as string[]
      if (names.length === 0) return <span className="text-slate-400 text-xs">—</span>
      return (
        <span className="inline-flex items-center gap-1 text-blue-600 text-xs font-medium"
              title={names.join('، ')}>
          <User size={13}/>
          {names.length === 1 ? names[0] : `${names[0]} و${names.length - 1} غيره`}
        </span>
      )
    }},
    { key: 'period', label: 'المدة', render: (r: any) => (
      <div className="text-[11px] leading-relaxed">
        <div>من {fmt(r.starts_at)}</div>
        <div className="text-slate-400">لحد {fmt(r.ends_at)}</div>
      </div>
    )},
    { key: 'status', label: 'الحالة', render: (r: any) => {
      const s = statusOf(r)
      return <Badge variant={s.variant}>{s.label}</Badge>
    }},
    { key: 'actions', label: '', render: (r: any) => (
      <PermissionGate permission="orders.edit">
        <div className="flex items-center gap-1">
          <button onClick={() => openEdit(r)} title="تعديل"
            className="p-1.5 rounded-lg text-slate-500 hover:bg-slate-100"><Edit2 size={15}/></button>
          <button onClick={() => toggleActive(r.id, r.is_active)} title={r.is_active ? 'إيقاف' : 'تفعيل'}
            className={`p-1.5 rounded-lg ${r.is_active ? 'text-amber-600 hover:bg-amber-50' : 'text-emerald-600 hover:bg-emerald-50'}`}>
            <Power size={15}/></button>
          <button onClick={() => setDeleteConfirm(r)} title="حذف"
            className="p-1.5 rounded-lg text-rose-500 hover:bg-rose-50"><Trash2 size={15}/></button>
        </div>
      </PermissionGate>
    )},
  ]

  const formFields = (
    <div className="space-y-4">
      <div>
        <label className="block text-sm font-medium mb-1">اسم الحملة</label>
        <input value={form.name} onChange={e => setForm({ ...form, name: e.target.value })}
          placeholder="مثال: خصم نهاية الأسبوع"
          className="w-full border rounded-xl px-3 py-2 text-sm" />
        <p className="text-[11px] text-slate-400 mt-1">ده الاسم اللي هيظهر للعميل في الفاتورة وللسائق.</p>
      </div>

      <div className={form.type === 'per_service' ? '' : 'grid grid-cols-2 gap-3'}>
        <div>
          <label className="block text-sm font-medium mb-1">نوع الخصم</label>
          <select value={form.type} onChange={e => setForm({ ...form, type: e.target.value as PromoType })}
            className="w-full border rounded-xl px-3 py-2 text-sm">
            <option value="percentage">نسبة موحّدة %</option>
            <option value="fixed">مبلغ ثابت</option>
            <option value="per_service">خصم لكل خدمة</option>
          </select>
        </div>
        {form.type !== 'per_service' && (
          <div>
            <label className="block text-sm font-medium mb-1">
              {form.type === 'percentage' ? 'النسبة (%)' : 'المبلغ (ج.م)'}
            </label>
            <input type="number" min={1} value={form.value}
              onChange={e => setForm({ ...form, value: Number(e.target.value) })}
              className="w-full border rounded-xl px-3 py-2 text-sm" />
          </div>
        )}
      </div>

      {form.type === 'per_service' && (
        <div className="border border-slate-200 rounded-xl p-3 bg-slate-50/60">
          <label className="block text-sm font-medium mb-1">النسبة لكل خدمة</label>
          <p className="text-[11px] text-slate-400 mb-2">
            سيب الخانة فاضية يعني مفيش خصم على الخدمة دي. الأوردر المختلط كل سطر بياخد نسبة خدمته.
          </p>
          <div className="space-y-1.5">
            {serviceTypes.map(s => (
              <div key={s} className="flex items-center gap-2">
                <span className="flex-1 text-sm">{svcLabel(s)}</span>
                <input type="number" min={1} max={100} inputMode="numeric"
                  value={form.rates[s] ?? ''}
                  onChange={e => {
                    const next = { ...form.rates }
                    if (e.target.value === '') delete next[s]
                    else next[s] = Number(e.target.value)
                    setForm({ ...form, rates: next })
                  }}
                  placeholder="—"
                  className="w-20 border rounded-lg px-2 py-1.5 text-sm text-center" />
                <span className="text-xs text-slate-400 w-4">%</span>
              </div>
            ))}
            {serviceTypes.length === 0 && (
              <p className="text-xs text-slate-400">مفيش خدمات ليها أسعار مفعّلة.</p>
            )}
          </div>
          {Object.keys(cleanRates(form.rates)).length > 0 && (
            <p className="text-[11px] text-emerald-600 mt-2">
              {Object.entries(cleanRates(form.rates)).map(([k, v]) => `${svcLabel(k)} ${v}%`).join(' · ')}
            </p>
          )}
        </div>
      )}

      {form.type !== 'fixed' && (
        <div>
          <label className="block text-sm font-medium mb-1">أقصى خصم (اختياري)</label>
          <input type="number" min={1} value={form.max_discount ?? ''}
            onChange={e => setForm({ ...form, max_discount: e.target.value ? Number(e.target.value) : null })}
            placeholder="سيبها فاضية يعني مفيش حد أقصى"
            className="w-full border rounded-xl px-3 py-2 text-sm" />
          <p className="text-[11px] text-slate-400 mt-1">يحميك من خصم كبير على الأوردرات الضخمة.</p>
        </div>
      )}

      <div>
        <label className="block text-sm font-medium mb-1">الحملة لمين</label>
        <select value={form.scope}
          onChange={e => setForm({ ...form, scope: e.target.value as any, customer_ids: [] })}
          className="w-full border rounded-xl px-3 py-2 text-sm">
          <option value="all">كل العملاء</option>
          <option value="customer">عملاء محددين</option>
        </select>
      </div>

      {form.scope === 'customer' && (
        <div>
          <label className="block text-sm font-medium mb-1">
            العملاء
            {form.customer_ids.length > 0 && (
              <span className="text-blue-600 font-normal"> — متحدد {form.customer_ids.length}</span>
            )}
          </label>

          {/* المختارين */}
          {form.customer_ids.length > 0 && (
            <div className="flex flex-wrap gap-1.5 mb-2">
              {form.customer_ids.map(id => {
                const c = customers.find(x => x.id === id)
                return (
                  <span key={id}
                    className="inline-flex items-center gap-1 bg-blue-50 text-blue-700 border border-blue-200 rounded-lg px-2 py-1 text-xs">
                    {c?.name ?? '—'}
                    <button type="button" onClick={() => toggleCustomer(id)}
                      className="hover:text-blue-900 font-bold leading-none">×</button>
                  </span>
                )
              })}
              <button type="button" onClick={() => setForm({ ...form, customer_ids: [] })}
                className="text-xs text-rose-500 hover:underline px-1">مسح الكل</button>
            </div>
          )}

          {/* البحث */}
          <div className="relative">
            <Search size={15} className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400" />
            <input value={custQuery} onChange={e => setCustQuery(e.target.value)}
              placeholder="ابحث بالاسم أو رقم الموبايل…"
              className="w-full border rounded-xl pr-9 pl-3 py-2 text-sm" />
          </div>

          {/* النتايج */}
          <div className="mt-1.5 border rounded-xl max-h-48 overflow-y-auto divide-y">
            {filteredCustomers.length === 0 ? (
              <p className="p-3 text-xs text-slate-400 text-center">مفيش عميل بالبحث ده</p>
            ) : filteredCustomers.map(c => {
              const on = form.customer_ids.includes(c.id)
              return (
                <button key={c.id} type="button" onClick={() => toggleCustomer(c.id)}
                  className={`w-full flex items-center justify-between gap-2 px-3 py-2 text-sm text-right hover:bg-slate-50 ${on ? 'bg-blue-50' : ''}`}>
                  <span className="flex items-center gap-2 min-w-0">
                    <span className={`w-4 h-4 rounded border flex items-center justify-center shrink-0 ${on ? 'bg-blue-600 border-blue-600 text-white' : 'border-slate-300'}`}>
                      {on && <span className="text-[10px] leading-none">✓</span>}
                    </span>
                    <span className="truncate">{c.name}</span>
                    {c.customer_code && <span className="text-slate-400 text-xs shrink-0">({c.customer_code})</span>}
                  </span>
                  <span className="text-slate-400 text-xs shrink-0" dir="ltr">{c.phone}</span>
                </button>
              )
            })}
          </div>
        </div>
      )}

      <div className="grid grid-cols-2 gap-3">
        <div>
          <label className="block text-sm font-medium mb-1">تبدأ</label>
          <input type="datetime-local" value={form.starts_at}
            onChange={e => setForm({ ...form, starts_at: e.target.value })}
            className="w-full border rounded-xl px-3 py-2 text-sm" />
        </div>
        <div>
          <label className="block text-sm font-medium mb-1">تنتهي</label>
          <input type="datetime-local" value={form.ends_at}
            onChange={e => setForm({ ...form, ends_at: e.target.value })}
            className="w-full border rounded-xl px-3 py-2 text-sm" />
        </div>
      </div>

      <div className="bg-amber-50 border border-amber-200 rounded-xl p-3 text-[11px] text-amber-800 leading-relaxed">
        <b>مهم:</b> الخصم بيتطبق على قيمة الخدمات بس — <b>رسوم التوصيل مش داخلة</b>.
        الاشتراكات وعرض الشنطة بره الحملة. ولو العميل معاه كوبون، بياخد <b>الأكبر</b> من الاتنين مش الاتنين مع بعض.
      </div>
    </div>
  )

  return (
    <div className="space-y-5">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-xl font-bold flex items-center gap-2"><Megaphone size={20}/> حملات الخصم</h1>
          <p className="text-sm text-slate-500 mt-0.5">خصم بيتطبق تلقائي من غير ما العميل يكتب أي كود.</p>
        </div>
        <PermissionGate permission="orders.edit">
          <button onClick={() => { setForm(emptyForm()); setCustQuery(''); setShowAdd(true) }}
            className="flex items-center gap-2 bg-blue-600 text-white px-4 py-2 rounded-xl text-sm font-medium hover:bg-blue-700">
            <Plus size={16}/> حملة جديدة
          </button>
        </PermissionGate>
      </div>

      <motion.div initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }}>
        <DataTable columns={columns} data={rows} emptyMessage={loading ? 'جاري التحميل…' : 'مفيش حملات لسه'} />
      </motion.div>

      <Modal open={showAdd} onClose={() => setShowAdd(false)} title="حملة جديدة">
        <form onSubmit={handleAdd} className="space-y-4">
          {formFields}
          <div className="flex gap-2 pt-2">
            <button type="submit" disabled={saving}
              className="flex-1 bg-blue-600 text-white py-2.5 rounded-xl text-sm font-medium disabled:opacity-50">
              {saving ? 'جاري الحفظ…' : 'إنشاء الحملة'}
            </button>
            <button type="button" onClick={() => setShowAdd(false)}
              className="px-5 border rounded-xl text-sm">إلغاء</button>
          </div>
        </form>
      </Modal>

      <Modal open={!!editItem} onClose={() => setEditItem(null)} title="تعديل الحملة">
        <form onSubmit={handleEdit} className="space-y-4">
          {formFields}
          <div className="flex gap-2 pt-2">
            <button type="submit" disabled={saving}
              className="flex-1 bg-blue-600 text-white py-2.5 rounded-xl text-sm font-medium disabled:opacity-50">
              {saving ? 'جاري الحفظ…' : 'حفظ التعديل'}
            </button>
            <button type="button" onClick={() => setEditItem(null)}
              className="px-5 border rounded-xl text-sm">إلغاء</button>
          </div>
        </form>
      </Modal>

      <Modal open={!!deleteConfirm} onClose={() => setDeleteConfirm(null)} title="حذف الحملة">
        <p className="text-sm text-slate-600">
          متأكد من حذف <b>{deleteConfirm?.name}</b>؟ لو الحملة اتطبقت على أوردرات قبل كده،
          الأفضل <b>توقفها</b> بدل ما تحذفها عشان سجل الأوردرات يفضل سليم.
        </p>
        <div className="flex gap-2 pt-4">
          <button onClick={() => handleDelete(deleteConfirm.id)}
            className="flex-1 bg-rose-600 text-white py-2.5 rounded-xl text-sm font-medium">حذف</button>
          <button onClick={() => setDeleteConfirm(null)}
            className="px-5 border rounded-xl text-sm">إلغاء</button>
        </div>
      </Modal>
    </div>
  )
}
