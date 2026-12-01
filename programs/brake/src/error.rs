use anchor_lang::prelude::*;

#[error_code]
pub enum BrakeError {
    #[msg("only the owner or the trader may do this")]
    NotAuthorised,
    #[msg("rules are invalid")]
    InvalidRules,
    #[msg("amount is zero")]
    ZeroAmount,
    #[msg("this would put more at risk than the weekly limit allows")]
    OverLimit,
    #[msg("leverage is above the cap")]
    OverLeverage,
    #[msg("the account is locked; closing is still allowed")]
    Locked,
    #[msg("a request is still waiting to be executed")]
    RequestPending,
    #[msg("there is no request to cancel")]
    NothingPending,
    #[msg("no free position slot")]
    NoFreeSlot,
    #[msg("no open position at this address")]
    NoPosition,
    #[msg("account does not match the vault")]
    WrongAccount,
    #[msg("positions of every open slot must be passed in order")]
    MissingPositions,
    #[msg("not a position account of this vault")]
    InvalidPosition,
    #[msg("not the price account of this market")]
    InvalidOracle,
    #[msg("the price is too old to value the position")]
    StaleOracle,
    #[msg("the price bound is too close to the market for the request to fill")]
    SlippageTooTight,
    #[msg("the authority must keep enough to pay rent for its positions")]
    RentFloat,
    #[msg("side must be long or short")]
    InvalidSide,
    #[msg("a lock can only be extended")]
    LockShortened,
    #[msg("arithmetic overflow")]
    Overflow,
    #[msg("the token must have six decimals")]
    InvalidMint,
    #[msg("the vault has no Phoenix account")]
    NoPhoenixAccount,
    #[msg("not a Phoenix account only this vault's authority can trade and withdraw from")]
    InvalidPhoenixAccount,
    #[msg("the Phoenix account can only be registered again once it is empty")]
    PhoenixInUse,
    #[msg("Phoenix has not activated the account, and only Phoenix can")]
    PhoenixFrozen,
    #[msg("the Phoenix account cannot be read; reducing and withdrawing are still allowed")]
    PhoenixUnreadable,
    #[msg("winnings in the Phoenix account must come back to the vault before more is put at risk")]
    PhoenixExcess,
    #[msg("Phoenix did not pay the withdrawal at once; ask for less or ask again later")]
    WithdrawQueued,
    #[msg("a reduce-only order may only shrink positions")]
    NotReducing,
    #[msg("a share is at most 10000 and needs a second key")]
    InvalidShare,
    #[msg("a share cannot be started while the vault has anything at risk, nor lowered, nor a key with a share replaced, while it has anything in Phoenix")]
    ShareLocked,
    #[msg("the second key must be paid its accrued share first")]
    ShareOwed,
    #[msg("this would take the vault below what it owes the second key")]
    ShareReserved,
    #[msg("the Phoenix account lost more than the vault had in it, or was written off; bring everything in it home before more is put at risk there")]
    PhoenixOverdrawn,
}
