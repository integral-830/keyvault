use std::io::{self, Read};

use crate::Error;
use crate::crypto::dek::{WRAP_NONCE_LEN, WRAPPED_KEY_LEN};
use crate::crypto::kek::{Parameters, SALT_LEN};

const MAGIC: [u8; 8] = *b"KEYVAULT";
const VERSION: u8 = 1;
const ALGORITHM: u8 = 1;
const METADATA_LEN: usize = 61;
const HEADER_LEN: usize = METADATA_LEN + WRAPPED_KEY_LEN;
pub(crate) const STREAM_NONCE_LEN: usize = 7;
pub(crate) const CHUNK_SIZE: usize = 64 * 1024;

#[derive(Debug, PartialEq, Eq)]
pub(crate) struct Metadata {
    pub(crate) parameters: Parameters,
    pub(crate) salt: [u8; SALT_LEN],
    pub(crate) wrap_nonce: [u8; WRAP_NONCE_LEN],
    pub(crate) stream_nonce: [u8; STREAM_NONCE_LEN],
}

#[derive(Debug, PartialEq, Eq)]
pub(crate) struct Header {
    pub(crate) metadata: Metadata,
    pub(crate) wrapped_key: [u8; WRAPPED_KEY_LEN],
}

impl Metadata {
    pub(crate) fn generate() -> Result<Self, Error> {
        let mut salt = [0; SALT_LEN];
        let mut wrap_nonce = [0; WRAP_NONCE_LEN];
        let mut stream_nonce = [0; STREAM_NONCE_LEN];
        getrandom::fill(&mut salt)?;
        getrandom::fill(&mut wrap_nonce)?;
        getrandom::fill(&mut stream_nonce)?;
        Ok(Self {
            parameters: Parameters::DEFAULT,
            salt,
            wrap_nonce,
            stream_nonce,
        })
    }

    pub(crate) fn encode(&self) -> [u8; METADATA_LEN] {
        let mut bytes = [0; METADATA_LEN];
        bytes[..8].copy_from_slice(&MAGIC);
        bytes[8] = VERSION;
        bytes[9] = ALGORITHM;
        bytes[10..14].copy_from_slice(&self.parameters.memory_kib.to_be_bytes());
        bytes[14..18].copy_from_slice(&self.parameters.passes.to_be_bytes());
        bytes[18..22].copy_from_slice(&self.parameters.lanes.to_be_bytes());
        bytes[22..38].copy_from_slice(&self.salt);
        bytes[38..50].copy_from_slice(&self.wrap_nonce);
        bytes[50..57].copy_from_slice(&self.stream_nonce);
        bytes[57..61].copy_from_slice(&(CHUNK_SIZE as u32).to_be_bytes());
        bytes
    }
}

impl Header {
    pub(crate) fn encode(&self) -> [u8; HEADER_LEN] {
        let mut bytes = [0; HEADER_LEN];
        bytes[..METADATA_LEN].copy_from_slice(&self.metadata.encode());
        bytes[METADATA_LEN..].copy_from_slice(&self.wrapped_key);
        bytes
    }

    pub(crate) fn read(input: &mut impl Read) -> Result<Self, Error> {
        let mut fields = [0; HEADER_LEN];
        input.read_exact(&mut fields).map_err(|error| {
            if error.kind() == io::ErrorKind::UnexpectedEof {
                Error::InvalidHeader("truncated header")
            } else {
                error.into()
            }
        })?;
        let mut fields = &fields[..];
        if take(&mut fields)? != MAGIC {
            return Err(Error::InvalidHeader("incorrect magic bytes"));
        }
        let [version] = take(&mut fields)?;
        if version != VERSION {
            return Err(Error::UnsupportedVersion(version));
        }
        let [algorithm] = take(&mut fields)?;
        if algorithm != ALGORITHM {
            return Err(Error::UnsupportedAlgorithm(algorithm));
        }
        let parameters = Parameters {
            memory_kib: u32::from_be_bytes(take(&mut fields)?),
            passes: u32::from_be_bytes(take(&mut fields)?),
            lanes: u32::from_be_bytes(take(&mut fields)?),
        };
        parameters.checked()?;
        let salt = take(&mut fields)?;
        let wrap_nonce = take(&mut fields)?;
        let stream_nonce = take(&mut fields)?;
        let chunk_size = u32::from_be_bytes(take(&mut fields)?);
        if chunk_size != CHUNK_SIZE as u32 {
            return Err(Error::InvalidHeader("unsupported chunk size"));
        }
        let wrapped_key = take(&mut fields)?;
        Ok(Self {
            metadata: Metadata {
                parameters,
                salt,
                wrap_nonce,
                stream_nonce,
            },
            wrapped_key,
        })
    }
}

fn take<const N: usize>(fields: &mut &[u8]) -> Result<[u8; N], Error> {
    let (field, rest) = fields
        .split_first_chunk::<N>()
        .ok_or(Error::InvalidHeader("incomplete field"))?;
    *fields = rest;
    Ok(*field)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn header_matches_v1_layout() {
        let header = Header {
            metadata: Metadata {
                parameters: Parameters::DEFAULT,
                salt: [0x11; SALT_LEN],
                wrap_nonce: [0x22; WRAP_NONCE_LEN],
                stream_nonce: [0x33; STREAM_NONCE_LEN],
            },
            wrapped_key: [0x44; WRAPPED_KEY_LEN],
        };
        let mut encoded =
            b"KEYVAULT\x01\x01\x00\x01\x00\x00\x00\x00\x00\x03\x00\x00\x00\x04".to_vec();
        encoded.extend_from_slice(&[0x11; 16]);
        encoded.extend_from_slice(&[0x22; 12]);
        encoded.extend_from_slice(&[0x33; 7]);
        encoded.extend_from_slice(b"\x00\x01\x00\x00");
        encoded.extend_from_slice(&[0x44; 48]);
        assert_eq!(header.encode().as_slice(), encoded);
        encoded.push(0xff);
        let mut input = encoded.as_slice();
        assert_eq!(Header::read(&mut input).unwrap(), header);
        assert_eq!(input, [0xff]);
    }
}
