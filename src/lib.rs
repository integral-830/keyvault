#[cfg(not(unix))]
compile_error!("keyvault requires a Unix filesystem with owner-only file permissions");

mod crypto;
mod error;
mod file;
mod format;

pub use error::Error;
pub use file::{decrypt_file, encrypt_file};
