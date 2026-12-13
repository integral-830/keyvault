use std::io::Write;
use std::path::Path;

use zeroize::Zeroizing;

use super::{open_input, publish, read_passphrase, temporary_output};
use crate::Error;
use crate::crypto::{dek, kek, stream};
use crate::format::{Header, Metadata};

pub fn encrypt_file(
    input: &Path,
    output: &Path,
    passphrase: impl FnOnce() -> Result<Zeroizing<String>, Error>,
) -> Result<(), Error> {
    let mut input = open_input(input, output)?;
    let passphrase = read_passphrase(passphrase)?;
    let metadata = Metadata::generate()?;
    let kek = kek::derive(passphrase.as_bytes(), &metadata.salt, metadata.parameters)?;
    drop(passphrase);
    let dek = dek::generate()?;
    let wrapped_key = dek::wrap(&kek, &dek, &metadata.wrap_nonce, &metadata.encode())?;
    drop(kek);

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
    )?;
    publish(temporary, output)
}
