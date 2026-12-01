import { keeper, type MarketSummary, type PhoenixStatus, type PriceStatus } from './client'

const USAGE = `commands, all against the running keeper:
  status
  price                               show the local SOL and USDC prices
  price set <usd>                     pin SOL at a price
  price shock <percent>               move SOL by a percentage and pin it there
  price live                          follow mainnet again
  faucet <wallet> [sol] [usdc]        defaults: 2 SOL, 1000 USDC
  markets                             list prediction markets
  markets seed                        create and seed three markets
  markets resolve <market> <yes|no>   name the outcome once trading has ended
  phoenix                             the local Phoenix exchange: SOL price, quotes, accounts
  phoenix price set <usd>             pin SOL at Phoenix: oracle, spline and the maker's orders
  phoenix price shock <percent>       move it by a percentage and pin it there
  phoenix price mirror                follow the local SOL price again
  phoenix premium <percent>           publish the perp price this far above spot
  phoenix quotes <spread> <lots>      the maker's orders: dollars from the price, hundredths of a SOL
  phoenix activate <vault>            activate the vault's account, signed by the stand-in for Phoenix's key
  phoenix liquidate <vault>           liquidate the vault's SOL position if Phoenix allows it
  phoenix funding <vault>             touch the account so that Phoenix settles its funding
  phoenix sync <vault>                call phoenix_sync`

function showPrice(price: PriceStatus) {
  console.log(`SOL $${price.sol.toFixed(4)}  USDC $${price.usdc.toFixed(4)}  (${price.mode})`)
}

function showPhoenix(status: PhoenixStatus) {
  console.log(`SOL at Phoenix $${status.sol.toFixed(3)} (${status.mode}), perp ${status.premium}% above spot`)
  console.log(`maker quotes ${status.lots / 100} SOL at ${status.spread} either side, more further out`)
}

function showMarkets(markets: MarketSummary[]) {
  if (markets.length === 0) console.log('no markets; create some with: markets seed')
  for (const m of markets) {
    const state = m.resolved ? `resolved ${m.winner}` : `yes ${(m.yesPrice * 100).toFixed(1)}%  ends ${new Date(m.end * 1000).toISOString()}`
    console.log(`${m.address}  ${m.name}  ${state}`)
  }
}

async function main() {
  const [command, ...args] = process.argv.slice(2)
  switch (command) {
    case 'status':
      return console.log(await keeper('GET', '/status'))
    case 'price': {
      const [action, value] = args
      if (!action) return showPrice((await keeper<{ price: PriceStatus }>('GET', '/status')).price)
      if (action === 'live') return showPrice(await keeper('POST', '/price', { live: true }))
      if (action === 'set' || action === 'shock') return showPrice(await keeper('POST', '/price', { [action]: Number(value) }))
      break
    }
    case 'faucet': {
      const [wallet, sol, usdc] = args
      if (!wallet) break
      return console.log(await keeper('POST', '/faucet', { wallet, sol: sol ? Number(sol) : undefined, usdc: usdc ? Number(usdc) : undefined }))
    }
    case 'markets': {
      const [action, market, winner] = args
      if (!action) return showMarkets(await keeper('GET', '/markets'))
      if (action === 'seed') return showMarkets(await keeper('POST', '/markets', {}))
      if (action === 'resolve' && market) return showMarkets([await keeper('POST', '/markets/resolve', { market, winner })])
      break
    }
    case 'phoenix': {
      const [action, first, second] = args
      if (!action) return console.log(await keeper('GET', '/phoenix'))
      if (action === 'price' && first === 'mirror') return showPhoenix(await keeper('POST', '/phoenix/price', { mirror: true }))
      if (action === 'price' && (first === 'set' || first === 'shock')) return showPhoenix(await keeper('POST', '/phoenix/price', { [first]: Number(second) }))
      if (action === 'premium' && first) return showPhoenix(await keeper('POST', '/phoenix/price', { premium: Number(first) }))
      if (action === 'quotes' && second) return showPhoenix(await keeper('POST', '/phoenix/quotes', { spread: Number(first), lots: Number(second) }))
      if (['activate', 'liquidate', 'funding', 'sync'].includes(action) && first) return console.log(await keeper('POST', `/phoenix/${action}`, { vault: first }))
      break
    }
  }
  console.log(USAGE)
}

main().catch((e) => {
  console.error((e as Error).message)
  process.exit(1)
})
