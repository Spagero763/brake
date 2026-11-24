const POWERS = [
  { power: 'Open and close perps', owner: true, second: true },
  { power: 'Cancel a request that was never filled', owner: true, second: true },
  { power: 'Trade prediction markets', owner: true, second: false },
  { power: 'Withdraw', owner: true, second: false },
  { power: 'Change a rule', owner: true, second: false },
  { power: 'Name another key', owner: true, second: false },
]

function Answer({ yes }: { yes: boolean }) {
  return <span className={`label ${yes ? '!text-bone' : '!text-bone-3'}`}>{yes ? 'Yes' : 'Never'}</span>
}

export function SecondKey() {
  return (
    <section className="page" aria-labelledby="second-key">
      <div className="cols rule gap-y-10 py-[clamp(3rem,7vw,6.5rem)]">
        <div className="col-span-12 lg:col-span-5">
          <span className="label">Optional</span>
          <h2 id="second-key" className="display mt-4 text-[clamp(1.875rem,3.3vw,3.25rem)] !leading-[0.98] tracking-[-0.035em]">
            A second key that can trade and do nothing else.
          </h2>
          <p className="mt-5 max-w-[26rem] leading-relaxed text-bone-2">
            Hand it to a bot or a phone. It trades perps inside the same three rules. It cannot move money out and it cannot touch the rules, so in any seven
            days a lost key can cost at most the limit.
          </p>
        </div>
        <table className="col-span-12 w-full self-start text-left lg:col-span-6 lg:col-start-7 lg:mt-9">
          <thead>
            <tr>
              <th className="label pb-3 font-normal">What a key may do</th>
              <th className="label w-20 pb-3 text-right font-normal sm:w-28">Yours</th>
              <th className="label w-20 pb-3 text-right font-normal sm:w-28">Second</th>
            </tr>
          </thead>
          <tbody>
            {POWERS.map((row) => (
              <tr key={row.power} className="rule">
                <td className={`py-3.5 pr-4 text-[0.9375rem] ${row.second ? '' : 'text-bone-2'}`}>{row.power}</td>
                <td className="py-3.5 text-right">
                  <Answer yes={row.owner} />
                </td>
                <td className="py-3.5 text-right">
                  <Answer yes={row.second} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  )
}
