interface Option<T extends string> {
  value: T
  label: string
}

interface SegmentedProps<T extends string> {
  label: string
  /** Null while nothing is chosen yet. */
  value: T | null
  options: Option<T>[]
  onChange(value: T): void
  wide?: boolean
}

/** A choice between a few named things, shown as one ruled strip. */
export function Segmented<T extends string>({ label, value, options, onChange, wide = false }: SegmentedProps<T>) {
  return (
    <div role="radiogroup" aria-label={label} className={`inline-flex border border-line-2 ${wide ? 'w-full' : ''}`}>
      {options.map((option) => {
        const chosen = option.value === value
        return (
          <button
            key={option.value}
            type="button"
            role="radio"
            aria-checked={chosen}
            onClick={() => onChange(option.value)}
            className={`h-11 px-4 text-sm font-medium transition-colors duration-100 ${wide ? 'flex-1' : ''} ${chosen ? 'bg-bone text-ground' : 'text-bone-2 hover:text-bone'}`}
          >
            {option.label}
          </button>
        )
      })}
    </div>
  )
}
