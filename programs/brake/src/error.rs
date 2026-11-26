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
}
