use std::fs;
use std::os::unix::fs::{PermissionsExt, symlink};
use std::process::Command;

use keyvault::{Error, decrypt_file, encrypt_file};
use zeroize::Zeroizing;

const CHUNK: usize = 65_536;

fn passphrase() -> Result<Zeroizing<String>, Error> {
    Ok(Zeroizing::new("round-trip test passphrase".to_owned()))
}

fn round_trip(data: &[u8]) {
    let dir = tempfile::tempdir().unwrap();
    let original = dir.path().join("input.bin");
    let encrypted = dir.path().join("ciphertext");
    let recovered = dir.path().join("recovered.bin");
    fs::write(&original, data).unwrap();

    encrypt_file(&original, &encrypted, passphrase).unwrap();
    let ciphertext = fs::read(&encrypted).unwrap();
    assert_eq!(
        ciphertext.len(),
        109 + data.len() + 16 * (data.len() / CHUNK + 1)
    );
    assert_ne!(ciphertext, data);
    decrypt_file(&encrypted, &recovered, passphrase).unwrap();

    assert_eq!(fs::read(&recovered).unwrap(), data);
    assert_eq!(fs::read(&original).unwrap(), data);
    assert_eq!(fs::read(&encrypted).unwrap(), ciphertext);
    assert_eq!(
        fs::metadata(&recovered).unwrap().permissions().mode() & 0o077,
        0
    );
    assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 3);
}

#[test]
fn empty_file() {
    round_trip(&[]);
}

#[test]
fn utf8_text_file() {
    round_trip("keyvault test\nनमस्ते\n".as_bytes());
}

#[test]
fn arbitrary_binary_file() {
    round_trip(&(0..=255).collect::<Vec<u8>>());
}

#[test]
fn chunk_boundaries() {
    let data = vec![0xfa; 2 * CHUNK + 1];
    for length in [CHUNK - 1, CHUNK, CHUNK + 1, 2 * CHUNK] {
        round_trip(&data[..length]);
    }
}

#[test]
fn large_file() {
    let data: Vec<u8> = (0..=255).cycle().take(9 * 1024 * 1024 + 13).collect();
    round_trip(&data);
}

#[test]
fn protects_existing_paths_and_file_aliases() {
    let dir = tempfile::tempdir().unwrap();
    let input = dir.path().join("input");
    let output = dir.path().join("output");
    let link = dir.path().join("hardlink");
    let dangling = dir.path().join("dangling");
    fs::write(&input, b"input").unwrap();
    fs::write(&output, b"existing").unwrap();
    fs::hard_link(&input, &link).unwrap();
    symlink(dir.path().join("absent"), &dangling).unwrap();

    for path in [&output, &link, &dangling] {
        let result = encrypt_file(&input, path, || panic!("prompted for an existing output"));
        assert!(matches!(result, Err(Error::OutputExists(_))), "{result:?}");
    }
    assert!(matches!(
        decrypt_file(&input, &output, || panic!(
            "prompted for an existing output"
        )),
        Err(Error::OutputExists(_))
    ));
    assert!(matches!(
        encrypt_file(&input, &input, || panic!("prompted for identical paths")),
        Err(Error::SamePath)
    ));
    assert_eq!(fs::read(&input).unwrap(), b"input");
    assert_eq!(fs::read(&link).unwrap(), b"input");
    assert_eq!(fs::read(&output).unwrap(), b"existing");
    assert!(fs::symlink_metadata(&dangling).unwrap().is_symlink());
}

#[test]
fn preserves_output_created_after_preflight() {
    let dir = tempfile::tempdir().unwrap();
    let input = dir.path().join("input");
    let encrypted = dir.path().join("encrypted");
    let output = dir.path().join("output");
    fs::write(&input, b"input").unwrap();
    encrypt_file(&input, &encrypted, passphrase).unwrap();

    let result = decrypt_file(&encrypted, &output, || {
        fs::write(&output, b"created during decryption").unwrap();
        passphrase()
    });
    assert!(matches!(result, Err(Error::OutputExists(_))), "{result:?}");
    assert_eq!(fs::read(&output).unwrap(), b"created during decryption");
    assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 3);
}

#[test]
fn rejects_directories_fifos_and_symlinks_as_inputs() {
    let dir = tempfile::tempdir().unwrap();
    let file = dir.path().join("input");
    let link = dir.path().join("link");
    let fifo = dir.path().join("fifo");
    let output = dir.path().join("output");
    fs::write(&file, b"input").unwrap();
    symlink(&file, &link).unwrap();
    assert!(
        Command::new("mkfifo")
            .arg(&fifo)
            .status()
            .unwrap()
            .success()
    );

    for path in [dir.path(), &link, &fifo] {
        let result = encrypt_file(path, &output, || panic!("prompted for non-regular input"));
        assert!(
            matches!(result, Err(Error::NonRegularInput(_))),
            "{result:?}"
        );
    }
    assert!(!output.exists());
}
