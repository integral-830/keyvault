use std::path::Path;

use zeroize::Zeroizing;

use super::{Progress, open_input, publish, read_passphrase, temporary_output};
use crate::Error;
use crate::crypto::{dek, kek, stream};
use crate::format::Header;

pub fn decrypt_file(
    input: &Path,
    output: &Path,
    passphrase: impl FnOnce() -> Result<Zeroizing<String>, Error>,
) -> Result<(), Error> {
    decrypt_file_with_progress(input, output, passphrase, |_| {})
}

pub fn decrypt_file_with_progress(
    input: &Path,
    output: &Path,
    passphrase: impl FnOnce() -> Result<Zeroizing<String>, Error>,
    mut progress: impl FnMut(Progress),
) -> Result<(), Error> {
    let mut input = open_input(input, output)?;
    let header = Header::read(&mut input)?;
    progress(Progress::HeaderValidated);
    let metadata = &header.metadata;
    let passphrase = read_passphrase(passphrase)?;
    progress(Progress::DerivingKek);
    let kek = kek::derive(passphrase.as_bytes(), &metadata.salt, metadata.parameters)?;
    drop(passphrase);
    progress(Progress::KekDerived);
    let dek = dek::unwrap(
        &kek,
        &header.wrapped_key,
        &metadata.wrap_nonce,
        &metadata.encode(),
    )?;
    drop(kek);
    progress(Progress::DekUnwrapped);

    let mut temporary = temporary_output(output)?;
    stream::decrypt(
        &mut input,
        &mut temporary,
        dek,
        &metadata.stream_nonce,
        &header.encode(),
        &mut progress,
    )?;
    publish(temporary, output)
}
