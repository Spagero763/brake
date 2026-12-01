const EXPLORER = 'https://solscan.io'

/** Where an address or a transaction can be looked up by anyone. */
export const accountUrl = (address: string): string => `${EXPLORER}/account/${address}`

export const transactionUrl = (signature: string): string => `${EXPLORER}/tx/${signature}`
