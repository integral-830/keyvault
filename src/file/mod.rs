mod decrypt;
mod encrypt;

use std::fs::{self, File};
use std::io;
use std::path::Path;

use rustix::fs::{Mode, OFlags, open};
use tempfile::{Builder, NamedTempFile};
use zeroize::Zeroizing;

use crate::Error;

pub use decrypt::{decrypt_file, decrypt_file_with_progress};
pub use encrypt::{encrypt_file, encrypt_file_with_progress};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Progress {
    HeaderValidated,
    ParametersGenerated,
    DerivingKek,
    KekDerived,
    DekGenerated,
    DekWrapped,
    DekUnwrapped,
    StreamStarted,
    Record {
        number: u64,
        plaintext_len: usize,
        final_record: bool,
    },
}

fn open_input(input: &Path, output: &Path) -> Result<File, Error> {
    if input == output {
        return Err(Error::SamePath);
    }
    match fs::symlink_metadata(output) {
        Ok(_) => return Err(Error::OutputExists(output.to_owned())),
        Err(error) if error.kind() == io::ErrorKind::NotFound => {}
        Err(error) => return Err(path_error("could not inspect", output, error)),
    }

    let metadata = fs::symlink_metadata(input)
        .map_err(|error| path_error("could not inspect", input, error))?;
    if !metadata.is_file() {
        return Err(Error::NonRegularInput(input.to_owned()));
    }
    let flags =
        OFlags::RDONLY | OFlags::NONBLOCK | OFlags::NOCTTY | OFlags::NOFOLLOW | OFlags::CLOEXEC;
    let file = File::from(
        open(input, flags, Mode::empty())
            .map_err(|error| path_error("could not open", input, error.into()))?,
    );
    if !file.metadata()?.is_file() {
        return Err(Error::NonRegularInput(input.to_owned()));
    }
    Ok(file)
}

fn read_passphrase(
    read: impl FnOnce() -> Result<Zeroizing<String>, Error>,
) -> Result<Zeroizing<String>, Error> {
    let passphrase = read()?;
    if passphrase.is_empty() {
        return Err(Error::EmptyPassphrase);
    }
    Ok(passphrase)
}

fn temporary_output(output: &Path) -> Result<NamedTempFile, Error> {
    let directory = output
        .parent()
        .filter(|path| !path.as_os_str().is_empty())
        .unwrap_or(Path::new("."));
    Builder::new()
        .prefix(".keyvault-")
        .tempfile_in(directory)
        .map_err(|error| path_error("could not create a temporary file in", directory, error))
}

fn publish(temporary: NamedTempFile, output: &Path) -> Result<(), Error> {
    temporary
        .as_file()
        .sync_all()
        .map_err(|error| path_error("could not sync temporary output for", output, error))?;
    temporary.persist_noclobber(output).map_err(|failure| {
        if failure.error.kind() == io::ErrorKind::AlreadyExists {
            Error::OutputExists(output.to_owned())
        } else {
            path_error("could not publish", output, failure.error)
        }
    })?;
    Ok(())
}

fn path_error(action: &'static str, path: &Path, source: io::Error) -> Error {
    Error::PathIo {
        action,
        path: path.to_owned(),
        source,
    }
}
