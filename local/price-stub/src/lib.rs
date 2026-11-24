use solana_account_info::AccountInfo;
use solana_program_entrypoint::{entrypoint, ProgramResult};
use solana_program_error::ProgramError;
use solana_pubkey::Pubkey;

const PRICE: usize = 168;
const PUBLISH_TIME: usize = 177;

entrypoint!(process);

// Local chains only. Loaded at the oracle program address, so it owns the
// cloned price accounts and can overwrite the two fields the venue reads.
// Data is the price followed by the publish time, eight bytes each.
pub fn process(program: &Pubkey, accounts: &[AccountInfo], data: &[u8]) -> ProgramResult {
    let feed = accounts.first().ok_or(ProgramError::NotEnoughAccountKeys)?;
    if feed.owner != program || data.len() != 16 {
        return Err(ProgramError::InvalidArgument);
    }
    let mut bytes = feed.try_borrow_mut_data()?;
    if bytes.len() < PUBLISH_TIME + 8 {
        return Err(ProgramError::AccountDataTooSmall);
    }
    bytes[PRICE..PRICE + 8].copy_from_slice(&data[..8]);
    bytes[PUBLISH_TIME..PUBLISH_TIME + 8].copy_from_slice(&data[8..]);
    Ok(())
}
