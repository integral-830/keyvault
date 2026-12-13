use argon2::{Algorithm, Argon2, Block, Params, Version};
use zeroize::Zeroizing;

use super::{KEY_LEN, SecretKey};
use crate::Error;

pub(crate) const SALT_LEN: usize = 16;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct Parameters {
    pub(crate) memory_kib: u32,
    pub(crate) passes: u32,
    pub(crate) lanes: u32,
}

impl Parameters {
    pub(crate) const DEFAULT: Self = Self {
        memory_kib: 65_536,
        passes: 3,
        lanes: 4,
    };

    pub(crate) fn checked(self) -> Result<Params, Error> {
        if !(65_536..=131_072).contains(&self.memory_kib)
            || !(3..=6).contains(&self.passes)
            || !(1..=4).contains(&self.lanes)
        {
            return Err(Error::KdfParameters);
        }

        Params::new(self.memory_kib, self.passes, self.lanes, Some(KEY_LEN))
            .map_err(Error::KeyDerivation)
    }
}

pub(crate) fn derive(
    passphrase: &[u8],
    salt: &[u8; SALT_LEN],
    parameters: Parameters,
) -> Result<SecretKey, Error> {
    let params = parameters.checked()?;
    let block_count = params.block_count();
    let mut memory = Zeroizing::new(Vec::new());
    memory
        .try_reserve_exact(block_count)
        .map_err(Error::KdfMemory)?;
    memory.resize(block_count, Block::new());
    let mut key = Zeroizing::new([0; KEY_LEN]);
    Argon2::new(Algorithm::Argon2id, Version::V0x13, params)
        .hash_password_into_with_memory(passphrase, salt, &mut key[..], memory.as_mut_slice())
        .map_err(Error::KeyDerivation)?;
    Ok(key)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn derivation_is_consistent_and_salt_sensitive() {
        let password = b"test passphrase";
        let salt = [1; SALT_LEN];
        let first = derive(password, &salt, Parameters::DEFAULT).unwrap();
        let second = derive(password, &salt, Parameters::DEFAULT).unwrap();
        let other_salt = derive(password, &[2; SALT_LEN], Parameters::DEFAULT).unwrap();
        assert!(first[..] == second[..]);
        assert!(first[..] != other_salt[..]);
    }
}
