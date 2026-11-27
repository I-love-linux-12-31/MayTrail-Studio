import type { Variant } from '@shared/model'
import { updateVariant } from './repository'

/** Проверяется в той же транзакции, которая записывает правку и историю. */
export function confirmVariantEdit(variants: Variant[], confirmedId: unknown): void {
  if (variants.some(v => v.status === 'archived')) throw new Error('Правка затрагивает архивный вариант')
  const approved = variants.find(v => v.status === 'approved')
  if (approved?.id !== confirmedId) throw new Error('Проверьте статус утверждённого варианта и подтвердите перевод в черновик')
  if (approved) updateVariant(approved.id, { status: 'draft' })
}
