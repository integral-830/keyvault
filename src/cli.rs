use std::fs::File;
use std::io::{self, Read, Write};
use std::path::PathBuf;

use clap::{Args, Parser, Subcommand};
use rustix::termios::{
    LocalModes, OptionalActions, SpecialCodeIndex, Termios, tcgetattr, tcsetattr,
};
use zeroize::Zeroizing;

use keyvault::{Error, decrypt_file, encrypt_file};

#[derive(Parser)]
#[command(version, about)]
pub(crate) struct Cli {
    #[command(subcommand)]
    command: Command,
}

#[derive(Subcommand)]
enum Command {
    #[command(about = "Encrypt a regular file")]
    Encrypt(Paths),
    #[command(about = "Decrypt a keyvault file")]
    Decrypt(Paths),
    #[command(about = "Start the local browser interface")]
    Web,
}

#[derive(Args)]
struct Paths {
    #[arg(value_name = "INPUT")]
    input: PathBuf,
    #[arg(short, long, value_name = "OUTPUT")]
    output: PathBuf,
}

impl Cli {
    pub(crate) fn run(self) -> Result<(), Error> {
        let (action, output) = match self.command {
            Command::Encrypt(paths) => {
                encrypt_file(&paths.input, &paths.output, confirmed_passphrase)?;
                ("Encrypted", paths.output)
            }
            Command::Decrypt(paths) => {
                decrypt_file(&paths.input, &paths.output, || prompt("Passphrase: "))?;
                ("Decrypted", paths.output)
            }
            Command::Web => return crate::web::serve().map_err(Error::Io),
        };
        let _ = writeln!(io::stdout().lock(), "{action} to {output:?}");
        Ok(())
    }
}

fn prompt(message: &str) -> Result<Zeroizing<String>, Error> {
    fn read(message: &str) -> io::Result<Zeroizing<String>> {
        let mut terminal = File::options().read(true).write(true).open("/dev/tty")?;
        let input = HiddenInput::new(terminal.try_clone()?)?;
        terminal.write_all(message.as_bytes())?;
        terminal.flush()?;
        let config = rpassword::ConfigBuilder::new()
            .input_reader(input)
            .output_discard()
            .build();
        let result = rpassword::read_password_with_config(config).map(Zeroizing::new);
        let _ = writeln!(terminal);
        result
    }
    read(message).map_err(Error::Terminal)
}

struct HiddenInput {
    terminal: File,
    original: Termios,
}

impl HiddenInput {
    fn new(terminal: File) -> io::Result<Self> {
        let original = tcgetattr(&terminal)?;
        let mut hidden = original.clone();
        hidden
            .local_modes
            .remove(LocalModes::ECHO | LocalModes::ECHONL | LocalModes::ICANON | LocalModes::ISIG);
        hidden.special_codes[SpecialCodeIndex::VMIN] = 1;
        hidden.special_codes[SpecialCodeIndex::VTIME] = 0;
        tcsetattr(&terminal, OptionalActions::Flush, &hidden)?;
        Ok(Self { terminal, original })
    }
}

impl Read for HiddenInput {
    fn read(&mut self, buffer: &mut [u8]) -> io::Result<usize> {
        let len = self.terminal.read(buffer)?;
        if len == 0 && !buffer.is_empty() {
            return Err(io::Error::new(io::ErrorKind::BrokenPipe, "terminal closed"));
        }
        if buffer[..len].contains(&b'\x03') {
            return Err(io::Error::new(io::ErrorKind::Interrupted, "interrupted"));
        }
        Ok(len)
    }
}

impl Drop for HiddenInput {
    fn drop(&mut self) {
        let _ = tcsetattr(&self.terminal, OptionalActions::Flush, &self.original);
    }
}

fn confirmed_passphrase() -> Result<Zeroizing<String>, Error> {
    let passphrase = prompt("Passphrase: ")?;
    if passphrase.is_empty() {
        return Err(Error::EmptyPassphrase);
    }
    let confirmation = prompt("Confirm passphrase: ")?;
    if *passphrase != *confirmation {
        return Err(Error::PassphraseMismatch);
    }
    Ok(passphrase)
}

#[cfg(test)]
mod tests {
    use std::path::Path;

    use super::*;

    #[test]
    fn parses_explicit_paths() {
        let cli = Cli::try_parse_from(["keyvault", "encrypt", "in", "-o", "out"]).unwrap();
        let Command::Encrypt(paths) = cli.command else {
            panic!("expected the encrypt command");
        };
        assert_eq!(paths.input, Path::new("in"));
        assert_eq!(paths.output, Path::new("out"));
        assert!(Cli::try_parse_from(["keyvault", "decrypt", "in"]).is_err());
    }
}
