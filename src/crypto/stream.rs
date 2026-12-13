use std::io::{self, Read, Write};

use aead_stream::{DecryptorBE32, EncryptorBE32, KeyInit};
use aes_gcm::Aes256Gcm;
use zeroize::Zeroizing;

use super::{SecretKey, TAG_LEN};
use crate::format::{CHUNK_SIZE, STREAM_NONCE_LEN};
use crate::{Error, Progress};

const RECORD_SIZE: usize = CHUNK_SIZE + TAG_LEN;

pub(crate) fn encrypt(
    input: &mut impl Read,
    output: &mut impl Write,
    dek: SecretKey,
    nonce: &[u8; STREAM_NONCE_LEN],
    aad: &[u8],
    progress: &mut impl FnMut(Progress),
) -> Result<(), Error> {
    let mut encryptor = EncryptorBE32::from_aead(Aes256Gcm::new((&*dek).into()), nonce.into());
    drop(dek);
    progress(Progress::StreamStarted);
    let mut buffer = Zeroizing::new(Vec::with_capacity(RECORD_SIZE));
    let mut position = 0;
    loop {
        buffer.resize(CHUNK_SIZE, 0);
        let len = read_chunk(input, &mut buffer)?;
        if len < CHUNK_SIZE {
            buffer.truncate(len);
            encryptor
                .encrypt_last_in_place(aad, &mut *buffer)
                .map_err(|_| Error::Encryption)?;
            output.write_all(&buffer)?;
            progress(record(position, len, true));
            return Ok(());
        }
        if position == u32::MAX {
            return Err(Error::StreamLimit);
        }
        encryptor
            .encrypt_next_in_place(aad, &mut *buffer)
            .map_err(|_| Error::Encryption)?;
        output.write_all(&buffer)?;
        progress(record(position, len, false));
        position += 1;
    }
}

pub(crate) fn decrypt(
    input: &mut impl Read,
    output: &mut impl Write,
    dek: SecretKey,
    nonce: &[u8; STREAM_NONCE_LEN],
    aad: &[u8],
    progress: &mut impl FnMut(Progress),
) -> Result<(), Error> {
    let mut decryptor = DecryptorBE32::from_aead(Aes256Gcm::new((&*dek).into()), nonce.into());
    drop(dek);
    progress(Progress::StreamStarted);
    let mut buffer = Zeroizing::new(Vec::with_capacity(RECORD_SIZE));
    let mut position = 0;
    loop {
        buffer.resize(RECORD_SIZE, 0);
        let len = read_chunk(input, &mut buffer)?;
        if len < TAG_LEN {
            return Err(Error::MissingFinalRecord);
        }
        if len < RECORD_SIZE {
            buffer.truncate(len);
            decryptor
                .decrypt_last_in_place(aad, &mut *buffer)
                .map_err(|_| Error::Authentication)?;
            output.write_all(&buffer)?;
            progress(record(position, buffer.len(), true));
            return Ok(());
        }
        if position == u32::MAX {
            return Err(Error::StreamLimit);
        }
        decryptor
            .decrypt_next_in_place(aad, &mut *buffer)
            .map_err(|_| Error::Authentication)?;
        output.write_all(&buffer)?;
        progress(record(position, buffer.len(), false));
        position += 1;
    }
}

fn record(position: u32, plaintext_len: usize, final_record: bool) -> Progress {
    Progress::Record {
        number: u64::from(position) + 1,
        plaintext_len,
        final_record,
    }
}

fn read_chunk(input: &mut impl Read, buffer: &mut [u8]) -> io::Result<usize> {
    let mut filled = 0;
    while filled < buffer.len() {
        match input.read(&mut buffer[filled..]) {
            Ok(0) => break,
            Ok(count) => filled += count,
            Err(error) if error.kind() == io::ErrorKind::Interrupted => continue,
            Err(error) => return Err(error),
        }
    }
    Ok(filled)
}
