const LIMITS = [
  {
    title: 'Another wallet goes around it.',
    body: 'Brake binds an account, not a person. Nothing stops you from trading with a different wallet.',
  },
  {
    title: 'It binds only the money placed inside.',
    body: 'Whatever you hold elsewhere is outside the rules and outside the count.',
  },
  {
    title: 'The local demo is not Jupiter.',
    body: 'It runs a copy of the Jupiter Perps program with its keeper key substituted, and prices written by hand.',
  },
  {
    title: 'Nothing is audited.',
    body: 'Nobody outside has reviewed the program. Do not put in money you need.',
  },
]

export function Cannot() {
  return (
    <section className="page" aria-labelledby="cannot">
      <div className="cols rule gap-y-10 py-[clamp(3rem,7vw,6.5rem)]">
        <h2 id="cannot" className="display col-span-12 text-[clamp(1.875rem,3.3vw,3.25rem)] !leading-[0.98] tracking-[-0.035em] lg:col-span-5">
          What it cannot do
        </h2>
        <ol className="col-span-12 lg:col-span-6 lg:col-start-7">
          {LIMITS.map((limit, i) => (
            <li key={limit.title} className={`grid grid-cols-[2.5rem_1fr] gap-y-1.5 py-5 ${i === 0 ? '' : 'rule'}`}>
              <span className="num pt-1 text-xs text-bone-3">{String(i + 1).padStart(2, '0')}</span>
              <h3 className="text-[1.0625rem] font-medium leading-snug">{limit.title}</h3>
              <p className="col-start-2 max-w-[32rem] leading-relaxed text-bone-2">{limit.body}</p>
            </li>
          ))}
        </ol>
      </div>
    </section>
  )
}
