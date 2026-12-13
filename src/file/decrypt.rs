use std::path::Path;

use zeroize::Zeroizing;

use super::{open_input, publish, read_passphrase, temporary_output};
use crate::Error;
use crate::crypto::{dek, kek, stream};
use crate::format::Header;

pub fn decrypt_file(
    input: &Path,
    output: &Path,
    passphrase: impl FnOnce() -> Result<Zeroizing<String>, Error>,
) -> Result<(), Error> {
    let mut input = open_input(input, output)?;
    let header = Header::read(&mut input)?;
    let metadata = &header.metadata;
    let passphrase = read_passphrase(passphrase)?;
    let kek = kek::derive(passphrase.as_bytes(), &metadata.salt, metadata.parameters)?;
    drop(passphrase);
    let dek = dek::unwrap(
        &kek,
        &header.wrapped_key,
        &metadata.wrap_nonce,
        &metadata.encode(),
    )?;
    drop(kek);

    let mut temporary = temporary_output(output)?;
    stream::decrypt(
        &mut input,
        &mut temporary,
        dek,
        &metadata.stream_nonce,
        &header.encode(),
    )?;
    publish(temporary, output)
}
