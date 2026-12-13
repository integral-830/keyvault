pub(crate) mod dek;
pub(crate) mod kek;
pub(crate) mod stream;

use zeroize::Zeroizing;

pub(crate) const KEY_LEN: usize = 32;
pub(crate) const TAG_LEN: usize = 16;
pub(crate) type SecretKey = Zeroizing<[u8; KEY_LEN]>;
