import { useId, type ReactNode } from 'react'

interface FieldProps {
  label: string
  value: string
  onChange(value: string): void
  unit?: string
  placeholder?: string
  /** A plain line under the field, such as what is available. */
  hint?: ReactNode
  inputMode?: 'decimal' | 'text'
  big?: boolean
}

/** A figure typed onto a hairline. Numbers are set in the monospace. */
export function Field({ label, value, onChange, unit, placeholder = '0', hint, inputMode = 'decimal', big = false }: FieldProps) {
  const id = useId()
  return (
    <div>
      <label htmlFor={id} className="label block">
        {label}
      </label>
      <div className="mt-1 flex items-baseline gap-3 border-b border-line-2 transition-[border-color,box-shadow] duration-100 focus-within:border-bone focus-within:shadow-[0_1px_0_0_var(--color-bone)]">
        <input
          id={id}
          className={`num w-full min-w-0 bg-transparent py-2 text-bone outline-none placeholder:text-bone-3 ${big ? 'text-[clamp(1.75rem,3vw,2.5rem)] leading-tight' : 'text-xl'}`}
          value={value}
          onChange={(e) => onChange(inputMode === 'decimal' ? e.target.value.replace(/[^\d.]/g, '') : e.target.value.trim())}
          placeholder={placeholder}
          inputMode={inputMode}
          autoComplete="off"
          spellCheck={false}
        />
        {unit && <span className="label shrink-0">{unit}</span>}
      </div>
      {hint && <p className="mt-2 text-sm text-bone-2">{hint}</p>}
    </div>
  )
}
