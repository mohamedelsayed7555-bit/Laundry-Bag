'use client'

import { useEffect, useState } from 'react'
import { supabase } from '@/lib/supabase'
import DataTable from '@/components/ui/DataTable'
import Badge from '@/components/ui/Badge'
import Modal from '@/components/ui/Modal'
import { Plus, Edit2, Power, Trash2, Megaphone, Users, User } from 'lucide-react'
import { motion } from 'framer-motion'
import { useToast } from '@/components/ui/Toast'
import PermissionGate from '@/components/ui/PermissionGate'
import { useAuth } from '@/lib/auth-context'

interface PromoForm {
  name: string
  type: 'percentage' | 'fixed'
  value: number
  max_discount: number | null
  scope: 'all' | 'customer'
  customer_id: string | null
  starts_at: string
  ends_at: string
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
    scope: 'all', customer_id: null,
    starts_at: localInput(now), ends_at: localInput(end),
  }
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
  const { toast } = useToast()
  const { hasPermission } = useAuth()

  useEffect(() => { loadData() }, [])

  async function loadData() {
    const [{ data: promos }, { data: custs }] = await Promise.all([
      supabase.from('promotions')
        .select('*, customer:users!promotions_customer_id_fkey(name, phone, customer_code)')
        .order('created_at', { ascending: false }),
      supabase.from('users').select('id, name, phone, customer_code')
        .eq('role', 'customer').order('name'),
    ])
    setRows(promos ?? [])
    setCustomers(custs ?? [])
    setLoading(false)
  }

  function buildPayload() {
    return {
      name: form.name.trim(),
      type: form.type,
      value: Number(form.value),
      max_discount: form.type === 'percentage' && form.max_discount ? Number(form.max_discount) : null,
      scope: form.scope,
      customer_id: form.scope === 'customer' ? form.customer_id : null,
      starts_at: new Date(form.starts_at).toISOString(),
      ends_at: new Date(form.ends_at).toISOString(),
    }
  }

  function validate() {
    if (!form.name.trim()) { toast('اكتب اسم الحملة — ده اللي العميل هيشوفه', 'error'); return false }
    if (!(Number(form.value) > 0)) { toast('قيمة الخصم لازم تكون أكبر من صفر', 'error'); return false }
    if (form.type === 'percentage' && Number(form.value) > 100) { toast('النسبة مينفعش تزيد عن 100%', 'error'); return false }
    if (form.scope === 'customer' && !form.customer_id) { toast('اختار العميل', 'error'); return false }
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
      scope: item.scope, customer_id: item.customer_id,
      starts_at: localInput(new Date(item.starts_at)),
      ends_at: localInput(new Date(item.ends_at)),
    })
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
          {r.type === 'percentage' ? `${Number(r.value)}%` : `${Number(r.value)} ج.م`}
          {r.max_discount ? ` — بحد أقصى ${Number(r.max_discount)} ج.م` : ''}
        </div>
      </div>
    )},
    { key: 'scope', label: 'لمين', render: (r: any) => r.scope === 'all'
      ? <span className="inline-flex items-center gap-1 text-emerald-600 text-xs font-medium"><Users size={13}/> كل العملاء</span>
      : <span className="inline-flex items-center gap-1 text-blue-600 text-xs font-medium">
          <User size={13}/> {r.customer?.name ?? '—'}
          {r.customer?.customer_code && <span className="text-slate-400">({r.customer.customer_code})</span>}
        </span>
    },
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

      <div className="grid grid-cols-2 gap-3">
        <div>
          <label className="block text-sm font-medium mb-1">نوع الخصم</label>
          <select value={form.type} onChange={e => setForm({ ...form, type: e.target.value as any })}
            className="w-full border rounded-xl px-3 py-2 text-sm">
            <option value="percentage">نسبة %</option>
            <option value="fixed">مبلغ ثابت</option>
          </select>
        </div>
        <div>
          <label className="block text-sm font-medium mb-1">
            {form.type === 'percentage' ? 'النسبة (%)' : 'المبلغ (ج.م)'}
          </label>
          <input type="number" min={1} value={form.value}
            onChange={e => setForm({ ...form, value: Number(e.target.value) })}
            className="w-full border rounded-xl px-3 py-2 text-sm" />
        </div>
      </div>

      {form.type === 'percentage' && (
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
          onChange={e => setForm({ ...form, scope: e.target.value as any, customer_id: null })}
          className="w-full border rounded-xl px-3 py-2 text-sm">
          <option value="all">كل العملاء</option>
          <option value="customer">عميل واحد بعينه</option>
        </select>
      </div>

      {form.scope === 'customer' && (
        <div>
          <label className="block text-sm font-medium mb-1">العميل</label>
          <select value={form.customer_id ?? ''}
            onChange={e => setForm({ ...form, customer_id: e.target.value || null })}
            className="w-full border rounded-xl px-3 py-2 text-sm">
            <option value="">— اختار عميل —</option>
            {customers.map(c => (
              <option key={c.id} value={c.id}>
                {c.name} — {c.phone}{c.customer_code ? ` (${c.customer_code})` : ''}
              </option>
            ))}
          </select>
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
          <button onClick={() => { setForm(emptyForm()); setShowAdd(true) }}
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
