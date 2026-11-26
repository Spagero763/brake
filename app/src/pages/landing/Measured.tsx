const SOURCE = 'Measured from 490 Jupiter Perps wallets'
const MEDIANS = 'Medians of 480 Jupiter Perps wallets, taken separately'

export function Measured() {
  return (
    <section className="page" aria-labelledby="measured">
      <div className="rule flex items-baseline justify-between py-5">
        <h2 id="measured" className="label">
          Why a limit
        </h2>
      </div>
      <div className="cols gap-y-16 pb-[clamp(3rem,7vw,6.5rem)] pt-[clamp(2rem,5vw,4rem)]">
        <figure className="col-span-12 lg:col-span-6">
          <div className="flex flex-wrap items-end gap-x-[clamp(1.5rem,4vw,4rem)] gap-y-6">
            <div>
              <div className="num text-[clamp(3.5rem,9vw,8.5rem)] leading-[0.85] tracking-[-0.06em]">$543</div>
              <div className="label mt-4">Median fees paid</div>
            </div>
            <div>
              <div className="num text-[clamp(3.5rem,9vw,8.5rem)] leading-[0.85] tracking-[-0.06em]">$472</div>
              <div className="label mt-4">Median loss</div>
            </div>
          </div>
          <figcaption className="mt-8 max-w-[30rem]">
            <p className="text-[clamp(1.0625rem,1.4vw,1.25rem)] leading-snug">Median fees paid: $543. Median result: a loss of $472. Over 180 days.</p>
            <p className="label mt-3">{MEDIANS}</p>
          </figcaption>
        </figure>
        <figure className="col-span-12 lg:col-span-5 lg:col-start-8">
          <div className="display text-[clamp(3.5rem,9vw,8.5rem)] leading-[0.85]">Half</div>
          <div className="label mt-4">Back in within the hour</div>
          <figcaption className="mt-8 max-w-[30rem]">
            <p className="text-[clamp(1.0625rem,1.4vw,1.25rem)] leading-snug">
              Half of all liquidations are followed by a new position from the same wallet within the hour.
            </p>
            <p className="label mt-3">{SOURCE}</p>
          </figcaption>
        </figure>
      </div>
    </section>
  )
}
