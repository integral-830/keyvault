use std::fs;
use std::sync::OnceLock;

use keyvault::{Error, decrypt_file, encrypt_file};
use zeroize::Zeroizing;

const PASSWORD: &str = "tampering test passphrase";
const HEADER: usize = 109;
const CHUNK: usize = 65_536;
const RECORD: usize = CHUNK + 16;
const FINAL_START: usize = HEADER + 2 * RECORD;

fn encrypted_fixture() -> &'static [u8] {
    static FIXTURE: OnceLock<Vec<u8>> = OnceLock::new();
    FIXTURE.get_or_init(|| {
        let dir = tempfile::tempdir().unwrap();
        let input = dir.path().join("input");
        let output = dir.path().join("encrypted");
        let mut data = vec![0x11; CHUNK];
        data.resize(2 * CHUNK, 0x22);
        data.extend_from_slice(b"final record");
        fs::write(&input, data).unwrap();
        encrypt_file(&input, &output, || Ok(Zeroizing::new(PASSWORD.to_owned()))).unwrap();
        fs::read(&output).unwrap()
    })
}

fn rejected(
    ciphertext: &[u8],
    passphrase: impl FnOnce() -> Result<Zeroizing<String>, Error>,
) -> Error {
    let dir = tempfile::tempdir().unwrap();
    let input = dir.path().join("encrypted");
    let output = dir.path().join("plaintext");
    fs::write(&input, ciphertext).unwrap();
    let error = decrypt_file(&input, &output, passphrase).unwrap_err();
    assert!(!output.exists(), "published plaintext after {error}");
    assert_eq!(fs::read(&input).unwrap(), ciphertext);
    assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 1);
    error
}

fn passphrase() -> Result<Zeroizing<String>, Error> {
    Ok(Zeroizing::new(PASSWORD.to_owned()))
}

fn assert_authentication_failure(ciphertext: &[u8]) {
    let error = rejected(ciphertext, passphrase);
    assert!(matches!(error, Error::Authentication), "{error:?}");
}

#[test]
fn rejects_wrong_passphrase() {
    let error = rejected(encrypted_fixture(), || {
        Ok(Zeroizing::new("wrong passphrase".to_owned()))
    });
    assert!(matches!(error, Error::Authentication), "{error:?}");
}

#[test]
fn authenticates_header_metadata_and_wrapped_dek() {
    for offset in [21, 22, 38, 50, 61, 108] {
        let mut ciphertext = encrypted_fixture().to_vec();
        ciphertext[offset] ^= if offset == 21 { 7 } else { 1 };
        assert_authentication_failure(&ciphertext);
    }
}

#[test]
fn authenticates_ciphertext_and_final_tag() {
    let mut ciphertext = encrypted_fixture().to_vec();
    ciphertext[HEADER + RECORD + 3] ^= 1;
    assert_authentication_failure(&ciphertext);

    let mut ciphertext = encrypted_fixture().to_vec();
    *ciphertext.last_mut().unwrap() ^= 1;
    assert_authentication_failure(&ciphertext);
}

#[test]
fn rejects_truncated_or_missing_final_records() {
    let ciphertext = encrypted_fixture();
    assert_authentication_failure(&ciphertext[..ciphertext.len() - 1]);
    for end in [HEADER, FINAL_START, FINAL_START + 15] {
        let error = rejected(&ciphertext[..end], passphrase);
        assert!(matches!(error, Error::MissingFinalRecord), "{error:?}");
    }
}

#[test]
fn rejects_reordered_duplicated_and_missing_records() {
    let ciphertext = encrypted_fixture();
    let header = &ciphertext[..HEADER];
    let first = &ciphertext[HEADER..HEADER + RECORD];
    let second = &ciphertext[HEADER + RECORD..FINAL_START];
    let last = &ciphertext[FINAL_START..];
    assert_authentication_failure(&[header, second, first, last].concat());
    assert_authentication_failure(&[header, first, first, second, last].concat());
    assert_authentication_failure(&[header, first, last].concat());
}

#[test]
fn rejects_trailing_data() {
    let mut ciphertext = encrypted_fixture().to_vec();
    ciphertext.push(0);
    assert_authentication_failure(&ciphertext);
    ciphertext.resize(FINAL_START + RECORD, 0);
    assert_authentication_failure(&ciphertext);
}

#[test]
fn validates_format_before_requesting_passphrase() {
    fn unexpected_prompt() -> Result<Zeroizing<String>, Error> {
        panic!("prompted before rejecting an invalid header");
    }

    let ciphertext = encrypted_fixture();
    for end in [0, 8, 22, 108] {
        assert!(matches!(
            rejected(&ciphertext[..end], unexpected_prompt),
            Error::InvalidHeader("truncated header")
        ));
    }

    let mut changed = ciphertext.to_vec();
    changed[0] ^= 1;
    assert!(matches!(
        rejected(&changed, unexpected_prompt),
        Error::InvalidHeader("incorrect magic bytes")
    ));
    let mut changed = ciphertext.to_vec();
    changed[8] = 2;
    assert!(matches!(
        rejected(&changed, unexpected_prompt),
        Error::UnsupportedVersion(2)
    ));
    let mut changed = ciphertext.to_vec();
    changed[9] = 2;
    assert!(matches!(
        rejected(&changed, unexpected_prompt),
        Error::UnsupportedAlgorithm(2)
    ));
    let mut changed = ciphertext.to_vec();
    changed[57..61].copy_from_slice(&u32::MAX.to_be_bytes());
    assert!(matches!(
        rejected(&changed, unexpected_prompt),
        Error::InvalidHeader("unsupported chunk size")
    ));

    for (start, value) in [
        (10, 65_535u32),
        (10, 131_073),
        (14, 2),
        (14, 7),
        (18, 0),
        (18, 5),
    ] {
        let mut changed = ciphertext.to_vec();
        changed[start..start + 4].copy_from_slice(&value.to_be_bytes());
        assert!(matches!(
            rejected(&changed, unexpected_prompt),
            Error::KdfParameters
        ));
    }
}
