'use client'

import { useEffect, useMemo, useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { X, PackageOpen } from 'lucide-react'
import toast from 'react-hot-toast'
import {
  countFromName,
  parseAddSingleUnitInput,
  previewSingleUnit,
  suggestSingleName,
} from '@/lib/inventory/add-single-unit'

/**
 * MOK-260: "Add Single-Unit Row". Turns a box-counted inventory row into a pack pair: the row
 * becomes the pack row and a new single row holds the stock in pieces. The preview uses the
 * same math as the add_single_unit_row database function.
 */

interface InventoryItem {
  id: string
  item_name: string
  current_stock: number
  unit_type: string
  unit_cost: number
  pack_size?: number
  package_cost?: number | null
  minimum_threshold: number
  reorder_point: number
}

interface AddSingleUnitModalProps {
  item: InventoryItem | null
  isOpen: boolean
  onClose: () => void
}

const money = (n: number, digits = 2) =>
  `$${n.toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits })}`
const qty = (n: number) => n.toLocaleString('en-US', { maximumFractionDigits: 4 })

export default function AddSingleUnitModal({ item, isOpen, onClose }: AddSingleUnitModalProps) {
  const isPackRow = Number(item?.pack_size) > 1
  const [piecesPerBox, setPiecesPerBox] = useState('')
  const [singleName, setSingleName] = useState('')
  const [minimum, setMinimum] = useState('')
  const [reorder, setReorder] = useState('')
  const [levelsTouched, setLevelsTouched] = useState(false)
  const [sizeFromName, setSizeFromName] = useState(false)
  const queryClient = useQueryClient()

  useEffect(() => {
    if (item && isOpen) {
      // A pack row keeps its own size; otherwise start from the count in the name, if any.
      const fromName = isPackRow ? null : countFromName(item.item_name)
      setPiecesPerBox(isPackRow ? String(item.pack_size) : fromName ? String(fromName) : '')
      setSizeFromName(fromName != null)
      setSingleName(suggestSingleName(item.item_name))
      setLevelsTouched(false)
    }
  }, [item, isOpen, isPackRow])

  const size = Number(piecesPerBox)
  const sizeValid = Number.isFinite(size) && size > 1
  const preview = useMemo(
    () => (item && sizeValid ? previewSingleUnit(item, size) : null),
    [item, size, sizeValid]
  )

  // Pre-fill the low-stock levels from the box levels until the operator edits them.
  useEffect(() => {
    if (!levelsTouched) {
      setMinimum(preview ? String(preview.defaultMinimum) : '')
      setReorder(preview ? String(preview.defaultReorder) : '')
    }
  }, [preview, levelsTouched])

  const parsed = parseAddSingleUnitInput({
    pack_size: isPackRow ? null : piecesPerBox,
    single_name: singleName,
    minimum_threshold: minimum,
    reorder_point: reorder,
  })
  // A pack_size 1 row has no pack size to fall back on, so pieces per box is required here.
  const inputError =
    !isPackRow && !sizeValid
      ? 'Pieces per box must be more than 1.'
      : 'error' in parsed
        ? parsed.error
        : null

  const mutation = useMutation({
    mutationFn: async () => {
      if (!item || 'error' in parsed) throw new Error(inputError || 'Check the values entered')
      const response = await fetch(`/api/admin/inventory/${item.id}/add-single-unit`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(parsed),
      })
      const result = await response.json()
      if (!response.ok) throw new Error(result?.error || 'Failed to add the single-unit row')
      return result as { single_stock: number; pack_size: number }
    },
    onSuccess: (result) => {
      toast.success(
        `Added "${singleName.trim()}" with ${qty(result.single_stock)} ${item?.unit_type ?? 'each'}; ` +
          `this row is now a pack of ${qty(result.pack_size)}`
      )
      queryClient.invalidateQueries({ queryKey: ['admin-inventory'] })
      queryClient.invalidateQueries({ queryKey: ['admin-stock-alerts'] })
      onClose()
    },
    onError: (error: Error) => toast.error(error.message || 'Failed to add the single-unit row'),
  })

  if (!isOpen || !item) return null

  const unit = item.unit_type || 'each'
  const levelHint = (value: string) => {
    const n = Number(value)
    return sizeValid && value !== '' && Number.isFinite(n) ? `(${qty(n / size)} boxes)` : ''
  }

  return (
    <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50 p-4">
      <div className="bg-white rounded-lg max-w-lg w-full max-h-[90vh] overflow-y-auto">
        <div className="border-b px-6 py-4 flex items-center justify-between">
          <div>
            <h2 className="text-xl font-semibold text-gray-900">Add Single-Unit Row</h2>
            <p className="text-sm text-gray-500">{item.item_name}</p>
          </div>
          <button onClick={onClose} className="p-2 hover:bg-gray-100 rounded-full transition-colors" aria-label="Close">
            <X className="w-5 h-5" />
          </button>
        </div>

        <form
          onSubmit={(e) => {
            e.preventDefault()
            if (inputError) {
              toast.error(inputError)
              return
            }
            mutation.mutate()
          }}
          className="p-6 space-y-5"
        >
          <p className="text-sm text-gray-600">
            Use this when the item is bought by the box but used one piece at a time. This row becomes the
            box (pack) row, and a new single-unit row holds the stock in pieces, so a recipe line of
            &quot;1 {unit}&quot; takes one piece instead of a whole box.
          </p>

          <div>
            <label htmlFor="asu-pieces" className="block text-sm font-medium text-gray-700 mb-1">
              Pieces per box <span className="text-red-500">*</span>
            </label>
            <input
              id="asu-pieces"
              type="number"
              min="2"
              step="any"
              value={piecesPerBox}
              onChange={(e) => { setSizeFromName(false); setPiecesPerBox(e.target.value) }}
              disabled={isPackRow}
              placeholder="e.g. 2000"
              className="w-full px-3 py-2 border border-gray-300 rounded-md focus:outline-none focus:ring-2 focus:ring-primary-500 disabled:bg-gray-100"
            />
            {isPackRow && <p className="text-xs text-gray-500 mt-1">This row is already a pack of {item.pack_size}.</p>}
            {sizeFromName && (
              <p className="text-xs text-gray-500 mt-1">Taken from the item name. Check it matches the box.</p>
            )}
          </div>

          <div>
            <label htmlFor="asu-name" className="block text-sm font-medium text-gray-700 mb-1">
              Single-unit name <span className="text-red-500">*</span>
            </label>
            <input
              id="asu-name"
              type="text"
              value={singleName}
              onChange={(e) => setSingleName(e.target.value)}
              className="w-full px-3 py-2 border border-gray-300 rounded-md focus:outline-none focus:ring-2 focus:ring-primary-500"
            />
          </div>

          <div>
            <p className="block text-sm font-medium text-gray-700 mb-1">Low-stock levels for the single row (in pieces)</p>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label htmlFor="asu-min" className="block text-xs text-gray-600 mb-1">Minimum</label>
                <input
                  id="asu-min"
                  type="number"
                  min="0"
                  step="1"
                  value={minimum}
                  onChange={(e) => { setLevelsTouched(true); setMinimum(e.target.value) }}
                  className="w-full px-3 py-2 border border-gray-300 rounded-md focus:outline-none focus:ring-2 focus:ring-primary-500"
                />
                <p className="text-xs text-gray-500 mt-1">{levelHint(minimum)}</p>
              </div>
              <div>
                <label htmlFor="asu-reorder" className="block text-xs text-gray-600 mb-1">Reorder</label>
                <input
                  id="asu-reorder"
                  type="number"
                  min="0"
                  step="1"
                  value={reorder}
                  onChange={(e) => { setLevelsTouched(true); setReorder(e.target.value) }}
                  className="w-full px-3 py-2 border border-gray-300 rounded-md focus:outline-none focus:ring-2 focus:ring-primary-500"
                />
                <p className="text-xs text-gray-500 mt-1">{levelHint(reorder)}</p>
              </div>
            </div>
          </div>

          <div className="rounded-lg bg-gray-50 p-4 text-sm">
            <div className="flex items-center gap-2 mb-2 font-medium text-gray-900">
              <PackageOpen className="w-4 h-4 text-primary-600" /> Preview
            </div>
            {preview ? (
              <ul className="space-y-1 text-gray-700">
                <li>
                  <span className="font-medium">Box row:</span> {item.item_name} · pack of {qty(preview.packSize)} ·{' '}
                  {money(preview.boxPrice)} /pack · stock 0
                </li>
                <li>
                  <span className="font-medium">Single row:</span> {singleName.trim() || '…'} ·{' '}
                  {money(preview.pieceCost, 4)} {unit} · stock {qty(preview.singleStock)}
                </li>
                <li>
                  <span className="font-medium">Stock moved:</span> {qty(preview.boxesMoved)} boxes →{' '}
                  {qty(preview.singleStock)} pieces
                </li>
                <li>
                  <span className="font-medium">Value:</span> {money(preview.valueBefore)} before →{' '}
                  {money(preview.valueAfter)} after
                </li>
              </ul>
            ) : (
              <p className="text-gray-500">Enter the pieces per box to see the result.</p>
            )}
          </div>

          {inputError && piecesPerBox !== '' && <p className="text-sm text-red-600">{inputError}</p>}

          <div className="flex justify-end gap-3 pt-2">
            <button type="button" onClick={onClose} className="px-4 py-2 border border-gray-300 rounded-md text-gray-700 hover:bg-gray-50">
              Cancel
            </button>
            <button
              type="submit"
              disabled={Boolean(inputError) || mutation.isPending}
              className="px-4 py-2 rounded-md bg-primary-600 text-white hover:bg-primary-700 disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {mutation.isPending ? 'Adding…' : 'Add Single-Unit Row'}
            </button>
          </div>
        </form>
      </div>
    </div>
  )
}
