use std::io;
use std::path::PathBuf;

use thiserror::Error;

#[derive(Debug, Error)]
pub enum Error {
    #[error("input is not a regular file: {0:?}")]
    NonRegularInput(PathBuf),
    #[error("input and output paths are identical")]
    SamePath,
    #[error("output path already exists: {0:?}")]
    OutputExists(PathBuf),
    #[error("{action} {path:?}: {source}")]
    PathIo {
        action: &'static str,
        path: PathBuf,
        #[source]
        source: io::Error,
    },
    #[error("file I/O failed: {0}")]
    Io(#[from] io::Error),
    #[error("could not read a passphrase from the terminal: {0}")]
    Terminal(#[source] io::Error),
    #[error("passphrase cannot be empty")]
    EmptyPassphrase,
    #[error("passphrases do not match")]
    PassphraseMismatch,
    #[error("operating system random number generation failed: {0}")]
    Random(#[from] getrandom::Error),
    #[error("invalid keyvault header: {0}")]
    InvalidHeader(&'static str),
    #[error("unsupported keyvault format version: {0}")]
    UnsupportedVersion(u8),
    #[error("unsupported keyvault algorithm: {0}")]
    UnsupportedAlgorithm(u8),
    #[error("Argon2id parameters are outside the accepted bounds")]
    KdfParameters,
    #[error("could not allocate memory for Argon2id: {0}")]
    KdfMemory(#[source] std::collections::TryReserveError),
    #[error("Argon2id key derivation failed: {0}")]
    KeyDerivation(#[source] argon2::Error),
    #[error("encryption failed")]
    Encryption,
    #[error("authentication failed: incorrect passphrase or modified encrypted file")]
    Authentication,
    #[error("encrypted file is missing a complete final stream record")]
    MissingFinalRecord,
    #[error("file exceeds the STREAM record limit")]
    StreamLimit,
}
