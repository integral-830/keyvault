#[cfg(not(unix))]
compile_error!("keyvault requires a Unix filesystem with owner-only file permissions");

mod crypto;
mod error;
mod file;
mod format;

pub use error::Error;
pub use file::{
    Progress, decrypt_file, decrypt_file_with_progress, encrypt_file, encrypt_file_with_progress,
};
