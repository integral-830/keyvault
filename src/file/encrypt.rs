use std::io::Write;
use std::path::Path;

use zeroize::Zeroizing;

use super::{Progress, open_input, publish, read_passphrase, temporary_output};
use crate::Error;
use crate::crypto::{dek, kek, stream};
use crate::format::{Header, Metadata};

pub fn encrypt_file(
    input: &Path,
    output: &Path,
    passphrase: impl FnOnce() -> Result<Zeroizing<String>, Error>,
) -> Result<(), Error> {
    encrypt_file_with_progress(input, output, passphrase, |_| {})
}

pub fn encrypt_file_with_progress(
    input: &Path,
    output: &Path,
    passphrase: impl FnOnce() -> Result<Zeroizing<String>, Error>,
    mut progress: impl FnMut(Progress),
) -> Result<(), Error> {
    let mut input = open_input(input, output)?;
    let passphrase = read_passphrase(passphrase)?;
    let metadata = Metadata::generate()?;
    progress(Progress::ParametersGenerated);
    progress(Progress::DerivingKek);
    let kek = kek::derive(passphrase.as_bytes(), &metadata.salt, metadata.parameters)?;
    drop(passphrase);
    progress(Progress::KekDerived);
    let dek = dek::generate()?;
    progress(Progress::DekGenerated);
    let wrapped_key = dek::wrap(&kek, &dek, &metadata.wrap_nonce, &metadata.encode())?;
    drop(kek);
    progress(Progress::DekWrapped);

    let header = Header {
        metadata,
        wrapped_key,
    };
    let header_bytes = header.encode();
    let mut temporary = temporary_output(output)?;
    temporary.write_all(&header_bytes)?;
    stream::encrypt(
        &mut input,
        &mut temporary,
        dek,
        &header.metadata.stream_nonce,
        &header_bytes,
        &mut progress,
    )?;
    publish(temporary, output)
}
