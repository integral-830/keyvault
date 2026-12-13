use aes_gcm::{
    Aes256Gcm,
    aead::{AeadInOut, KeyInit, inout::InOutBuf},
};
use zeroize::Zeroizing;

use super::{KEY_LEN, SecretKey, TAG_LEN};
use crate::Error;

pub(crate) const WRAP_NONCE_LEN: usize = 12;
pub(crate) const WRAPPED_KEY_LEN: usize = KEY_LEN + TAG_LEN;

pub(crate) fn generate() -> Result<SecretKey, Error> {
    let mut dek = Zeroizing::new([0; KEY_LEN]);
    getrandom::fill(&mut dek[..])?;
    Ok(dek)
}

pub(crate) fn wrap(
    kek: &SecretKey,
    dek: &SecretKey,
    nonce: &[u8; WRAP_NONCE_LEN],
    aad: &[u8],
) -> Result<[u8; WRAPPED_KEY_LEN], Error> {
    let mut wrapped = [0; WRAPPED_KEY_LEN];
    let (ciphertext, tag) = wrapped.split_at_mut(KEY_LEN);
    let buffer = InOutBuf::new(&dek[..], ciphertext).map_err(|_| Error::Encryption)?;
    let auth_tag = Aes256Gcm::new((&**kek).into())
        .encrypt_inout_detached(nonce.into(), aad, buffer)
        .map_err(|_| Error::Encryption)?;
    tag.copy_from_slice(&auth_tag);
    Ok(wrapped)
}

pub(crate) fn unwrap(
    kek: &SecretKey,
    wrapped: &[u8; WRAPPED_KEY_LEN],
    nonce: &[u8; WRAP_NONCE_LEN],
    aad: &[u8],
) -> Result<SecretKey, Error> {
    let (ciphertext, tag) = wrapped.split_at(KEY_LEN);
    let mut dek = Zeroizing::new([0; KEY_LEN]);
    let buffer = InOutBuf::new(ciphertext, &mut dek[..]).map_err(|_| Error::Authentication)?;
    let tag: &[u8; TAG_LEN] = tag.try_into().map_err(|_| Error::Authentication)?;
    Aes256Gcm::new((&**kek).into())
        .decrypt_inout_detached(nonce.into(), aad, buffer, tag.into())
        .map_err(|_| Error::Authentication)?;
    Ok(dek)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn generates_distinct_keys() {
        let first = generate().unwrap();
        let second = generate().unwrap();
        assert!(first[..] != second[..]);
    }

    #[test]
    fn wrapping_round_trip_authenticates_metadata() {
        let kek = generate().unwrap();
        let dek = generate().unwrap();
        let nonce = [0; WRAP_NONCE_LEN];
        let wrapped = wrap(&kek, &dek, &nonce, b"header").unwrap();
        let recovered = unwrap(&kek, &wrapped, &nonce, b"header").unwrap();
        assert!(dek[..] == recovered[..]);
        assert!(matches!(
            unwrap(&kek, &wrapped, &nonce, b"changed header"),
            Err(Error::Authentication)
        ));
    }

    #[test]
    fn aes_cipher_supports_zeroize_on_drop() {
        fn assert_zeroize_on_drop<T: zeroize::ZeroizeOnDrop>() {}
        assert_zeroize_on_drop::<Aes256Gcm>();
    }
}
