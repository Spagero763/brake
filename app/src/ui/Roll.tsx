const DIGITS = ['0', '1', '2', '3', '4', '5', '6', '7', '8', '9']

function Digit({ digit }: { digit: number }) {
  return (
    <span className="roll-digit">
      <span className="roll-strip" style={{ transform: `translateY(${-digit * 10}%)` }}>
        {DIGITS.map((d) => (
          <span key={d}>{d}</span>
        ))}
      </span>
    </span>
  )
}

/** A figure whose digits roll to their new value one column at a time. Set it in the monospace. */
export function Roll({ value, className = '' }: { value: string; className?: string }) {
  const chars = [...value]
  return (
    <span className={`roll ${className}`}>
      <span className="sr-only">{value}</span>
      <span className="inline-flex" aria-hidden>
        {chars.map((char, i) => {
          // columns are counted from the right so a digit keeps its place when the figure grows
          const place = chars.length - i
          return /\d/.test(char) ? <Digit key={place} digit={Number(char)} /> : <span key={`${place}${char}`}>{char}</span>
        })}
      </span>
    </span>
  )
}
